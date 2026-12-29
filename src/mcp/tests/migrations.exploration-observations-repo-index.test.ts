import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SQLiteStore, createTestStore } from "../storage/sqlite";

/**
 * Regression net for TASK-025 and TASK-026: repo-leading and superseded_by
 * indexes on `observability.exploration_observations`.
 *
 * Chunked repo cleanup filters only `repo = ?`, so without a repo-leading index
 * the exploration-evidence subquery and the observation delete forced a table
 * scan per chunk. The deepest-first observation delete additionally probes
 * `superseded_by = o.id` for each candidate, so without an index on that column
 * the NOT EXISTS child lookup and self-FK check scanned the table per pass.
 * Both indexes live in the observability domain schema (`OBSERVABILITY_SCHEMA_DDL`)
 * because the split moved the table out of `main`; `ensureDomainReady` re-applies
 * that static DDL (`CREATE INDEX IF NOT EXISTS`) on every startup, so existing
 * split stores gain the indexes on reopen.
 */
describe("observability exploration_observations repo and superseded_by indexes (TASK-025/TASK-026)", () => {
	it("fresh store has cleanup indexes and both predicates are index-served", async () => {
		const store = await createTestStore();
		try {
			for (const [name, fragment] of [
				["idx_exploration_obs_repo", "exploration_observations(repo)"],
				["idx_exploration_obs_superseded_by", "exploration_observations(superseded_by)"]
			] as const) {
				const index = store.db
					.prepare("SELECT name, sql FROM observability.sqlite_master WHERE type = 'index' AND name = ?")
					.get(name) as { name: string; sql: string } | undefined;
				expect(index, `${name} must exist`).toBeDefined();
				expect(index?.sql).toContain(fragment);
			}

			const plan = (sql: string, params: unknown[]): string =>
				(store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>)
					.map((row) => row.detail)
					.join(" | ");

			const repoLookup = plan("SELECT id FROM exploration_observations WHERE repo = ?", ["repo-x"]);
			expect(repoLookup).toContain("idx_exploration_obs_repo");
			expect(repoLookup).not.toMatch(/\bSCAN\b/);

			// Exact exploration-evidence batch delete shape from repo-cleanup.ts.
			const evidenceDelete = plan(
				`DELETE FROM exploration_evidence WHERE rowid IN (
					SELECT ev.rowid FROM exploration_evidence ev
					WHERE ev.observation_id IN (
						SELECT o.id FROM exploration_observations o WHERE o.repo = ?
					)
					AND ev.rowid > ? ORDER BY ev.rowid LIMIT ?
				) RETURNING rowid`,
				["repo-x", 0, 100]
			);
			expect(evidenceDelete).toContain("idx_exploration_obs_repo");
			expect(evidenceDelete).not.toMatch(/\bSCAN (?:o|exploration_observations)\b/);

			// Exact deepest-first observation delete shape from repo-cleanup.ts:
			// the NOT EXISTS child lookup must use idx_exploration_obs_superseded_by.
			const observationDelete = plan(
				`DELETE FROM exploration_observations WHERE rowid IN (
					SELECT o.rowid FROM exploration_observations o
					WHERE o.repo = ? AND NOT EXISTS (
						SELECT 1 FROM exploration_observations c WHERE c.superseded_by = o.id
					)
					LIMIT ?
				)`,
				["repo-x", 100]
			);
			expect(observationDelete).toContain("idx_exploration_obs_superseded_by");
			expect(observationDelete).not.toMatch(/\bSCAN (?:c|exploration_observations)\b/);
		} finally {
			store.close();
		}
	});

	it("reopening an existing split store re-creates missing cleanup indexes idempotently", () => {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lmcp-exploration-repo-index-"));
		const indexNames = ["idx_exploration_obs_repo", "idx_exploration_obs_superseded_by"];
		const indexExists = (store: SQLiteStore, name: string): boolean =>
			store.db.prepare("SELECT name FROM observability.sqlite_master WHERE type = 'index' AND name = ?").get(name) !==
			undefined;
		try {
			const dbPath = path.join(tempDir, "memory.db");
			const first = new SQLiteStore(dbPath);
			try {
				for (const name of indexNames) {
					first.db.exec(`DROP INDEX observability.${name}`);
					expect(indexExists(first, name), `${name} must be dropped`).toBe(false);
				}
			} finally {
				first.close();
			}

			const reopened = new SQLiteStore(dbPath);
			try {
				for (const name of indexNames) {
					expect(indexExists(reopened, name), `${name} must be restored`).toBe(true);
				}
			} finally {
				reopened.close();
			}
		} finally {
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
	});
});
