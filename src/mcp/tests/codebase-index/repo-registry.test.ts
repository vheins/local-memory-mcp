/**
 * Persisted repo registry tests (TASK-019C).
 *
 * Covers the durable registry row (upsert/update, persistence across a store
 * restart), health diagnostics (missing path, duplicate canonical scope,
 * unregistered index scope), the `recordIndexedRepo` write helper, and the
 * `codebase-index(action:"registry")` tool mode.
 */

import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SQLiteStore, createTestStore } from "../../storage/sqlite";
import { diagnoseRepoRegistry, recordIndexedRepo } from "../../codebase-index/services/repo-registry";
import { handleCodebaseIndex } from "../../tools/codebase-index-sdk";
import type { VectorStore } from "../../types";

const OWNER = "vheins";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lmm-repo-registry-"));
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

afterEach(() => {
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("repo registry persistence (TASK-019C)", () => {
	it("upserts one row per repo and preserves owner/canonical fields when later writes omit them", async () => {
		const db = await createTestStore();
		try {
			db.repoRegistry.upsert({
				repo: "alpha",
				repoPath: "/work/alpha",
				owner: OWNER,
				lastIndexedAt: "2026-01-01T00:00:00.000Z",
				canonicalGitRoot: "/work/alpha",
				gitRemote: "git@github.com:vheins/alpha.git"
			});
			db.repoRegistry.upsert({
				repo: "alpha",
				repoPath: "/work/alpha-moved",
				lastIndexedAt: "2026-02-02T00:00:00.000Z"
			});

			const row = db.repoRegistry.getByRepo("alpha")!;
			expect(row.repo_path).toBe("/work/alpha-moved");
			expect(row.owner).toBe(OWNER);
			expect(row.last_indexed_at).toBe("2026-02-02T00:00:00.000Z");
			expect(row.canonical_git_root).toBe("/work/alpha");
			expect(row.git_remote).toBe("git@github.com:vheins/alpha.git");
			expect(db.repoRegistry.list().map((r) => r.repo)).toEqual(["alpha"]);
			expect(db.repoRegistry.deleteByRepo("alpha")).toBe(true);
			expect(db.repoRegistry.getByRepo("alpha")).toBeNull();
		} finally {
			db.close();
		}
	});

	it("survives a store restart (file-backed)", () => {
		const dir = makeTempDir();
		const dbPath = path.join(dir, "memory.db");
		const repoPath = path.join(dir, "project");

		const first = new SQLiteStore(dbPath);
		try {
			first.repoRegistry.upsert({
				repo: "durable",
				repoPath,
				owner: OWNER,
				lastIndexedAt: "2026-03-03T00:00:00.000Z",
				canonicalGitRoot: repoPath,
				gitRemote: "git@github.com:vheins/durable.git"
			});
		} finally {
			first.close();
		}

		const reopened = new SQLiteStore(dbPath);
		try {
			const row = reopened.repoRegistry.getByRepo("durable")!;
			expect(row.repo_path).toBe(repoPath);
			expect(row.owner).toBe(OWNER);
			expect(row.last_indexed_at).toBe("2026-03-03T00:00:00.000Z");
			expect(row.canonical_git_root).toBe(repoPath);
			expect(row.git_remote).toBe("git@github.com:vheins/durable.git");
		} finally {
			reopened.close();
		}
	});

	it("recordIndexedRepo records a standalone non-git root with its resolved path", async () => {
		const db = await createTestStore();
		try {
			const dir = makeTempDir();
			recordIndexedRepo(db, {
				repo: "standalone",
				repoPath: dir,
				owner: OWNER,
				lastIndexedAt: "2026-04-04T00:00:00.000Z"
			});
			const row = db.repoRegistry.getByRepo("standalone")!;
			expect(row.repo_path).toBe(path.resolve(dir));
			expect(row.owner).toBe(OWNER);
			expect(row.last_indexed_at).toBe("2026-04-04T00:00:00.000Z");
			expect(row.canonical_git_root).toBeNull();
		} finally {
			db.close();
		}
	});
});

describe("repo registry diagnostics (TASK-019C)", () => {
	it("reports missing paths, duplicate canonical scopes, and unregistered index scopes", async () => {
		const db = await createTestStore();
		try {
			const liveDir = makeTempDir();
			const missingPath = path.join(makeTempDir(), "removed-checkout");
			const sharedCanonical = "/checkouts/shared-repo";

			db.repoRegistry.upsert({
				repo: "live-repo",
				repoPath: liveDir,
				owner: OWNER,
				canonicalGitRoot: sharedCanonical
			});
			db.repoRegistry.upsert({
				repo: "dup-repo",
				repoPath: liveDir,
				owner: OWNER,
				canonicalGitRoot: sharedCanonical
			});
			db.repoRegistry.upsert({ repo: "missing-repo", repoPath: missingPath, owner: OWNER });
			db.codebaseFiles.upsertFile({ repo: "unregistered-repo", file_path: "src/x.ts", language: "typescript" });

			const diag = diagnoseRepoRegistry(db);

			expect(diag.missingPaths).toEqual(["missing-repo"]);
			expect(diag.duplicateScopes).toEqual([{ key: sharedCanonical, repos: ["dup-repo", "live-repo"] }]);
			expect(diag.unregisteredScopes).toEqual(["unregistered-repo"]);

			const live = diag.repos.find((entry) => entry.repo === "live-repo")!;
			expect(live.pathExists).toBe(true);
			expect(live.duplicateOf).toEqual(["dup-repo"]);
			expect(diag.repos.find((entry) => entry.repo === "missing-repo")!.pathExists).toBe(false);
			expect(diag.repos.find((entry) => entry.repo === "dup-repo")!.duplicateOf).toEqual(["live-repo"]);
		} finally {
			db.close();
		}
	});

	it("returns registry diagnostics through the codebase-index tool registry mode", async () => {
		const db = await createTestStore();
		try {
			const liveDir = makeTempDir();
			const sharedCanonical = "/checkouts/shared-repo";
			db.repoRegistry.upsert({ repo: "dup-a", repoPath: liveDir, canonicalGitRoot: sharedCanonical });
			db.repoRegistry.upsert({ repo: "dup-b", repoPath: liveDir, canonicalGitRoot: sharedCanonical });
			db.repoRegistry.upsert({
				repo: "gone",
				repoPath: path.join(makeTempDir(), "gone"),
				owner: OWNER
			});

			const response = await handleCodebaseIndex(
				{ owner: OWNER, repo: "dup-a", action: "registry" },
				db,
				noopVectorStore()
			);
			expect(response.isError).toBe(false);
			expect(response.structuredContent).toMatchObject({
				missingPaths: ["gone"],
				duplicateScopes: [{ key: sharedCanonical, repos: ["dup-a", "dup-b"] }]
			});
			const text = response.content?.[0];
			expect(text?.type === "text" ? text.text : "").toContain("MISSING_PATH");
		} finally {
			db.close();
		}
	});
});
