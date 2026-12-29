/**
 * Session defaults under canonical repository identity (issue #168).
 *
 * A session rooted in a linked git worktree (or a nested subdirectory of a
 * checkout) must resolve to the canonical repository name/root so session
 * defaults never create a second repo scope.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applySessionRoots, createSessionContext, inferRepoFromSession } from "../session";
import { addGitWorktree, createGitRepo } from "./fixtures/git-repo";

function fileUri(absPath: string): string {
	return `file://${absPath.startsWith("/") ? "" : "/"}${absPath}`;
}

function real(target: string): string {
	return fs.realpathSync.native(target);
}

describe("session repo resolution — canonical identity (issue #168)", () => {
	let tempDir: string;
	let repoRoot: string;
	let worktree: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "session-canonical-"));
		repoRoot = createGitRepo(path.join(tempDir, "canonical-repo"), { "src/a.ts": "export const a = 1;\n" });
		worktree = addGitWorktree(repoRoot, path.join(tempDir, "canonical-repo-feature"));
	});

	afterEach(() => {
		vi.restoreAllMocks();
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it("createSessionContext resolves a worktree CWD to the canonical repo name/root", () => {
		vi.spyOn(process, "cwd").mockReturnValue(worktree);
		const session = createSessionContext();
		expect(session.repo).toBe("canonical-repo");
		expect(session.projectPath).toBe(real(repoRoot));
	});

	it("createSessionContext resolves a nested subdirectory CWD to the canonical repo", () => {
		vi.spyOn(process, "cwd").mockReturnValue(path.join(repoRoot, "src"));
		const session = createSessionContext();
		expect(session.repo).toBe("canonical-repo");
		expect(session.projectPath).toBe(real(repoRoot));
	});

	it("inferRepoFromSession resolves a single worktree root to the canonical repo name", () => {
		vi.spyOn(process, "cwd").mockReturnValue(tempDir);
		const session = createSessionContext();
		session.roots = [{ uri: fileUri(worktree) }];
		expect(inferRepoFromSession(session)).toBe("canonical-repo");
	});

	it("inferRepoFromSession resolves a single nested-subdir root to the canonical repo name", () => {
		vi.spyOn(process, "cwd").mockReturnValue(tempDir);
		const session = createSessionContext();
		session.roots = [{ uri: fileUri(path.join(repoRoot, "src")) }];
		expect(inferRepoFromSession(session)).toBe("canonical-repo");
	});

	it("applySessionRoots resolves a worktree root to canonical repo + projectPath", () => {
		vi.spyOn(process, "cwd").mockReturnValue(tempDir);
		const session = createSessionContext();
		applySessionRoots(session, [{ uri: fileUri(worktree) }]);
		expect(session.repo).toBe("canonical-repo");
		expect(session.projectPath).toBe(real(repoRoot));
	});
});
