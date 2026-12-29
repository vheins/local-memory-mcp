import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SQLiteStore, createTestStore } from "../storage/sqlite";

/**
 * Regression net for TASK-025: repo-leading index on
 * `observability.exploration_observations(repo)`.
 *
 * Chunked repo cleanup filters only `repo = ?`, so without a repo-leading index
 * the exploration-evidence subquery and the observation delete forced a table
 * scan per chunk. The index lives in the observability domain schema
 * (`OBSERVABILITY_SCHEMA_DDL`) because the split moved the table out of `main`;
 * `ensureDomainReady` re-applies that static DDL (`CREATE INDEX IF NOT EXISTS`)
 * on every startup, so existing split stores gain the index on reopen.
 */
describe("observability exploration_observations repo index (TASK-025)", () => {
	it("fresh store has idx_exploration_obs_repo and cleanup repo predicates are index-served", async () => {
		const store = await createTestStore();
		try {
			const index = store.db
				.prepare(
					"SELECT name, sql FROM observability.sqlite_master WHERE type = 'index' AND name = 'idx_exploration_obs_repo'"
				)
				.get() as { name: string; sql: string } | undefined;
			expect(index).toBeDefined();
			expect(index?.sql).toContain("exploration_observations(repo)");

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
		} finally {
			store.close();
		}
	});

	it("reopening an existing split store re-creates a missing index idempotently", () => {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lmcp-exploration-repo-index-"));
		try {
			const dbPath = path.join(tempDir, "memory.db");
			const first = new SQLiteStore(dbPath);
			try {
				first.db.exec("DROP INDEX observability.idx_exploration_obs_repo");
				const dropped = first.db
					.prepare(
						"SELECT name FROM observability.sqlite_master WHERE type = 'index' AND name = 'idx_exploration_obs_repo'"
					)
					.get() as { name: string } | undefined;
				expect(dropped).toBeUndefined();
			} finally {
				first.close();
			}

			const reopened = new SQLiteStore(dbPath);
			try {
				const restored = reopened.db
					.prepare(
						"SELECT name FROM observability.sqlite_master WHERE type = 'index' AND name = 'idx_exploration_obs_repo'"
					)
					.get() as { name: string } | undefined;
				expect(restored?.name).toBe("idx_exploration_obs_repo");
			} finally {
				reopened.close();
			}
		} finally {
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
	});
});
