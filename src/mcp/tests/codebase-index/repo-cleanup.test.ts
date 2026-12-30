/**
 * Repo scope cleanup tests (TASK-019C + TASK-020 + TASK-021 + TASK-022).
 *
 * Covers the cleanup contract: dry-run counts without deletes, cascaded
 * deletion across derived codebase tables + FTS + queue_jobs + exploration +
 * KG + registry, durable knowledge preservation, idempotency, bounded chunked
 * deletion (self-FK parent/child symbols), missing-path orphan sweep, the
 * in-flight index guard (typed refusal + retryable INDEX_IN_PROGRESS), the
 * unified `codebase-index` prune mode, file-backed WAL retry convergence after a
 * mid-cleanup failure (STD-003), and the REPO_REGISTRY_SWEEP maintenance wiring.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SQLiteStore, createTestStore } from "../../storage/sqlite";
import { DOMAIN_SCHEMAS } from "../../storage/domain-schema";
import { IndexInProgressError, indexingRepos } from "../../codebase-index/services/indexing-cache";
import { createCodebaseIndexService } from "../../codebase-index/services/indexing-service";
import { createMockParserPool } from "./indexing-service.shared.js";
import {
	cleanupRepoScope,
	countRepoScope,
	emptyCleanupCounts,
	sweepOrphanedRepoScopes,
	totalCleanupRows
} from "../../services/repo-cleanup";
import { handleCodebaseIndex } from "../../tools/codebase-index-sdk";
import { enqueueCodebaseSymbols, enqueueStandard, enqueueTask } from "../../embedding-queue/outbox";
import { codebaseEntityId } from "../../embedding-queue/enqueue";
import { makeMemory, makeStandard, makeTask, makeWorker, getJob } from "../embedding-queue.helpers";
import type { VectorStore, CodebaseSymbolInsert, CodebaseReferenceInsert } from "../../types";

// TASK-446 race seam: hold `saveExtractions` at the extraction await so the
// test can complete a repo prune while a claimed codebase job's async
// extraction is still in flight, then let it finish after the prune.
const extractionGate = vi.hoisted(() => ({
	pause: false,
	reached: null as (() => void) | null,
	release: null as (() => void) | null
}));

// TASK-449 race seam: when a standard/task relation extraction runs while a
// prune is pending, hold it until the prune settles. On the old code path
// relation extraction awaited INSIDE the exclusive lock, so the prune ran
// mid-lock and late KG writes landed after the delete; with extraction hoisted
// before the lock the prune settles after the synchronous lock section.
const relationRace = vi.hoisted(() => ({
	armed: false,
	pendingPrune: null as Promise<unknown> | null
}));

vi.mock("../../tools/kg-archivist", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../tools/kg-archivist")>();
	return {
		...actual,
		saveExtractions: async (...args: Parameters<typeof actual.saveExtractions>) => {
			if (extractionGate.pause) {
				extractionGate.pause = false;
				extractionGate.reached?.();
				await new Promise<void>((resolve) => {
					extractionGate.release = resolve;
				});
			}
			return actual.saveExtractions(...args);
		}
	};
});

vi.mock("../../tools/kg-archivist/extract", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../tools/kg-archivist/extract")>();
	return {
		...actual,
		extractEntities: async (content: string) => {
			if (relationRace.armed && relationRace.pendingPrune) {
				await relationRace.pendingPrune;
			}
			return actual.extractEntities(content);
		}
	};
});

const OWNER = "vheins";
const REPO = "cleanup-target";
const OTHER = "keep-other";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lmm-repo-cleanup-"));
	tempDirs.push(dir);
	return dir;
}

function noopVectorStore(): VectorStore {
	return {
		async upsert(): Promise<void> {},
		async remove(): Promise<void> {},
		async search(): Promise<[]> {
			return [];
		}
	};
}

function countRows(db: SQLiteStore, sql: string, params: unknown[] = []): number {
	return (db.db.prepare(sql).get(...params) as { c: number }).c;
}

/** Every database on the connection: the hot store, derived, and the four domain files. */
const ALL_SCHEMAS = ["main", "derived", ...DOMAIN_SCHEMAS];

/**
 * Assert every database on the connection runs `journal_mode=wal` (STD-003):
 * cross-file phase ordering is only observable on real WAL files.
 */
function assertAllWal(store: SQLiteStore): void {
	for (const schema of ALL_SCHEMAS) {
		const mode = store.db.pragma(`${schema}.journal_mode`, { simple: true }) as string;
		expect(mode, `${schema} must run journal_mode=wal`).toBe("wal");
	}
}

function insertQueueJob(db: SQLiteStore, kind: string, entityId: string, entityRepo: string): void {
	const now = new Date().toISOString();
	db.db
		.prepare(
			`INSERT INTO queue_jobs (id, entity_kind, entity_id, entity_repo, payload, status, attempts, created_at, updated_at)
			 VALUES (?, ?, ?, ?, '{}', 'pending', 0, ?, ?)`
		)
		.run(randomUUID(), kind, entityId, entityRepo, now, now);
}

/** Seed one row (or the natural cardinality) in every scope-owned table for `repo`. */
function seedScope(db: SQLiteStore, repo: string, owner: string = OWNER): void {
	const now = new Date().toISOString();

	db.codebaseFiles.upsertFile({ repo, file_path: "src/a.ts", language: "typescript", lines: 10 });
	db.codebaseFiles.upsertFile({ repo, file_path: "src/b.ts", language: "typescript", lines: 5 });

	// Alphanumeric-only tokens so FTS5 MATCH never sees operator characters.
	const token = repo.replace(/[^a-z0-9]/g, "");
	const parentId = `${repo}-parent`;
	db.codebaseSymbols.bulkUpsertSymbols([
		{ id: parentId, repo, file_path: "src/a.ts", name: `${token}symbolparent`, kind: "class" },
		{
			id: `${repo}-child`,
			repo,
			file_path: "src/a.ts",
			name: `${token}symbolchild`,
			kind: "method",
			parent_symbol_id: parentId
		}
	]);

	db.codebaseReferences.bulkUpsertReferences(repo, [
		{ repo, symbol_name: `${token}symbolparent`, caller_file: "src/b.ts", kind: "call" }
	]);

	insertQueueJob(db, "codebase_symbol", `${repo}::src/a.ts`, repo);
	insertQueueJob(db, "codebase_symbol", `${repo}::src/b.ts`, repo);

	db.explorationObservations.upsertMany(owner, repo, [
		{
			subject: `subject-${repo}`,
			fact: `fact for ${repo}`,
			confidence: 0.9,
			evidence: [{ file_path: "src/a.ts" }]
		}
	]);

	db.knowledgeGraph.upsertEntity({
		name: `ent_a_${repo}`,
		type: "concept",
		description: null,
		repo,
		owner,
		created_at: now,
		updated_at: now
	});
	db.knowledgeGraph.upsertEntity({
		name: `ent_b_${repo}`,
		type: "concept",
		description: null,
		repo,
		owner,
		created_at: now,
		updated_at: now
	});
	db.knowledgeGraph.upsertRelation({
		from_entity: `ent_a_${repo}`,
		to_entity: `ent_b_${repo}`,
		relation_type: "co_mentioned",
		repo,
		owner,
		created_at: now
	});
	db.knowledgeGraph.insertObservation({
		id: randomUUID(),
		entity_name: `ent_a_${repo}`,
		observation: `observation for ${repo}`,
		repo,
		owner,
		created_at: now
	});

	db.repoRegistry.upsert({ repo, repoPath: path.join("/tmp", repo), owner, lastIndexedAt: now });
}

const EXPECTED_SEEDED_COUNTS = {
	queue_jobs: 2,
	codebase_references: 1,
	codebase_symbols: 2,
	codebase_files: 2,
	exploration_evidence: 1,
	exploration_observations: 1,
	kg_observations: 1,
	kg_relations: 1,
	kg_entities: 2,
	kg_degrees: 2,
	repo_registry: 1
};

afterEach(() => {
	indexingRepos.clear();
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("repo scope cleanup (TASK-019C)", () => {
	it("dry-run reports exact per-table counts without deleting anything", async () => {
		const db = await createTestStore();
		try {
			seedScope(db, REPO);
			seedScope(db, OTHER);

			const before = countRepoScope(db, REPO);
			expect(before).toEqual(EXPECTED_SEEDED_COUNTS);

			const result = await cleanupRepoScope(db, { repo: REPO, owner: OWNER }, { dryRun: true });
			expect(result.dryRun).toBe(true);
			expect(result.counts).toEqual(EXPECTED_SEEDED_COUNTS);
			expect(result.totalRows).toBe(totalCleanupRows(EXPECTED_SEEDED_COUNTS));
			expect(result.vacuumGuidance).toContain("Dry run");

			// Nothing was removed: identical counts on a second read.
			expect(countRepoScope(db, REPO)).toEqual(EXPECTED_SEEDED_COUNTS);
			// Dry-run does not claim the shared index guard.
			expect(indexingRepos.has(REPO)).toBe(false);
		} finally {
			db.close();
		}
	});

	it("deletes the whole repo scope (derived, FTS, queue, exploration, KG, registry) and preserves other scopes + durable knowledge", async () => {
		const db = await createTestStore();
		try {
			seedScope(db, REPO);
			seedScope(db, OTHER);
			// A non-codebase job scoped to the same repo must survive the kind filter.
			insertQueueJob(db, "memory", "memory-keep", REPO);
			db.memories.insert(makeMemory({ scope: { owner: OWNER, repo: REPO } }));
			db.tasks.insertTask(makeTask({ owner: OWNER, repo: REPO }));
			db.standards.insert(makeStandard({ owner: OWNER, repo: REPO }));

			const ftsToken = `${REPO.replace(/[^a-z0-9]/g, "")}symbolchild`;
			// FTS contains the target symbols before the prune.
			expect(countRows(db, "SELECT COUNT(*) AS c FROM derived.codebase_symbols_fts(?) fts", [ftsToken])).toBe(1);

			const result = await cleanupRepoScope(db, { repo: REPO, owner: OWNER });
			expect(result.dryRun).toBe(false);
			expect(result.counts).toEqual(EXPECTED_SEEDED_COUNTS);
			expect(result.totalRows).toBe(totalCleanupRows(EXPECTED_SEEDED_COUNTS));
			expect(result.vacuumGuidance).not.toContain("Dry run");

			// Target scope is empty everywhere.
			expect(countRepoScope(db, REPO)).toEqual(emptyCleanupCounts());
			// FTS delete trigger fired for the pruned symbols.
			expect(countRows(db, "SELECT COUNT(*) AS c FROM derived.codebase_symbols_fts(?) fts", [ftsToken])).toBe(0);

			// Other scope untouched.
			expect(countRepoScope(db, OTHER)).toEqual(EXPECTED_SEEDED_COUNTS);

			// Durable knowledge + non-codebase jobs preserved.
			expect(countRows(db, "SELECT COUNT(*) AS c FROM memories WHERE repo = ?", [REPO])).toBe(1);
			expect(countRows(db, "SELECT COUNT(*) AS c FROM tasks.tasks WHERE repo = ?", [REPO])).toBe(1);
			expect(countRows(db, "SELECT COUNT(*) AS c FROM standards.coding_standards WHERE repo = ?", [REPO])).toBe(1);
			expect(
				countRows(db, "SELECT COUNT(*) AS c FROM queue_jobs WHERE entity_kind = ? AND entity_id = ?", [
					"memory",
					"memory-keep"
				])
			).toBe(1);
		} finally {
			db.close();
		}
	});

	it("is idempotent: a second prune reports zero rows", async () => {
		const db = await createTestStore();
		try {
			seedScope(db, REPO);
			const first = await cleanupRepoScope(db, { repo: REPO, owner: OWNER });
			expect(first.totalRows).toBeGreaterThan(0);

			const second = await cleanupRepoScope(db, { repo: REPO, owner: OWNER });
			expect(second.counts).toEqual(emptyCleanupCounts());
			expect(second.totalRows).toBe(0);
			expect(second.vacuumGuidance).toContain("No rows matched");
		} finally {
			db.close();
		}
	});

	it("deletes symbols deepest-first in bounded batches without violating the parent self-FK", async () => {
		const db = await createTestStore();
		try {
			const now = new Date().toISOString();
			db.codebaseFiles.upsertFile({ repo: REPO, file_path: "src/deep.ts", language: "typescript" });
			// Three-level chain: grandparent → parent → child.
			db.codebaseSymbols.bulkUpsertSymbols([
				{ id: "gp", repo: REPO, file_path: "src/deep.ts", name: "grandparent", kind: "class" },
				{ id: "p", repo: REPO, file_path: "src/deep.ts", name: "parent", kind: "class", parent_symbol_id: "gp" },
				{ id: "c", repo: REPO, file_path: "src/deep.ts", name: "child", kind: "method", parent_symbol_id: "p" }
			]);
			db.repoRegistry.upsert({ repo: REPO, repoPath: "/tmp/deep", owner: OWNER, lastIndexedAt: now });

			// chunkSize 1 forces multiple passes and event-loop yields.
			const result = await cleanupRepoScope(db, { repo: REPO, owner: OWNER }, { chunkSize: 1 });
			expect(result.counts.codebase_symbols).toBe(3);
			expect(result.counts.codebase_files).toBe(1);
			expect(countRows(db, "SELECT COUNT(*) AS c FROM derived.codebase_symbols WHERE repo = ?", [REPO])).toBe(0);
			expect(countRows(db, "SELECT COUNT(*) AS c FROM derived.codebase_symbols_fts(?) fts", ["grandparent"])).toBe(0);
		} finally {
			db.close();
		}
	});

	it("batches exploration and KG deletes in chunkSize:1 transactions and reports actual counts", async () => {
		const db = await createTestStore();
		try {
			seedScope(db, REPO);
			const now = new Date().toISOString();
			db.explorationObservations.upsertMany(OWNER, REPO, [
				{
					subject: "subject-2",
					fact: "fact two",
					confidence: 0.8,
					evidence: [{ file_path: "src/a.ts" }, { file_path: "src/b.ts" }]
				},
				{
					subject: "subject-3",
					fact: "fact three",
					confidence: 0.7,
					evidence: [{ file_path: "src/c.ts" }]
				}
			]);
			db.knowledgeGraph.upsertEntity({
				name: `ent_c_${REPO}`,
				type: "concept",
				description: null,
				repo: REPO,
				owner: OWNER,
				created_at: now,
				updated_at: now
			});
			db.knowledgeGraph.upsertRelation({
				from_entity: `ent_b_${REPO}`,
				to_entity: `ent_c_${REPO}`,
				relation_type: "co_mentioned",
				repo: REPO,
				owner: OWNER,
				created_at: now
			});
			db.knowledgeGraph.upsertRelation({
				from_entity: `ent_c_${REPO}`,
				to_entity: `ent_a_${REPO}`,
				relation_type: "co_mentioned",
				repo: REPO,
				owner: OWNER,
				created_at: now
			});
			db.knowledgeGraph.insertObservation({
				id: randomUUID(),
				entity_name: `ent_b_${REPO}`,
				observation: `second observation for ${REPO}`,
				repo: REPO,
				owner: OWNER,
				created_at: now
			});

			const seeded = countRepoScope(db, REPO);
			expect(seeded.exploration_evidence).toBeGreaterThan(1);
			expect(seeded.exploration_observations).toBeGreaterThan(1);
			expect(seeded.kg_observations).toBeGreaterThan(1);
			expect(seeded.kg_relations).toBeGreaterThan(1);
			expect(seeded.kg_entities).toBeGreaterThan(1);
			expect(seeded.kg_degrees).toBeGreaterThan(1);

			// chunkSize 1 forces every exploration/KG table to delete across yields.
			const result = await cleanupRepoScope(db, { repo: REPO, owner: OWNER }, { chunkSize: 1 });
			expect(result.counts).toEqual(seeded);
			expect(result.totalRows).toBe(totalCleanupRows(seeded));
			expect(countRepoScope(db, REPO)).toEqual(emptyCleanupCounts());

			const second = await cleanupRepoScope(db, { repo: REPO, owner: OWNER }, { chunkSize: 1 });
			expect(second.totalRows).toBe(0);
			expect(second.counts).toEqual(emptyCleanupCounts());
		} finally {
			db.close();
		}
	});

	it("file-backed WAL store: a mid-cleanup failure leaves partial state and a retry converges (STD-003)", async () => {
		const dir = makeTempDir();
		const db = new SQLiteStore(path.join(dir, "memory.db"));
		try {
			// STD-003: real separate WAL files, not `:memory:` (journal_mode=memory).
			for (const file of ["memory.db", "codebase.db", "tasks.db", "standards.db", "kg.db", "observability.db"]) {
				expect(fs.existsSync(path.join(dir, file))).toBe(true);
			}
			assertAllWal(db);

			seedScope(db, REPO);
			seedScope(db, OTHER);
			const seeded = countRepoScope(db, REPO);
			expect(seeded).toEqual(EXPECTED_SEEDED_COUNTS);

			// Fail AFTER the early phases commit: the trigger aborts the phase-3
			// exploration-evidence delete inside the observability.db file.
			db.db.exec(
				`CREATE TRIGGER observability.inject_cleanup_failure
				 BEFORE DELETE ON exploration_evidence
				 BEGIN
					SELECT RAISE(ABORT, 'injected mid-cleanup failure');
				 END`
			);
			await expect(cleanupRepoScope(db, { repo: REPO, owner: OWNER }, { chunkSize: 1 })).rejects.toThrow(
				"injected mid-cleanup failure"
			);
			// The shared index guard is released on cleanup error.
			expect(indexingRepos.has(REPO)).toBe(false);

			// Phase 1 (queue_jobs, memory.db) and phase 2 (derived codebase,
			// codebase.db) committed on their own; exploration (observability.db),
			// KG (kg.db) and the registry row remain for the retry.
			const partial = countRepoScope(db, REPO);
			expect(partial).toEqual({
				...EXPECTED_SEEDED_COUNTS,
				queue_jobs: 0,
				codebase_references: 0,
				codebase_symbols: 0,
				codebase_files: 0
			});
			// The sibling scope is untouched throughout.
			expect(countRepoScope(db, OTHER)).toEqual(EXPECTED_SEEDED_COUNTS);

			// Retry on the same store removes the remaining phases; its counts
			// equal what was left and the scope converges to zero everywhere.
			db.db.exec("DROP TRIGGER observability.inject_cleanup_failure");
			const retry = await cleanupRepoScope(db, { repo: REPO, owner: OWNER }, { chunkSize: 1 });
			expect(retry.counts).toEqual(partial);
			expect(retry.totalRows).toBe(totalCleanupRows(partial));
			expect(countRepoScope(db, REPO)).toEqual(emptyCleanupCounts());

			// Third run is a converged, idempotent no-op.
			const third = await cleanupRepoScope(db, { repo: REPO, owner: OWNER }, { chunkSize: 1 });
			expect(third.counts).toEqual(emptyCleanupCounts());
			expect(third.totalRows).toBe(0);
			expect(countRepoScope(db, OTHER)).toEqual(EXPECTED_SEEDED_COUNTS);
		} finally {
			db.close();
		}
	});

	it("deletes superseded exploration observations deepest-first so the superseded_by self-FK never blocks chunked cleanup", async () => {
		const db = await createTestStore();
		try {
			seedScope(db, REPO);
			// Insert A then B so rowid(A) < rowid(B).
			const [a] = db.explorationObservations.upsertMany(OWNER, REPO, [
				{
					subject: "subject-a",
					fact: "fact a",
					confidence: 0.9,
					evidence: [{ file_path: "src/a.ts" }]
				}
			]);
			const [b] = db.explorationObservations.upsertMany(OWNER, REPO, [
				{
					subject: "subject-b",
					fact: "fact b",
					confidence: 0.8,
					evidence: [{ file_path: "src/b.ts" }]
				}
			]);
			// Update the earlier row A via the id + supersedes_id path so the
			// later row B points at A (B.superseded_by = A.id).
			db.explorationObservations.upsertMany(
				OWNER,
				REPO,
				[
					{
						subject: "subject-a",
						fact: "fact a updated",
						confidence: 0.95,
						evidence: [{ file_path: "src/a.ts" }],
						supersedes_id: b.observation.id
					}
				],
				a.observation.id
			);
			const bRow = db.db
				.prepare("SELECT superseded_by FROM observability.exploration_observations WHERE id = ?")
				.get(b.observation.id) as { superseded_by: string | null };
			expect(bRow.superseded_by).toBe(a.observation.id);
			// Premise: rowid(A) < rowid(B), so a flat rowid-ordered chunk would try
			// to delete the referenced parent A before its referrer B.
			const rowids = (
				db.db
					.prepare("SELECT id FROM observability.exploration_observations WHERE repo = ? ORDER BY rowid")
					.all(REPO) as Array<{ id: string }>
			).map((row) => row.id);
			expect(rowids.indexOf(a.observation.id)).toBeLessThan(rowids.indexOf(b.observation.id));

			const seeded = countRepoScope(db, REPO);
			expect(seeded.exploration_observations).toBe(EXPECTED_SEEDED_COUNTS.exploration_observations + 2);
			expect(seeded.exploration_evidence).toBe(EXPECTED_SEEDED_COUNTS.exploration_evidence + 2);

			// Dry-run parity.
			const dry = await cleanupRepoScope(db, { repo: REPO, owner: OWNER }, { dryRun: true, chunkSize: 1 });
			expect(dry.counts).toEqual(seeded);
			expect(countRepoScope(db, REPO)).toEqual(seeded);

			// chunkSize 1 forces leaf-first passes across the supersession chain.
			const result = await cleanupRepoScope(db, { repo: REPO, owner: OWNER }, { chunkSize: 1 });
			expect(result.counts).toEqual(seeded);
			expect(result.totalRows).toBe(totalCleanupRows(seeded));
			expect(countRepoScope(db, REPO)).toEqual(emptyCleanupCounts());

			// A second run converges to an idempotent no-op.
			const second = await cleanupRepoScope(db, { repo: REPO, owner: OWNER }, { chunkSize: 1 });
			expect(second.counts).toEqual(emptyCleanupCounts());
			expect(second.totalRows).toBe(0);
		} finally {
			db.close();
		}
	});

	it("sweep prunes only missing-path scopes, respects maxRepos, and supports dry-run", async () => {
		const db = await createTestStore();
		try {
			const liveDir = makeTempDir();
			const goneDirA = path.join(makeTempDir(), "gone-a");
			const goneDirB = path.join(makeTempDir(), "gone-b");
			fs.mkdirSync(goneDirA, { recursive: true });
			fs.mkdirSync(goneDirB, { recursive: true });

			const liveRepo = "sweep-live";
			const goneRepoA = "sweep-gone-a";
			const goneRepoB = "sweep-gone-b";

			seedScope(db, liveRepo);
			seedScope(db, goneRepoA);
			seedScope(db, goneRepoB);
			const now = new Date().toISOString();
			db.repoRegistry.upsert({ repo: liveRepo, repoPath: liveDir, owner: OWNER, lastIndexedAt: now });
			db.repoRegistry.upsert({ repo: goneRepoA, repoPath: goneDirA, owner: OWNER, lastIndexedAt: now });
			db.repoRegistry.upsert({ repo: goneRepoB, repoPath: goneDirB, owner: OWNER, lastIndexedAt: now });
			fs.rmSync(goneDirA, { recursive: true, force: true });
			fs.rmSync(goneDirB, { recursive: true, force: true });

			// Dry-run previews without deleting.
			const preview = await sweepOrphanedRepoScopes(db, { dryRun: true, maxRepos: 1 });
			expect(preview.dryRun).toBe(true);
			expect(preview.missingPaths.sort()).toEqual([goneRepoA, goneRepoB]);
			expect(preview.processed).toEqual([goneRepoA]);
			expect(preview.remaining).toBe(1);
			expect(preview.totalRows).toBeGreaterThan(0);
			expect(countRepoScope(db, goneRepoA)).toEqual(EXPECTED_SEEDED_COUNTS);

			// Real run is bounded per call; the next call drains the rest.
			const first = await sweepOrphanedRepoScopes(db, { maxRepos: 1 });
			expect(first.processed).toEqual([goneRepoA]);
			expect(first.remaining).toBe(1);
			expect(countRepoScope(db, goneRepoA)).toEqual(emptyCleanupCounts());
			expect(countRepoScope(db, goneRepoB)).toEqual(EXPECTED_SEEDED_COUNTS);

			const second = await sweepOrphanedRepoScopes(db, { maxRepos: 1 });
			expect(second.processed).toEqual([goneRepoB]);
			expect(second.remaining).toBe(0);
			expect(countRepoScope(db, goneRepoB)).toEqual(emptyCleanupCounts());

			// Live scope is never touched.
			expect(countRepoScope(db, liveRepo)).toEqual(EXPECTED_SEEDED_COUNTS);
			expect(second.errors).toEqual([]);
		} finally {
			db.close();
		}
	});

	it("exposes dry-run and real prune through the unified codebase-index tool", async () => {
		const db = await createTestStore();
		const lockSpy = vi.spyOn(db, "withExclusiveWrite").mockImplementation(async (fn) => fn());
		try {
			seedScope(db, REPO);
			const vectors = noopVectorStore();

			const dry = await handleCodebaseIndex({ owner: OWNER, repo: REPO, action: "prune", dryRun: true }, db, vectors);
			expect(dry.isError).toBe(false);
			expect(dry.structuredContent).toMatchObject({ dryRun: true, counts: EXPECTED_SEEDED_COUNTS });
			expect(countRepoScope(db, REPO)).toEqual(EXPECTED_SEEDED_COUNTS);

			const real = await handleCodebaseIndex({ owner: OWNER, repo: REPO, action: "prune" }, db, vectors);
			expect(real.isError).toBe(false);
			expect(real.structuredContent).toMatchObject({ dryRun: false, counts: EXPECTED_SEEDED_COUNTS });
			expect(countRepoScope(db, REPO)).toEqual(emptyCleanupCounts());
			expect(lockSpy).toHaveBeenCalledTimes(2);
		} finally {
			lockSpy.mockRestore();
			db.close();
		}
	});

	it("refuses prune (dry-run and delete) while a canonical index lock is held, then succeeds after release", async () => {
		const db = await createTestStore();
		try {
			seedScope(db, REPO);
			indexingRepos.add(REPO);
			try {
				// The guard keys on the shared canonical key (trimmed repo name).
				await expect(cleanupRepoScope(db, { repo: `  ${REPO}  `, owner: OWNER })).rejects.toThrow(IndexInProgressError);
				await expect(cleanupRepoScope(db, { repo: REPO, owner: OWNER }, { dryRun: true })).rejects.toThrow(
					IndexInProgressError
				);
				expect(countRepoScope(db, REPO)).toEqual(EXPECTED_SEEDED_COUNTS);
			} finally {
				indexingRepos.delete(REPO);
			}

			const result = await cleanupRepoScope(db, { repo: REPO, owner: OWNER });
			expect(result.counts).toEqual(EXPECTED_SEEDED_COUNTS);
			expect(countRepoScope(db, REPO)).toEqual(emptyCleanupCounts());
		} finally {
			indexingRepos.delete(REPO);
			db.close();
		}
	});

	it("holds the canonical repo key during an executed prune so an index started mid-cleanup is refused, then releases it", async () => {
		const db = await createTestStore();
		try {
			seedScope(db, REPO);
			const repoDir = makeTempDir();
			fs.writeFileSync(path.join(repoDir, "index.ts"), "export const x = 1;\n");
			const service = createCodebaseIndexService(db, createMockParserPool());

			// chunkSize 1 yields between every batch, so after one event-loop turn
			// the prune is mid-flight (first chunk committed, rest pending).
			const prune = cleanupRepoScope(db, { repo: REPO, owner: OWNER }, { chunkSize: 1 });
			let settled = false;
			void prune.then(
				() => {
					settled = true;
				},
				() => {
					settled = true;
				}
			);
			await new Promise<void>((resolve) => setImmediate(resolve));
			expect(settled).toBe(false);
			expect(indexingRepos.has(REPO)).toBe(true);

			// Index attempt between chunks is refused and writes no scope rows.
			await expect(service.indexRepository(REPO, repoDir)).rejects.toThrow(IndexInProgressError);
			expect(
				countRows(db, "SELECT COUNT(*) AS c FROM derived.codebase_files WHERE repo = ? AND file_path = ?", [
					REPO,
					"index.ts"
				])
			).toBe(0);

			await prune;
			expect(indexingRepos.has(REPO)).toBe(false);
			expect(countRepoScope(db, REPO)).toEqual(emptyCleanupCounts());

			// A later index attempt for the same scope is not refused.
			const indexed = await service.indexRepository(REPO, repoDir);
			expect(indexed.totalFiles).toBeGreaterThan(0);
			expect(indexingRepos.has(REPO)).toBe(false);
		} finally {
			indexingRepos.delete(REPO);
			db.close();
		}
	});

	it("maps the in-flight index guard to a retryable INDEX_IN_PROGRESS tool error without deleting", async () => {
		const db = await createTestStore();
		const lockSpy = vi.spyOn(db, "withExclusiveWrite").mockImplementation(async (fn) => fn());
		try {
			seedScope(db, REPO);
			const vectors = noopVectorStore();
			indexingRepos.add(REPO);
			try {
				const blocked = await handleCodebaseIndex({ owner: OWNER, repo: REPO, action: "prune" }, db, vectors);
				expect(blocked.isError).toBe(true);
				expect(blocked.structuredContent).toMatchObject({
					schema: "tool-error",
					code: "INDEX_IN_PROGRESS",
					retryable: true,
					details: { repo: REPO, dryRun: false }
				});
				expect(countRepoScope(db, REPO)).toEqual(EXPECTED_SEEDED_COUNTS);

				const blockedDry = await handleCodebaseIndex(
					{ owner: OWNER, repo: REPO, action: "prune", dryRun: true },
					db,
					vectors
				);
				expect(blockedDry.isError).toBe(true);
				expect(blockedDry.structuredContent).toMatchObject({
					schema: "tool-error",
					code: "INDEX_IN_PROGRESS",
					retryable: true,
					details: { repo: REPO, dryRun: true }
				});
				expect(countRepoScope(db, REPO)).toEqual(EXPECTED_SEEDED_COUNTS);
			} finally {
				indexingRepos.delete(REPO);
			}

			const ok = await handleCodebaseIndex({ owner: OWNER, repo: REPO, action: "prune" }, db, vectors);
			expect(ok.isError).toBe(false);
			expect(ok.structuredContent).toMatchObject({ dryRun: false, counts: EXPECTED_SEEDED_COUNTS });
			expect(countRepoScope(db, REPO)).toEqual(emptyCleanupCounts());
		} finally {
			indexingRepos.delete(REPO);
			lockSpy.mockRestore();
			db.close();
		}
	});

	it("sweep records an in-flight repo in errors, leaves its registry row, and still prunes other missing-path scopes", async () => {
		const db = await createTestStore();
		try {
			const goneDirA = path.join(makeTempDir(), "gone-a");
			const goneDirB = path.join(makeTempDir(), "gone-b");
			fs.mkdirSync(goneDirA, { recursive: true });
			fs.mkdirSync(goneDirB, { recursive: true });

			const inFlightRepo = "sweep-in-flight";
			const pruneableRepo = "sweep-pruneable";
			seedScope(db, inFlightRepo);
			seedScope(db, pruneableRepo);
			const now = new Date().toISOString();
			db.repoRegistry.upsert({
				repo: inFlightRepo,
				repoPath: goneDirA,
				owner: OWNER,
				lastIndexedAt: now
			});
			db.repoRegistry.upsert({
				repo: pruneableRepo,
				repoPath: goneDirB,
				owner: OWNER,
				lastIndexedAt: now
			});
			fs.rmSync(goneDirA, { recursive: true, force: true });
			fs.rmSync(goneDirB, { recursive: true, force: true });

			indexingRepos.add(inFlightRepo);
			try {
				const result = await sweepOrphanedRepoScopes(db, { maxRepos: 2 });
				expect(result.processed).toEqual([pruneableRepo]);
				expect(result.errors).toHaveLength(1);
				expect(result.errors[0].repo).toBe(inFlightRepo);
				expect(result.errors[0].error).toContain("Index already in progress");

				// In-flight scope, counts and registry row are untouched for a later run.
				expect(countRepoScope(db, inFlightRepo)).toEqual(EXPECTED_SEEDED_COUNTS);
				expect(db.repoRegistry.getByRepo(inFlightRepo)).not.toBeNull();
				// Sibling missing-path scope was still pruned.
				expect(countRepoScope(db, pruneableRepo)).toEqual(emptyCleanupCounts());
				expect(db.repoRegistry.getByRepo(pruneableRepo)).toBeNull();
			} finally {
				indexingRepos.delete(inFlightRepo);
			}
		} finally {
			indexingRepos.delete(REPO);
			db.close();
		}
	});

	it("REPO_REGISTRY_SWEEP=true wires the orphan repo sweep into runStartupMaintenance", async () => {
		const prev = process.env.REPO_REGISTRY_SWEEP;
		process.env.REPO_REGISTRY_SWEEP = "true";
		vi.resetModules();
		const db = await createTestStore();
		const lockSpy = vi.spyOn(db, "withExclusiveWrite").mockImplementation(async (fn) => fn());
		try {
			// REPO_REGISTRY_SWEEP is bound at module load (envBool), so import the
			// maintenance job AFTER dropping cached modules with the env set.
			const { runStartupMaintenance } = await import("../../services/maintenance-job");
			const goneRepo = "maint-sweep-gone";
			seedScope(db, goneRepo);
			const now = new Date().toISOString();
			db.repoRegistry.upsert({
				repo: goneRepo,
				repoPath: path.join(makeTempDir(), "gone"),
				owner: OWNER,
				lastIndexedAt: now
			});

			const result = await runStartupMaintenance(db);
			expect(result.skipped).toBe(false);
			expect(result.prunedOrphanRepoScopes).toBe(1);
			expect(result.prunedOrphanRepoRows).toBe(totalCleanupRows(EXPECTED_SEEDED_COUNTS));
			expect(countRepoScope(db, goneRepo)).toEqual(emptyCleanupCounts());
			expect(db.repoRegistry.getByRepo(goneRepo)).toBeNull();
		} finally {
			lockSpy.mockRestore();
			db.close();
			if (prev === undefined) delete process.env.REPO_REGISTRY_SWEEP;
			else process.env.REPO_REGISTRY_SWEEP = prev;
			vi.resetModules();
		}
	});
});

describe("repo scope cleanup — claimed job racing prune (TASK-446)", () => {
	it("a claimed codebase_symbol job whose extraction finishes after prune writes no KG rows and is not resurrected", async () => {
		const db = await createTestStore();
		try {
			const FILE = "src/race.ts";
			const entityId = codebaseEntityId(REPO, FILE);
			const now = new Date().toISOString();
			db.codebaseFiles.upsertFile({ repo: REPO, file_path: FILE, language: "typescript" });
			const symbols: CodebaseSymbolInsert[] = [
				{
					repo: REPO,
					file_path: FILE,
					name: "OrderService",
					kind: "class",
					signature: "class OrderService",
					doc_comment: "Handles order processing for Acme Corp"
				}
			];
			const refs: CodebaseReferenceInsert[] = [
				{
					repo: REPO,
					symbol_name: "computeTotal",
					caller_file: FILE,
					caller_line: 5,
					caller_name: "OrderService",
					kind: "call"
				}
			];
			db.codebaseSymbols.bulkUpsertSymbols(symbols);
			db.codebaseReferences.bulkUpsertReferences(REPO, refs);
			db.repoRegistry.upsert({ repo: REPO, repoPath: path.join("/tmp", REPO), owner: OWNER, lastIndexedAt: now });
			expect(enqueueCodebaseSymbols(db, REPO, FILE, symbols, refs, OWNER)).toBe(true);

			let lockCallbackAsync: boolean | null = null;
			const lockSpy = vi.spyOn(db, "withExclusiveWrite").mockImplementation(async (fn) => {
				const result = fn();
				lockCallbackAsync = result instanceof Promise;
				return await result;
			});
			const worker = makeWorker(db);
			try {
				extractionGate.pause = true;
				const reached = new Promise<void>((resolve) => {
					extractionGate.reached = resolve;
				});
				// runOnce claims the job, then blocks in its async extraction step.
				const run = worker.runOnce();
				await reached;
				expect(getJob(db, "codebase_symbol", entityId)!.status).toBe("claimed");

				// Prune completes while the claimed job's extraction is in flight.
				const prune = await cleanupRepoScope(db, { repo: REPO, owner: OWNER });
				expect(prune.counts.queue_jobs).toBe(1);
				expect(prune.counts.codebase_files).toBe(1);
				expect(countRepoScope(db, REPO)).toEqual(emptyCleanupCounts());

				// Let the async extraction complete AFTER the prune.
				extractionGate.release?.();
				await run;

				const after = countRepoScope(db, REPO);
				expect(after.kg_entities).toBe(0);
				expect(after.kg_observations).toBe(0);
				expect(after.kg_relations).toBe(0);
				expect(after.kg_degrees).toBe(0);
				expect(after.queue_jobs).toBe(0);
				expect(getJob(db, "codebase_symbol", entityId)).toBeUndefined();
				// The KG write ran through the exclusive write lock and its
				// callback was synchronous (no await inside — TASK-449).
				expect(lockSpy).toHaveBeenCalledTimes(1);
				expect(lockCallbackAsync).toBe(false);
			} finally {
				lockSpy.mockRestore();
			}
		} finally {
			extractionGate.pause = false;
			extractionGate.reached = null;
			extractionGate.release = null;
			db.close();
		}
	});
});

describe("repo scope cleanup — standard/task job racing prune (TASK-449)", () => {
	it.each(["standard", "task"] as const)(
		"a %s job's locked write section has no awaits and the prune leaves zero KG rows for the repo",
		async (kind) => {
			const db = await createTestStore();
			try {
				if (kind === "standard") {
					const standard = makeStandard({
						owner: OWNER,
						repo: REPO,
						title: "Alice deployment Acme Corp",
						content: "Alice worked on the deployment for Acme Corp",
						context: "general"
					});
					db.standards.insert(standard);
					enqueueStandard(db, standard);
				} else {
					const parent = makeTask({
						owner: OWNER,
						repo: REPO,
						title: "Parent deployment task",
						description: "Bob reviewed the deployment plan for Globex"
					});
					db.tasks.insertTask(parent);
					const task = makeTask({
						owner: OWNER,
						repo: REPO,
						title: "Child deployment task",
						description: "Alice worked on the deployment for Acme Corp",
						parent_id: parent.id
					});
					db.tasks.insertTask(task);
					enqueueTask(db, task);
				}

				let lockCallbackAsync: boolean | null = null;
				const lockSpy = vi.spyOn(db, "withExclusiveWrite").mockImplementation(async (fn) => {
					const result = fn();
					lockCallbackAsync = result instanceof Promise;
					return await result;
				});

				// Start a prune from the first KG write the locked section makes.
				// On the old code path the standard/task relation extraction
				// awaited INSIDE the lock, so the prune deleted rows mid-lock and
				// the remaining KG writes landed AFTER the delete (orphans). With
				// extraction hoisted before the lock, the locked section is
				// synchronous and the prune only runs after every write, deleting
				// them all.
				let saveCalled = false;
				const originalSave = db.knowledgeGraph.saveExtractionBatch.bind(db.knowledgeGraph);
				const saveSpy = vi.spyOn(db.knowledgeGraph, "saveExtractionBatch").mockImplementation((params) => {
					saveCalled = true;
					originalSave(params);
					if (!relationRace.pendingPrune) {
						relationRace.pendingPrune = cleanupRepoScope(db, { repo: REPO, owner: OWNER });
					}
				});

				relationRace.armed = true;
				relationRace.pendingPrune = null;
				const worker = makeWorker(db);
				try {
					await worker.runOnce();
					await relationRace.pendingPrune;
				} finally {
					lockSpy.mockRestore();
					saveSpy.mockRestore();
					relationRace.armed = false;
					relationRace.pendingPrune = null;
				}

				expect(saveCalled).toBe(true);
				expect(lockCallbackAsync).toBe(false);
				const after = countRepoScope(db, REPO);
				expect(after.kg_entities).toBe(0);
				expect(after.kg_observations).toBe(0);
				expect(after.kg_relations).toBe(0);
				expect(after.kg_degrees).toBe(0);
			} finally {
				relationRace.armed = false;
				relationRace.pendingPrune = null;
				db.close();
			}
		}
	);
});
