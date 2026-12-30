/**
 * Canonical repository identity resolution (issue #168).
 *
 * A git repository has exactly ONE canonical identity: its main working tree
 * root and the basename of that root. A linked git worktree (`git worktree
 * add`), a nested subdirectory of a checkout, or any other alias path points
 * into the same repository. Without canonicalisation each alias can be indexed
 * under its own repo scope, producing duplicate codebase/KG rows (the host
 * bloat measured in issue #168).
 *
 * Resolution outcomes:
 *   - git repository root        → canonical root + its basename (`isNested: false`)
 *   - linked git worktree        → canonicalised to the main repository root,
 *                                  flagged `isWorktree` (explicit indexing
 *                                  rejects with `WORKTREE_PATH`)
 *   - nested subdirectory of a
 *     git repository             → canonicalised to the repo root, flagged
 *                                  `isNested` (explicit indexing rejects with
 *                                  `REPO_PATH_NOT_ROOT`)
 *   - non-git directory          → SUPPORTED as a standalone directory root:
 *                                  canonical path is the resolved directory
 *                                  itself and the caller's repo name is kept
 *                                  (unchanged legacy behaviour for temp/plain
 *                                  project directories)
 *   - nonexistent path / git
 *     unavailable                → degrades to the non-git standalone identity
 *
 * Detection uses `git rev-parse --show-toplevel --git-dir --git-common-dir`
 * (a git-dir that differs from the common dir identifies a linked worktree). A
 * cheap `.git` ancestor walk avoids spawning git for the common non-git case,
 * and a filesystem fallback covers a missing/failing git binary. Every helper
 * is total: it never throws.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

/** Timeout (ms) for the git identity probe; exceeded → filesystem fallback. */
const GIT_PROBE_TIMEOUT_MS = 2000;

/** Machine-readable error codes for a non-canonical explicit index target. */
export type RepoIdentityErrorCode = "WORKTREE_PATH" | "REPO_PATH_NOT_ROOT";

/** Canonical identity of the repository a path belongs to. */
export interface CanonicalRepoIdentity {
	/** Absolute path the caller supplied (resolved, not necessarily canonical). */
	requestedPath: string;
	/** Canonical repository root (main repo root for a linked worktree). */
	repoPath: string;
	/** Canonical repo name — basename of {@link repoPath}. */
	repoName: string;
	/** Whether the path is inside a git working tree. */
	isGitRepo: boolean;
	/** Whether the path is a linked git worktree (root or anything inside it). */
	isWorktree: boolean;
	/** Whether the path is a nested subdirectory of the repository root. */
	isNested: boolean;
}

/** Failure payload for an explicit index target that is not a canonical root. */
export interface CanonicalRepoIdentityError {
	ok: false;
	code: RepoIdentityErrorCode;
	message: string;
	details: { repo: string; supplied: string; expected: string };
}

/** Result of {@link validateCanonicalRepoPath}. */
export type CanonicalRepoValidation = { ok: true; identity: CanonicalRepoIdentity } | CanonicalRepoIdentityError;

interface GitProbe {
	toplevel: string;
	gitDir: string;
	commonDir: string;
}

/** Resolve symlinks when possible; never throws. */
function realpathSafe(target: string): string {
	try {
		return fs.realpathSync.native(target);
	} catch {
		return path.resolve(target);
	}
}

/** Compare two paths by realpath identity when possible, else by resolve. */
function samePath(a: string, b: string): boolean {
	return realpathSafe(a) === realpathSafe(b);
}

/** `fs.statSync` that returns null instead of throwing. */
function statSafe(target: string): fs.Stats | null {
	try {
		return fs.statSync(target);
	} catch {
		return null;
	}
}

/** Standalone (non-git / nonexistent) identity — the directory is its own root. */
function standaloneIdentity(requestedPath: string): CanonicalRepoIdentity {
	return {
		requestedPath,
		repoPath: requestedPath,
		repoName: path.basename(requestedPath),
		isGitRepo: false,
		isWorktree: false,
		isNested: false
	};
}

/**
 * Walk from `dirPath` up to the filesystem root and return the first directory
 * containing a `.git` entry (worktree `.git` files included), or null.
 */
function findGitAncestor(dirPath: string): string | null {
	let current = dirPath;
	for (;;) {
		if (fs.existsSync(path.join(current, ".git"))) return current;
		const parent = path.dirname(current);
		if (parent === current) return null;
		current = parent;
	}
}

/** Run `git rev-parse` to resolve toplevel / git-dir / common-dir; null on failure. */
function probeGit(dirPath: string): GitProbe | null {
	try {
		const result = spawnSync("git", ["rev-parse", "--show-toplevel", "--git-dir", "--git-common-dir"], {
			cwd: dirPath,
			encoding: "utf8",
			timeout: GIT_PROBE_TIMEOUT_MS,
			stdio: ["ignore", "pipe", "ignore"]
		});
		if (result.status !== 0 || typeof result.stdout !== "string") return null;
		const lines = result.stdout
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean);
		if (lines.length < 3) return null;
		const toplevel = realpathSafe(path.resolve(dirPath, lines[0]));
		const gitDir = realpathSafe(path.resolve(dirPath, lines[1]));
		const commonDir = realpathSafe(path.resolve(dirPath, lines[2]));
		return { toplevel, gitDir, commonDir };
	} catch {
		return null;
	}
}

/** Derive the main repository root from a linked worktree's common git dir. */
function deriveCanonicalRoot(toplevel: string, commonDir: string): string {
	// A linked worktree's common dir is `<mainRoot>/.git`; dirname is the main
	// root. Anything unusual (bare repo) falls back to the worktree toplevel.
	return path.basename(commonDir) === ".git" ? path.dirname(commonDir) : toplevel;
}

/**
 * Derive the main repository root from a linked worktree `.git` pointer path
 * (`<mainRoot>/.git/worktrees/<name>`). Matches normalized path segments, so
 * forward-slash gitdir paths written by git on Windows match too.
 *
 * @param gitDir Resolved gitdir path from the worktree `.git` pointer file.
 * @returns Main repository root, or null when the path is not a worktrees entry.
 */
function worktreeMainRootFromGitDir(gitDir: string): string | null {
	const root = path.parse(gitDir).root;
	const segments = gitDir
		.slice(root.length)
		.split(/[\\/]+/)
		.filter((segment) => segment.length > 0);

	let worktreesIdx = -1;
	for (let i = segments.length - 2; i >= 1; i--) {
		if (segments[i] === ".git" && segments[i + 1] === "worktrees") {
			worktreesIdx = i + 1;
			break;
		}
	}
	// Require at least one main-root segment before `.git` and a worktree name
	// after `worktrees`.
	if (worktreesIdx < 2 || worktreesIdx >= segments.length - 1) return null;

	return path.join(root, ...segments.slice(0, worktreesIdx - 1));
}

/**
 * Filesystem-only fallback when git is unavailable or the probe failed. Uses
 * the `.git` entry we already located: a `.git` file under `.git/worktrees/`
 * marks a linked worktree (at its root or a nested path inside it); a nested
 * path maps to that ancestor root.
 */
function fallbackFromGitEntry(gitAncestor: string, requestedPath: string): CanonicalRepoIdentity {
	const isNested = !samePath(gitAncestor, requestedPath);
	const dotGit = path.join(gitAncestor, ".git");
	if (statSafe(dotGit)?.isFile()) {
		try {
			const content = fs.readFileSync(dotGit, "utf-8");
			const match = content.match(/^gitdir:\s*(.+)$/m);
			if (match) {
				const gitDir = path.resolve(gitAncestor, match[1].trim());
				const mainRoot = worktreeMainRootFromGitDir(gitDir);
				if (mainRoot) {
					return {
						requestedPath,
						repoPath: mainRoot,
						repoName: path.basename(mainRoot),
						isGitRepo: true,
						isWorktree: true,
						isNested
					};
				}
			}
		} catch {
			// Unreadable .git pointer — fall through to "own root".
		}
	}

	return {
		requestedPath,
		repoPath: gitAncestor,
		repoName: path.basename(gitAncestor),
		isGitRepo: true,
		isWorktree: false,
		isNested
	};
}

/**
 * Resolve the canonical repository identity for `dirPath`. Total — never throws.
 *
 * @param dirPath Directory to classify (absolute or relative; resolved here).
 * @returns Canonical identity; non-existent paths and non-git directories keep
 *   the resolved path as their own standalone root.
 */
export function resolveCanonicalRepoIdentity(dirPath: string): CanonicalRepoIdentity {
	const requestedPath = path.resolve(dirPath);

	// Nonexistent / non-directory paths cannot be git work-tree members here —
	// degrade to the standalone identity so callers keep their basename fallback
	// (also keeps session inference total for synthetic test CWDs).
	if (!statSafe(requestedPath)?.isDirectory()) return standaloneIdentity(requestedPath);

	const gitAncestor = findGitAncestor(requestedPath);
	if (!gitAncestor) return standaloneIdentity(requestedPath);

	const probe = probeGit(requestedPath);
	if (!probe) return fallbackFromGitEntry(gitAncestor, requestedPath);

	const isWorktree = !samePath(probe.gitDir, probe.commonDir);
	if (isWorktree) {
		const canonicalRoot = deriveCanonicalRoot(probe.toplevel, probe.commonDir);
		return {
			requestedPath,
			repoPath: canonicalRoot,
			repoName: path.basename(canonicalRoot),
			isGitRepo: true,
			isWorktree: true,
			isNested: !samePath(requestedPath, probe.toplevel)
		};
	}

	const atRoot = samePath(requestedPath, probe.toplevel);
	return {
		requestedPath,
		repoPath: probe.toplevel,
		repoName: path.basename(probe.toplevel),
		isGitRepo: true,
		isWorktree: false,
		isNested: !atRoot
	};
}

/**
 * Strict validation for an explicit indexing target: the path must be the
 * canonical root itself — a linked worktree (or anything inside one) is
 * rejected with `WORKTREE_PATH`, a nested subdirectory with
 * `REPO_PATH_NOT_ROOT`. Non-git directories validate as standalone roots.
 *
 * @param dirPath Directory requested for explicit indexing.
 * @returns `{ ok: true, identity }` or the error envelope payload.
 */
export function validateCanonicalRepoPath(dirPath: string): CanonicalRepoValidation {
	const identity = resolveCanonicalRepoIdentity(dirPath);

	if (identity.isWorktree) {
		return {
			ok: false,
			code: "WORKTREE_PATH",
			message: `Path ${identity.requestedPath} is a linked git worktree of repository "${identity.repoName}". Index the canonical repository root instead: ${identity.repoPath}.`,
			details: { repo: identity.repoName, supplied: identity.requestedPath, expected: identity.repoPath }
		};
	}

	if (identity.isNested) {
		return {
			ok: false,
			code: "REPO_PATH_NOT_ROOT",
			message: `Path ${identity.requestedPath} is inside git repository "${identity.repoName}" but is not its root. Index the repository root instead: ${identity.repoPath}.`,
			details: { repo: identity.repoName, supplied: identity.requestedPath, expected: identity.repoPath }
		};
	}

	return { ok: true, identity };
}
