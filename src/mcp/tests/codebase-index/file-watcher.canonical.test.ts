/**
 * Canonical repository identity — file watcher registry (issue #168).
 *
 * Registering a linked worktree or nested subdirectory must resolve to the
 * SAME watcher entry as the canonical repository root (one repo → one watcher
 * entry keyed by the canonical name, path = canonical root), so the sweep never
 * indexes a second scope. Non-git directories keep caller-supplied keys.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	clearWatchedRepos,
	listWatchedRepos,
	registerRepo,
	sweepWatchedRepos,
	unregisterRepo
} from "../../codebase-index/services/file-watcher";
import { clearIndexingRepos, createCodebaseIndexService } from "../../codebase-index/services/indexing-service";
import { createTestStore, type SQLiteStore } from "../../storage/sqlite";
import { createMockParserPool, type ParserPool } from "./indexing-service.shared";
import { addGitWorktree, createGitRepo } from "../fixtures/git-repo";

function real(target: string): string {
	return fs.realpathSync.native(target);
}

describe("file-watcher — canonical repo identity (issue #168)", () => {
	let tempDir: string;
	let repoRoot: string;
	let worktree: string;
	let subdir: string;
	let store: SQLiteStore;
	let parserPool: ParserPool;

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw-canonical-"));
		repoRoot = createGitRepo(path.join(tempDir, "canonical-repo"), {
			"src/main.ts": "export function main() {}\n"
		});
		subdir = path.join(repoRoot, "src");
		worktree = addGitWorktree(repoRoot, path.join(tempDir, "canonical-repo-feature"));
		store = await createTestStore();
		parserPool = createMockParserPool();
	});

	afterEach(() => {
		clearIndexingRepos();
		clearWatchedRepos();
		store.close();
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it("dedupes worktree and nested-subdir registration onto the canonical entry", () => {
		registerRepo("canonical-repo", repoRoot);
		registerRepo("canonical-repo-feature", worktree);
		registerRepo("alias-name", subdir);

		expect(listWatchedRepos().size).toBe(1);
		const entry = listWatchedRepos().get("canonical-repo");
		expect(entry).toBeDefined();
		expect(entry!.repoPath).toBe(real(repoRoot));
		expect(listWatchedRepos().has("canonical-repo-feature")).toBe(false);
		expect(listWatchedRepos().has("alias-name")).toBe(false);
	});

	it("registration order does not matter — worktree first still lands on canonical entry", () => {
		registerRepo("canonical-repo-feature", worktree);
		registerRepo("canonical-repo", repoRoot);

		expect(listWatchedRepos().size).toBe(1);
		expect(listWatchedRepos().get("canonical-repo")!.repoPath).toBe(real(repoRoot));

		unregisterRepo("canonical-repo");
		expect(listWatchedRepos().size).toBe(0);
	});

	it("sweep keys the canonical repo only — a stale worktree-named entry never indexes", async () => {
		const service = createCodebaseIndexService(store, parserPool);
		await service.indexRepository("canonical-repo", repoRoot);

		// Register via the worktree path (alias name supplied) — must map to canonical.
		registerRepo("canonical-repo-feature", worktree);

		const outcome = await sweepWatchedRepos(store, parserPool, { ttlMs: 0 });
		expect(outcome.triggered).toEqual(["canonical-repo"]);
		expect(store.codebaseSymbols.getSymbolsByRepo("canonical-repo-feature").length).toBe(0);
	});

	it("keeps non-git directories keyed by the caller-supplied repo name", () => {
		const plainDir = path.join(tempDir, "plain-project");
		fs.mkdirSync(plainDir);
		registerRepo("custom-scope", plainDir);
		registerRepo("another-scope", plainDir);

		expect(listWatchedRepos().size).toBe(2);
		expect(listWatchedRepos().get("custom-scope")!.repoPath).toBe(path.resolve(plainDir));
	});
});
