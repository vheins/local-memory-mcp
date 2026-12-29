/**
 * Canonical repository identity — indexing side (issue #168).
 *
 * A linked git worktree or a nested subdirectory must never create a second
 * repo scope in codebase_files / codebase_symbols / codebase_references or the
 * KG/embedding queue jobs. Explicit `codebase-index` calls reject non-canonical
 * targets with WORKTREE_PATH / REPO_PATH_NOT_ROOT / REPO_NAME_MISMATCH; direct
 * service calls normalize to the canonical scope; non-git directories remain
 * supported as standalone roots with their caller-supplied repo name.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { handleCodebaseIndexRepository } from "../../tools/codebase-index";
import {
	autoIndexIfStale,
	clearIndexingRepos,
	createCodebaseIndexService
} from "../../codebase-index/services/indexing-service";
import { indexingRepos } from "../../codebase-index/services/indexing-cache";
import { clearWatchedRepos } from "../../codebase-index/services/file-watcher";
import { createTestStore, type SQLiteStore } from "../../storage/sqlite";
import type { VectorStore } from "../../types";
import { createMockParserPool, waitFor, type ParserPool } from "./indexing-service.shared";
import { addGitWorktree, createGitRepo } from "../fixtures/git-repo";

function noopVectorStore(): VectorStore {
	return {
		async upsert(): Promise<void> {},
		async remove(): Promise<void> {},
		async search(): Promise<[]> {
			return [];
		}
	};
}

function real(target: string): string {
	return fs.realpathSync.native(target);
}

describe("canonical repository identity — codebase-index (issue #168)", () => {
	let tempDir: string;
	let repoRoot: string;
	let worktree: string;
	let subdir: string;
	let store: SQLiteStore;
	let parserPool: ParserPool;

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cbi-canonical-"));
		repoRoot = createGitRepo(path.join(tempDir, "canonical-repo"), {
			"src/main.ts": "export function main() {}\n",
			"src/util.ts": "export function util() {}\n"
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

	function countFor(table: string, repo: string): number {
		const row = store.db.prepare(`SELECT COUNT(*) AS cnt FROM ${table} WHERE repo = ?`).get(repo) as {
			cnt: number;
		};
		return row.cnt;
	}

	it("rejects a linked worktree with WORKTREE_PATH and writes no second scope", async () => {
		const response = await handleCodebaseIndexRepository(
			{ owner: "vheins", json: true, repo: "canonical-repo-feature", repoPath: worktree },
			store,
			noopVectorStore()
		);

		expect(response.isError).toBe(true);
		expect(response.structuredContent).toMatchObject({
			schema: "tool-error",
			code: "WORKTREE_PATH",
			retryable: false,
			details: { repo: "canonical-repo", supplied: path.resolve(worktree), expected: real(repoRoot) }
		});
		expect(countFor("codebase_files", "canonical-repo-feature")).toBe(0);
		expect(countFor("codebase_files", "canonical-repo")).toBe(0);
	});

	it("rejects a nested subdirectory with REPO_PATH_NOT_ROOT", async () => {
		const response = await handleCodebaseIndexRepository(
			{ owner: "vheins", json: true, repo: "canonical-repo", repoPath: subdir },
			store,
			noopVectorStore()
		);

		expect(response.isError).toBe(true);
		expect(response.structuredContent).toMatchObject({
			schema: "tool-error",
			code: "REPO_PATH_NOT_ROOT",
			retryable: false,
			details: { repo: "canonical-repo", supplied: path.resolve(subdir), expected: real(repoRoot) }
		});
		expect(countFor("codebase_files", "canonical-repo")).toBe(0);
	});

	it("rejects a mismatched repo name for a canonical git root with REPO_NAME_MISMATCH", async () => {
		const response = await handleCodebaseIndexRepository(
			{ owner: "vheins", json: true, repo: "alias-scope", repoPath: repoRoot },
			store,
			noopVectorStore()
		);

		expect(response.isError).toBe(true);
		expect(response.structuredContent).toMatchObject({
			schema: "tool-error",
			code: "REPO_NAME_MISMATCH",
			retryable: false,
			details: { repo: "alias-scope", expected: "canonical-repo", supplied: path.resolve(repoRoot) }
		});
		expect(countFor("codebase_files", "alias-scope")).toBe(0);
	});

	it("normalizes a worktree path passed to the service to the canonical scope (no duplicate scope)", async () => {
		const service = createCodebaseIndexService(store, parserPool);
		const result = await service.indexRepository("canonical-repo-feature", worktree);

		expect(result.success).toBe(true);
		// Files are discovered from the CANONICAL root and stored under the canonical name.
		const canonicalFiles = store.codebaseFiles.getFilesByRepo("canonical-repo").map((f) => f.file_path);
		expect(canonicalFiles.sort()).toEqual(["src/main.ts", "src/util.ts"]);

		// No rows exist for the worktree-named scope anywhere.
		expect(countFor("codebase_files", "canonical-repo-feature")).toBe(0);
		expect(countFor("codebase_symbols", "canonical-repo-feature")).toBe(0);
		expect(countFor("codebase_references", "canonical-repo-feature")).toBe(0);

		// KG/embedding queue jobs are keyed on the canonical repo too.
		const jobs = store.db
			.prepare("SELECT entity_id FROM queue_jobs WHERE entity_kind = 'codebase_symbol'")
			.all() as Array<{ entity_id: string }>;
		expect(jobs.length).toBeGreaterThan(0);
		expect(jobs.every((job) => job.entity_id.startsWith("canonical-repo::"))).toBe(true);
	});

	it("normalizes a nested subdirectory to the same canonical scope as the root", async () => {
		const service = createCodebaseIndexService(store, parserPool);
		await service.indexRepository("canonical-repo", repoRoot);
		const filesAfterRoot = store.codebaseFiles.getFilesByRepo("canonical-repo").length;
		expect(filesAfterRoot).toBe(2);

		// A direct call with the nested path + alias name lands in the SAME scope.
		const result = await service.indexRepository("alias-scope", subdir);
		expect(result.success).toBe(true);
		expect(store.codebaseFiles.getFilesByRepo("canonical-repo").length).toBe(2);
		expect(store.codebaseFiles.getFilesByRepo("alias-scope").length).toBe(0);
	});

	it("keys the indexing lock on the canonical repo name (worktree alias shares the lock)", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const basePool = createMockParserPool();
		const blockingPool: ParserPool = {
			async initialize() {
				await basePool.initialize();
			},
			isInitialized() {
				return basePool.isInitialized();
			},
			async parseFile(filePath, sourceCode) {
				await gate;
				return basePool.parseFile(filePath, sourceCode);
			}
		};

		const service = createCodebaseIndexService(store, blockingPool);
		const inFlight = service.indexRepository("canonical-repo-feature", worktree);

		await waitFor(() => indexingRepos.has("canonical-repo"));
		expect(indexingRepos.has("canonical-repo-feature")).toBe(false);

		// autoIndexIfStale with the worktree alias sees the canonical lock.
		const autoResult = await autoIndexIfStale("canonical-repo-feature", worktree, store, blockingPool);
		expect(autoResult.status).toBe("already_indexing");

		release();
		await inFlight;
	});

	it("treats a worktree alias as fresh when the canonical repo is already indexed", async () => {
		const service = createCodebaseIndexService(store, parserPool);
		await service.indexRepository("canonical-repo", repoRoot);

		const result = await autoIndexIfStale("canonical-repo-feature", worktree, store, parserPool);
		expect(result.status).toBe("skipped");
		expect(result.reason).toContain("fresh");
	});

	it("keeps a non-git directory as a supported standalone root with its caller-supplied repo name", async () => {
		const plainDir = path.join(tempDir, "plain-project");
		fs.mkdirSync(path.join(plainDir, "src"), { recursive: true });
		fs.writeFileSync(path.join(plainDir, "src", "app.ts"), "export function app() {}\n", "utf-8");

		const service = createCodebaseIndexService(store, parserPool);
		const result = await service.indexRepository("custom-scope", plainDir);
		expect(result.success).toBe(true);
		expect(store.codebaseFiles.getFilesByRepo("custom-scope").length).toBe(1);
		expect(store.codebaseFiles.getFilesByRepo("plain-project").length).toBe(0);
	});
});
