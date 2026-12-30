/**
 * Canonical repository identity resolution (issue #168).
 *
 * Covers the path → canonical identity matrix: non-git standalone directory,
 * git repo root, nested subdirectory (REPO_PATH_NOT_ROOT), linked git worktree
 * (WORKTREE_PATH), and a nested subdirectory inside a worktree.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveCanonicalRepoIdentity, validateCanonicalRepoPath } from "../../utils/repo-identity";
import { addGitWorktree, createGitRepo } from "../fixtures/git-repo";

function real(target: string): string {
	return fs.realpathSync.native(target);
}

/** Run `fn` with an empty PATH so the git probe fails and the fallback path is used. */
function withoutGit<T>(fn: () => T): T {
	const originalPath = process.env.PATH;
	process.env.PATH = "";
	try {
		return fn();
	} finally {
		if (originalPath === undefined) delete process.env.PATH;
		else process.env.PATH = originalPath;
	}
}

describe("canonical repo identity (issue #168)", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-identity-"));
	});

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it("treats a non-git directory as a supported standalone root", () => {
		const dir = path.join(tempDir, "plain-project");
		fs.mkdirSync(dir);
		const identity = resolveCanonicalRepoIdentity(dir);
		expect(identity).toMatchObject({
			repoPath: path.resolve(dir),
			repoName: "plain-project",
			isGitRepo: false,
			isWorktree: false,
			isNested: false
		});
		expect(validateCanonicalRepoPath(dir)).toEqual({ ok: true, identity });
	});

	it("degrades a nonexistent path to standalone identity without throwing", () => {
		const missing = path.join(tempDir, "does-not-exist");
		const identity = resolveCanonicalRepoIdentity(missing);
		expect(identity).toMatchObject({
			repoPath: path.resolve(missing),
			repoName: "does-not-exist",
			isGitRepo: false,
			isWorktree: false,
			isNested: false
		});
	});

	it("accepts a git repository root with canonical name/path", () => {
		const repoRoot = createGitRepo(path.join(tempDir, "canonical-repo"));
		const identity = resolveCanonicalRepoIdentity(repoRoot);
		expect(identity).toMatchObject({
			repoPath: real(repoRoot),
			repoName: "canonical-repo",
			isGitRepo: true,
			isWorktree: false,
			isNested: false
		});
		expect(validateCanonicalRepoPath(repoRoot).ok).toBe(true);
	});

	it("normalises a nested subdirectory to the repo root and rejects REPO_PATH_NOT_ROOT", () => {
		const repoRoot = createGitRepo(path.join(tempDir, "canonical-repo"), { "src/a.ts": "export const a = 1;\n" });
		const subdir = path.join(repoRoot, "src");

		const identity = resolveCanonicalRepoIdentity(subdir);
		expect(identity).toMatchObject({
			repoPath: real(repoRoot),
			repoName: "canonical-repo",
			isGitRepo: true,
			isWorktree: false,
			isNested: true
		});

		const validation = validateCanonicalRepoPath(subdir);
		expect(validation.ok).toBe(false);
		if (validation.ok) throw new Error("expected rejection");
		expect(validation.code).toBe("REPO_PATH_NOT_ROOT");
		expect(validation.details).toMatchObject({
			repo: "canonical-repo",
			supplied: path.resolve(subdir),
			expected: real(repoRoot)
		});
	});

	it("normalises a linked worktree to the main repo root and rejects WORKTREE_PATH", () => {
		const repoRoot = createGitRepo(path.join(tempDir, "canonical-repo"));
		const worktree = addGitWorktree(repoRoot, path.join(tempDir, "canonical-repo-feature"));

		const identity = resolveCanonicalRepoIdentity(worktree);
		expect(identity).toMatchObject({
			repoPath: real(repoRoot),
			repoName: "canonical-repo",
			isGitRepo: true,
			isWorktree: true,
			isNested: false
		});

		const validation = validateCanonicalRepoPath(worktree);
		expect(validation.ok).toBe(false);
		if (validation.ok) throw new Error("expected rejection");
		expect(validation.code).toBe("WORKTREE_PATH");
		expect(validation.details).toMatchObject({
			repo: "canonical-repo",
			supplied: path.resolve(worktree),
			expected: real(repoRoot)
		});
	});

	it("rejects a subdirectory inside a linked worktree as WORKTREE_PATH", () => {
		const repoRoot = createGitRepo(path.join(tempDir, "canonical-repo"), { "src/a.ts": "export const a = 1;\n" });
		const worktree = addGitWorktree(repoRoot, path.join(tempDir, "canonical-repo-feature"));
		const nested = path.join(worktree, "src");

		const validation = validateCanonicalRepoPath(nested);
		expect(validation.ok).toBe(false);
		if (validation.ok) throw new Error("expected rejection");
		expect(validation.code).toBe("WORKTREE_PATH");
		expect(validation.details.expected).toBe(real(repoRoot));
	});

	it("resolves a nested path in a linked worktree under filesystem fallback", () => {
		const repoRoot = createGitRepo(path.join(tempDir, "canonical-repo"), { "src/a.ts": "export const a = 1;\n" });
		const worktree = addGitWorktree(repoRoot, path.join(tempDir, "canonical-repo-feature"));
		const nested = path.join(worktree, "src");

		const rootIdentity = withoutGit(() => resolveCanonicalRepoIdentity(worktree));
		expect(rootIdentity).toMatchObject({
			repoPath: real(repoRoot),
			repoName: "canonical-repo",
			isGitRepo: true,
			isWorktree: true,
			isNested: false
		});

		const identity = withoutGit(() => resolveCanonicalRepoIdentity(nested));
		expect(identity).toMatchObject({
			repoPath: real(repoRoot),
			repoName: "canonical-repo",
			isGitRepo: true,
			isWorktree: true,
			isNested: true
		});

		const validation = withoutGit(() => validateCanonicalRepoPath(nested));
		expect(validation.ok).toBe(false);
		if (validation.ok) throw new Error("expected rejection");
		expect(validation.code).toBe("WORKTREE_PATH");
		expect(validation.details).toMatchObject({
			repo: "canonical-repo",
			supplied: path.resolve(nested),
			expected: real(repoRoot)
		});
	});

	it("detects the worktrees marker with forward-slash and native separators under fallback", () => {
		const mainRoot = path.join(tempDir, "main-repo");
		const worktreeRoot = path.join(tempDir, "main-repo-feature");
		fs.mkdirSync(path.join(mainRoot, ".git", "worktrees", "feature"), { recursive: true });
		fs.mkdirSync(worktreeRoot, { recursive: true });
		const nativeGitDir = path.join(mainRoot, ".git", "worktrees", "feature");
		const forwardGitDir = nativeGitDir.split(path.sep).join("/");

		for (const gitDir of [forwardGitDir, nativeGitDir]) {
			fs.writeFileSync(path.join(worktreeRoot, ".git"), `gitdir: ${gitDir}\n`, "utf-8");
			const identity = withoutGit(() => resolveCanonicalRepoIdentity(worktreeRoot));
			expect(identity).toMatchObject({
				repoPath: path.resolve(mainRoot),
				repoName: "main-repo",
				isGitRepo: true,
				isWorktree: true,
				isNested: false
			});
		}
	});
});
