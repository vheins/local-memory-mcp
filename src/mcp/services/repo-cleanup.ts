/**
 * Repo scope cleanup (TASK-019C, TASK-020, TASK-021).
 *
 * Removes every row belonging to ONE repository scope without manual SQL:
 * pending codebase embedding/KG jobs, the derived codebase index (references,
 * symbols, files — the symbols FTS index is kept in sync by its delete
 * trigger), exploration observations + evidence, the KG graph (observations,
 * relations, entities, kg_degrees) and the persisted repo_registry row.
 * Durable knowledge (memories, tasks, standards, handoffs, claims) is preserved.
 *
 * Cross-file safety (MEM-132): the tables live in several physical SQLite
 * files (`memory.db`, `codebase.db`, `observability.db`, `kg.db`) and WAL
 * transactions spanning files are NOT atomic, so the cleanup runs in ordered
 * phases — queue_jobs first (no stale job can re-embed a deleted scope), then
 * each file group in ordered batched transactions, registry last. Every phase
 * is idempotent, so a retry after a mid-way failure converges.
 *
 * Bounded batches: every multi-row table group (queue, derived codebase,
 * exploration, KG) deletes in `chunkSize`-row transactions with an event-loop
 * yield between them, so a large prune never freezes the process or stretches
 * one write-lock hold past the proper-lockfile heartbeat.
 *
 * In-process concurrency (TASK-020): the store write lock is reentrant in the
 * same process and cleanup yields between batches, so an in-flight index run
 * could write scope rows mid-prune. Cleanup therefore refuses with a typed
 * {@link IndexInProgressError} when `indexingRepos` holds the canonical repo
 * key — before counting or deleting any row.
 */
import type { SQLiteStore } from "../storage/sqlite";
import { runWithSqliteWriteRetry } from "../storage/base";
import { canonicalRepoKey, IndexInProgressError, indexingRepos } from "../codebase-index/services/indexing-cache";
import {
	Q_TABLE_CODEBASE_FILES,
	Q_TABLE_CODEBASE_REFERENCES,
	Q_TABLE_CODEBASE_SYMBOLS,
	Q_TABLE_ENTITIES,
	Q_TABLE_EXPLORATION_EVIDENCE,
	Q_TABLE_EXPLORATION_OBSERVATIONS,
	Q_TABLE_KG_DEGREES,
	Q_TABLE_OBSERVATIONS,
	Q_TABLE_RELATIONS,
	Q_TABLE_REPO_REGISTRY,
	REPO_CLEANUP_CHUNK_SIZE,
	REPO_REGISTRY_SWEEP_MAX_REPOS,
	TABLE_QUEUE_JOBS
} from "../utils/constants";
import { logger } from "../utils/logger";
import { diagnoseRepoRegistry } from "../codebase-index/services/repo-registry";

/** `queue_jobs.entity_kind` used for codebase file jobs (see embedding-queue/enqueue.ts). */
const CODEBASE_JOB_ENTITY_KIND = "codebase_symbol";

/** Per-table row counts for a repo scope, keyed by table name. */
export interface RepoCleanupCounts {
	queue_jobs: number;
	codebase_references: number;
	codebase_symbols: number;
	codebase_files: number;
	exploration_evidence: number;
	exploration_observations: number;
	kg_observations: number;
	kg_relations: number;
	kg_entities: number;
	kg_degrees: number;
	repo_registry: number;
}

/** Scope + mode for {@link cleanupRepoScope}. */
export interface RepoCleanupScope {
	/** Canonical repo name — the deletion key across every table that carries `repo`. */
	repo: string;
	/** Recorded/echoed only (not a filter): prune deletes every row carrying `repo` across all owners (codebase/registry/KG tables are repo-keyed by design). */
	owner?: string;
}

/** Options for {@link cleanupRepoScope}. */
export interface RepoCleanupOptions {
	/** When true, count matching rows and delete nothing (default false). */
	dryRun?: boolean;
	/** Rows deleted per transaction batch (default REPO_CLEANUP_CHUNK_SIZE). */
	chunkSize?: number;
}

/** Result of a dry-run or executed repo scope cleanup. */
export interface RepoCleanupResult {
	repo: string;
	owner: string;
	dryRun: boolean;
	/** Rows matched (dry-run) or actually removed (executed), per table. */
	counts: RepoCleanupCounts;
	totalRows: number;
	/** Operator guidance for reclaiming freed SQLite pages. */
	vacuumGuidance: string;
}

/** Result of {@link sweepOrphanedRepoScopes}. */
export interface OrphanRepoSweepResult {
	/** Registry rows inspected. */
	scanned: number;
	/** Every registry repo whose recorded path is missing. */
	missingPaths: string[];
	/** Missing-path repos acted on this run (bounded by maxRepos). */
	processed: string[];
	/** Missing-path repos left for a later run. */
	remaining: number;
	dryRun: boolean;
	counts: RepoCleanupCounts;
	totalRows: number;
	errors: Array<{ repo: string; error: string }>;
}

/** Options for {@link sweepOrphanedRepoScopes}. */
export interface OrphanRepoSweepOptions {
	dryRun?: boolean;
	/** Max orphaned repo scopes handled per run (default REPO_REGISTRY_SWEEP_MAX_REPOS). */
	maxRepos?: number;
	chunkSize?: number;
}

/** A fresh all-zero counts object. */
export function emptyCleanupCounts(): RepoCleanupCounts {
	return {
		queue_jobs: 0,
		codebase_references: 0,
		codebase_symbols: 0,
		codebase_files: 0,
		exploration_evidence: 0,
		exploration_observations: 0,
		kg_observations: 0,
		kg_relations: 0,
		kg_entities: 0,
		kg_degrees: 0,
		repo_registry: 0
	};
}

/** Add `delta` into `target` in place and return `target`. */
export function addCleanupCounts(target: RepoCleanupCounts, delta: RepoCleanupCounts): RepoCleanupCounts {
	target.queue_jobs += delta.queue_jobs;
	target.codebase_references += delta.codebase_references;
	target.codebase_symbols += delta.codebase_symbols;
	target.codebase_files += delta.codebase_files;
	target.exploration_evidence += delta.exploration_evidence;
	target.exploration_observations += delta.exploration_observations;
	target.kg_observations += delta.kg_observations;
	target.kg_relations += delta.kg_relations;
	target.kg_entities += delta.kg_entities;
	target.kg_degrees += delta.kg_degrees;
	target.repo_registry += delta.repo_registry;
	return target;
}

/** Sum every per-table count. */
export function totalCleanupRows(counts: RepoCleanupCounts): number {
	return Object.values(counts).reduce((sum, value) => sum + value, 0);
}

/** Yield to the event loop so lock heartbeats and sibling requests are not starved. */
function yieldToEventLoop(): Promise<void> {
	return new Promise<void>((resolve) => setImmediate(resolve));
}

/** Run a synchronous transaction in its own BEGIN IMMEDIATE with transient lock retries. */
function runImmediate<T>(db: SQLiteStore, fn: () => T): T {
	return runWithSqliteWriteRetry(() => db.db.transaction(fn).immediate());
}

/** Escape LIKE metacharacters so a repo name is matched literally. */
function escapeLike(value: string): string {
	return value.replace(/[\\%_]/g, "\\$&");
}

/** SQL predicate + params matching every codebase queue job of `repo`. */
function codebaseJobWhere(repo: string): { sql: string; params: unknown[] } {
	return {
		sql: "entity_kind = ? AND (entity_repo = ? OR entity_id LIKE ? ESCAPE '\\')",
		params: [CODEBASE_JOB_ENTITY_KIND, repo, `${escapeLike(repo)}::%`]
	};
}

/** Count every row belonging to `repo` across all cleaned tables. */
export function countRepoScope(db: SQLiteStore, repo: string): RepoCleanupCounts {
	const count = (sql: string, params: unknown[]): number =>
		(db.db.prepare(sql).get(...params) as { c: number } | undefined)?.c ?? 0;
	const job = codebaseJobWhere(repo);

	return {
		queue_jobs: count(`SELECT COUNT(*) AS c FROM ${TABLE_QUEUE_JOBS} WHERE ${job.sql}`, job.params),
		codebase_references: count(`SELECT COUNT(*) AS c FROM ${Q_TABLE_CODEBASE_REFERENCES} WHERE repo = ?`, [repo]),
		codebase_symbols: count(`SELECT COUNT(*) AS c FROM ${Q_TABLE_CODEBASE_SYMBOLS} WHERE repo = ?`, [repo]),
		codebase_files: count(`SELECT COUNT(*) AS c FROM ${Q_TABLE_CODEBASE_FILES} WHERE repo = ?`, [repo]),
		exploration_evidence: count(
			`SELECT COUNT(*) AS c FROM ${Q_TABLE_EXPLORATION_EVIDENCE}
			 WHERE observation_id IN (SELECT id FROM ${Q_TABLE_EXPLORATION_OBSERVATIONS} WHERE repo = ?)`,
			[repo]
		),
		exploration_observations: count(`SELECT COUNT(*) AS c FROM ${Q_TABLE_EXPLORATION_OBSERVATIONS} WHERE repo = ?`, [
			repo
		]),
		kg_observations: count(`SELECT COUNT(*) AS c FROM ${Q_TABLE_OBSERVATIONS} WHERE repo = ?`, [repo]),
		kg_relations: count(`SELECT COUNT(*) AS c FROM ${Q_TABLE_RELATIONS} WHERE repo = ?`, [repo]),
		kg_entities: count(`SELECT COUNT(*) AS c FROM ${Q_TABLE_ENTITIES} WHERE repo = ?`, [repo]),
		kg_degrees: count(`SELECT COUNT(*) AS c FROM ${Q_TABLE_KG_DEGREES} WHERE repo = ?`, [repo]),
		repo_registry: count(`SELECT COUNT(*) AS c FROM ${Q_TABLE_REPO_REGISTRY} WHERE repo = ?`, [repo])
	};
}

/**
 * Delete matching rows in `chunkSize` batches using a rowid keyset cursor (each
 * batch its own immediate transaction + yield). The SQL must select the next
 * chunk with `rowid > ? ORDER BY rowid LIMIT ?` and end with `RETURNING rowid`;
 * the helper binds `params`, then the cursor (last deleted rowid), then the
 * chunk size. Advancing the cursor keeps later chunks from rescanning rows an
 * earlier chunk already removed.
 */
async function deleteInBatches(db: SQLiteStore, sql: string, params: unknown[], chunkSize: number): Promise<number> {
	const limit = Math.max(1, chunkSize);
	const stmt = db.db.prepare(sql);
	let lastRowid = 0;
	let deleted = 0;
	for (;;) {
		const rows = runImmediate(db, () => stmt.all(...params, lastRowid, limit) as Array<{ rowid: number }>);
		const changes = rows.length;
		deleted += changes;
		if (changes === 0) break;
		lastRowid = rows.reduce((max, row) => (row.rowid > max ? row.rowid : max), lastRowid);
		if (changes < limit) break;
		await yieldToEventLoop();
	}
	return deleted;
}

/**
 * Delete every row of a rowid table scoped by `repo` in bounded keyset batches.
 * Callers must pick a table with an implicit `rowid` (not WITHOUT ROWID).
 */
function deleteRepoRowsInBatches(db: SQLiteStore, table: string, repo: string, chunkSize: number): Promise<number> {
	return deleteInBatches(
		db,
		`DELETE FROM ${table} WHERE rowid IN (
			SELECT t.rowid FROM ${table} t
			WHERE t.repo = ? AND t.rowid > ? ORDER BY t.rowid LIMIT ?
		) RETURNING rowid`,
		[repo],
		chunkSize
	);
}

/**
 * Delete every `kg_degrees` row of `repo` in bounded keyset batches.
 *
 * `kg_degrees` is WITHOUT ROWID, so the cursor is its primary-key `node`
 * column instead of an implicit rowid; `node > ? ORDER BY node LIMIT ?` is
 * served by the `(repo, node)` primary key.
 */
async function deleteDegreeRowsInBatches(db: SQLiteStore, repo: string, chunkSize: number): Promise<number> {
	const limit = Math.max(1, chunkSize);
	let cursor: string | null = null;
	let deleted = 0;
	for (;;) {
		const keyset: string = cursor === null ? "" : "AND node > ?";
		const sql: string = `DELETE FROM ${Q_TABLE_KG_DEGREES} WHERE repo = ? AND node IN (
			SELECT node FROM ${Q_TABLE_KG_DEGREES}
			WHERE repo = ? ${keyset} ORDER BY node LIMIT ?
		) RETURNING node`;
		const params: unknown[] = cursor === null ? [repo, repo, limit] : [repo, repo, cursor, limit];
		const rows: Array<{ node: string }> = runImmediate(
			db,
			() => db.db.prepare(sql).all(...params) as Array<{ node: string }>
		);
		const changes = rows.length;
		deleted += changes;
		if (changes === 0) break;
		cursor = rows.reduce((max, row) => (row.node > max ? row.node : max), "");
		if (changes < limit) break;
		await yieldToEventLoop();
	}
	return deleted;
}

/**
 * Delete all symbols of `repo`, deepest-first, in bounded batches.
 *
 * `codebase_symbols.parent_symbol_id` is a self-FK: deleting a parent while a
 * child row still exists violates it immediately. Each batch only deletes rows
 * with no remaining child, so the FK holds at every statement boundary without
 * disabling enforcement; successive passes peel deeper levels until none remain.
 */
async function deleteSymbolsInBatches(db: SQLiteStore, repo: string, chunkSize: number): Promise<number> {
	const limit = Math.max(1, chunkSize);
	const sql = `DELETE FROM ${Q_TABLE_CODEBASE_SYMBOLS} WHERE rowid IN (
		SELECT s.rowid FROM ${Q_TABLE_CODEBASE_SYMBOLS} s
		WHERE s.repo = ? AND NOT EXISTS (
			SELECT 1 FROM ${Q_TABLE_CODEBASE_SYMBOLS} c WHERE c.parent_symbol_id = s.id
		)
		LIMIT ?
	)`;
	let deleted = 0;
	for (;;) {
		const changes = runImmediate(db, () => db.db.prepare(sql).run(repo, limit).changes);
		deleted += changes;
		if (changes === 0) break;
		await yieldToEventLoop();
	}
	return deleted;
}

/**
 * Delete all exploration observations of `repo`, deepest-first, in bounded batches.
 *
 * `exploration_observations.superseded_by` is a self-FK with no ON DELETE
 * clause, so a flat rowid-ordered chunk can delete a parent while the row it
 * superseded still points at it (SQLITE_CONSTRAINT_FOREIGNKEY). Each batch only
 * deletes rows with no remaining referrer, peeling supersession chains from the
 * leaf back until none remain; the FK holds at every statement boundary without
 * disabling enforcement.
 */
async function deleteExplorationObservationsInBatches(
	db: SQLiteStore,
	repo: string,
	chunkSize: number
): Promise<number> {
	const limit = Math.max(1, chunkSize);
	const sql = `DELETE FROM ${Q_TABLE_EXPLORATION_OBSERVATIONS} WHERE rowid IN (
		SELECT o.rowid FROM ${Q_TABLE_EXPLORATION_OBSERVATIONS} o
		WHERE o.repo = ? AND NOT EXISTS (
			SELECT 1 FROM ${Q_TABLE_EXPLORATION_OBSERVATIONS} c WHERE c.superseded_by = o.id
		)
		LIMIT ?
	)`;
	let deleted = 0;
	for (;;) {
		const changes = runImmediate(db, () => db.db.prepare(sql).run(repo, limit).changes);
		deleted += changes;
		if (changes === 0) break;
		await yieldToEventLoop();
	}
	return deleted;
}

/**
 * Build operator VACUUM guidance for the files the cleanup touched.
 * Only file-backed paths are listed (an in-memory store has nothing to reclaim).
 */
export function buildRepoCleanupVacuumGuidance(db: SQLiteStore, totalRows: number, dryRun = false): string {
	if (totalRows === 0) return "No rows matched this repo scope; nothing to delete or vacuum.";
	const paths = new Set<string>();
	const add = (candidate: string | null | undefined): void => {
		if (candidate && candidate !== ":memory:") paths.add(candidate);
	};
	add(db.getDerivedDbPath());
	add(db.getDbPath());
	const domains = db.getDomainDbPaths();
	if (domains) {
		add(domains.kg);
		add(domains.observability);
	}
	const lead = dryRun
		? "Dry run: nothing was deleted. If executed, deleted rows free pages into SQLite's freelist."
		: "Deleted rows free pages into SQLite's freelist; the files do not shrink automatically.";
	const reclaim =
		paths.size > 0
			? `Reclaim space with the server stopped: restart with VACUUM_ON_STARTUP=true or run: ${[...paths]
					.map((p) => `sqlite3 "${p}" 'VACUUM;'`)
					.join(" && ")}.`
			: "Reclaim space on a file-backed store with VACUUM_ON_STARTUP=true or sqlite3 '<db>' 'VACUUM;'.";
	return `${lead} ${reclaim} Bounded incremental vacuum also runs in the maintenance sweep when auto_vacuum=INCREMENTAL.`;
}

/**
 * Remove (or dry-run count) every row of one repo scope.
 *
 * Callers that mutate should hold the store's exclusive write lock
 * (`db.withExclusiveWrite`) to exclude cross-process writers; the maintenance
 * sweep already runs inside that lock. Because that lock is reentrant in-process
 * and cleanup yields between batches, this function independently refuses with
 * {@link IndexInProgressError} while an index run holds the canonical repo key
 * in `indexingRepos` — both dry-run and delete are refused, before any row is
 * counted or removed. An executed cleanup also holds that same key for its
 * whole duration (released in `finally`; dry-run stays unregistered), so an
 * index started after the pre-check is refused instead of interleaving with
 * the yields between batches.
 */
export async function cleanupRepoScope(
	db: SQLiteStore,
	scope: RepoCleanupScope,
	options: RepoCleanupOptions = {}
): Promise<RepoCleanupResult> {
	const repo = canonicalRepoKey(scope.repo);
	if (!repo) throw new Error("cleanupRepoScope requires a non-empty repo");
	const owner = (scope.owner ?? "").trim();
	const dryRun = options.dryRun === true;
	const chunkSize = Math.max(1, options.chunkSize ?? REPO_CLEANUP_CHUNK_SIZE);

	// Refuse before any count/delete while an index run is in flight for this
	// scope; the shared canonical key matches the index lock's key.
	if (indexingRepos.has(repo)) {
		throw new IndexInProgressError(repo);
	}

	if (dryRun) {
		const counts = countRepoScope(db, repo);
		const totalRows = totalCleanupRows(counts);
		return {
			repo,
			owner,
			dryRun: true,
			counts,
			totalRows,
			vacuumGuidance: buildRepoCleanupVacuumGuidance(db, totalRows, true)
		};
	}

	const counts = emptyCleanupCounts();

	// Claim the shared canonical guard for the whole executed cleanup: yields
	// between batches would otherwise let an index started after the pre-check
	// write scope rows mid-prune. Released on both success and error; dry-run
	// returned above without registering.
	indexingRepos.add(repo);
	try {
		// Phase 1 — `queue_jobs` (memory.db) FIRST: no pending job can re-embed or
		// re-extract KG rows for a scope that is about to disappear.
		const job = codebaseJobWhere(repo);
		counts.queue_jobs = await deleteInBatches(
			db,
			`DELETE FROM ${TABLE_QUEUE_JOBS} WHERE rowid IN (
				SELECT q.rowid FROM ${TABLE_QUEUE_JOBS} q
				WHERE ${job.sql} AND q.rowid > ? ORDER BY q.rowid LIMIT ?
			) RETURNING rowid`,
			job.params,
			chunkSize
		);

		// Phase 2 — derived codebase index (codebase.db). References and symbols
		// before files; the FTS delete trigger keeps codebase_symbols_fts in sync.
		counts.codebase_references = await deleteInBatches(
			db,
			`DELETE FROM ${Q_TABLE_CODEBASE_REFERENCES} WHERE rowid IN (
				SELECT r.rowid FROM ${Q_TABLE_CODEBASE_REFERENCES} r
				WHERE r.repo = ? AND r.rowid > ? ORDER BY r.rowid LIMIT ?
			) RETURNING rowid`,
			[repo],
			chunkSize
		);
		counts.codebase_symbols = await deleteSymbolsInBatches(db, repo, chunkSize);
		counts.codebase_files = await deleteInBatches(
			db,
			`DELETE FROM ${Q_TABLE_CODEBASE_FILES} WHERE rowid IN (
				SELECT f.rowid FROM ${Q_TABLE_CODEBASE_FILES} f
				WHERE f.repo = ? AND f.rowid > ? ORDER BY f.rowid LIMIT ?
			) RETURNING rowid`,
			[repo],
			chunkSize
		);

		// Phase 3 — exploration observations + evidence (observability.db), batched:
		// evidence first (rows owned by this repo's observations), then observations.
		counts.exploration_evidence = await deleteInBatches(
			db,
			`DELETE FROM ${Q_TABLE_EXPLORATION_EVIDENCE} WHERE rowid IN (
				SELECT ev.rowid FROM ${Q_TABLE_EXPLORATION_EVIDENCE} ev
				WHERE ev.observation_id IN (
					SELECT o.id FROM ${Q_TABLE_EXPLORATION_OBSERVATIONS} o WHERE o.repo = ?
				)
				AND ev.rowid > ? ORDER BY ev.rowid LIMIT ?
			) RETURNING rowid`,
			[repo],
			chunkSize
		);
		counts.exploration_observations = await deleteExplorationObservationsInBatches(db, repo, chunkSize);

		// Phase 4 — KG graph (kg.db), batched in FK/trigger order: observations,
		// relations (decrement trigger updates/cleans kg_degrees per deleted row),
		// entities (FTS delete trigger), then leftover kg_degrees rows. kg_degrees is
		// WITHOUT ROWID, so it keysets on its (repo, node) key instead of rowid.
		const countDegrees = (): number => {
			const row = db.db.prepare(`SELECT COUNT(*) AS c FROM ${Q_TABLE_KG_DEGREES} WHERE repo = ?`).get(repo) as
				{ c: number } | undefined;
			return row?.c ?? 0;
		};
		counts.kg_observations = await deleteRepoRowsInBatches(db, Q_TABLE_OBSERVATIONS, repo, chunkSize);
		const degreesBefore = countDegrees();
		counts.kg_relations = await deleteRepoRowsInBatches(db, Q_TABLE_RELATIONS, repo, chunkSize);
		counts.kg_entities = await deleteRepoRowsInBatches(db, Q_TABLE_ENTITIES, repo, chunkSize);
		await deleteDegreeRowsInBatches(db, repo, chunkSize);
		// Trigger-driven decrements already removed some degree rows; count every
		// degree row actually removed in this phase, not just the explicit deletes.
		counts.kg_degrees = degreesBefore - countDegrees();

		// Phase 5 — registry row last: while it exists, diagnostics still flag the
		// scope if an earlier phase failed and the caller retries.
		counts.repo_registry = runImmediate(
			db,
			() => db.db.prepare(`DELETE FROM ${Q_TABLE_REPO_REGISTRY} WHERE repo = ?`).run(repo).changes
		);

		const totalRows = totalCleanupRows(counts);
		return {
			repo,
			owner,
			dryRun: false,
			counts,
			totalRows,
			vacuumGuidance: buildRepoCleanupVacuumGuidance(db, totalRows)
		};
	} finally {
		indexingRepos.delete(repo);
	}
}

/**
 * Bounded sweep over registry-recorded repo scopes whose path no longer
 * exists, pruning each through {@link cleanupRepoScope}.
 *
 * Never throws per repo: a failure is logged and reported in `errors`, and the
 * remaining repos still run. The caller owns the write lock (maintenance runs
 * this inside `withExclusiveWrite`).
 */
export async function sweepOrphanedRepoScopes(
	db: SQLiteStore,
	options: OrphanRepoSweepOptions = {}
): Promise<OrphanRepoSweepResult> {
	const dryRun = options.dryRun === true;
	const maxRepos = Math.max(1, options.maxRepos ?? REPO_REGISTRY_SWEEP_MAX_REPOS);
	const diagnostics = diagnoseRepoRegistry(db);
	const targets = diagnostics.missingPaths.slice(0, maxRepos);
	const totals = emptyCleanupCounts();
	const processed: string[] = [];
	const errors: Array<{ repo: string; error: string }> = [];

	for (const repo of targets) {
		const entry = diagnostics.repos.find((candidate) => candidate.repo === repo);
		try {
			const result = await cleanupRepoScope(
				db,
				{ repo, owner: entry?.owner },
				{ dryRun, chunkSize: options.chunkSize }
			);
			addCleanupCounts(totals, result.counts);
			processed.push(repo);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			errors.push({ repo, error: message });
			logger.warn("[RepoCleanup] Orphan repo scope prune failed", { repo, error: message });
		}
	}

	return {
		scanned: diagnostics.repos.length,
		missingPaths: diagnostics.missingPaths,
		processed,
		remaining: diagnostics.missingPaths.length - targets.length,
		dryRun,
		counts: totals,
		totalRows: totalCleanupRows(totals),
		errors
	};
}
