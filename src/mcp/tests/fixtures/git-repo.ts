/**
 * Real-git test fixtures for canonical repo identity tests (issue #168).
 *
 * Creates throwaway repositories in temp directories only (never the repo
 * tree) using the local `git` binary; a missing/failing git throws loudly so a
 * broken fixture is never mistaken for a passing test.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

function runGit(args: string[], cwd: string): void {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (result.status !== 0) {
		throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout || "unknown error"}`);
	}
}

/**
 * Create a real git repository at `root` with one commit containing `files`.
 * @returns The resolved repo root.
 */
export function createGitRepo(root: string, files: Record<string, string> = { "README.md": "# fixture\n" }): string {
	fs.mkdirSync(root, { recursive: true });
	for (const [rel, content] of Object.entries(files)) {
		const abs = path.join(root, rel);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, content, "utf-8");
	}
	runGit(["init", "-q"], root);
	runGit(["add", "-A"], root);
	runGit(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "init"], root);
	return path.resolve(root);
}

/**
 * Add a detached linked git worktree to the repository at `repoRoot`.
 * @returns The resolved worktree path.
 */
export function addGitWorktree(repoRoot: string, worktreePath: string): string {
	runGit(["worktree", "add", "-q", "--detach", worktreePath], repoRoot);
	return path.resolve(worktreePath);
}
