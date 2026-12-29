/**
 * Persisted repository registry (TASK-019C).
 *
 * The codebase index is keyed on `repo`, so an indexed scope survives
 * restarts only in the data tables. This service records one durable row per
 * indexed repo (`derived.repo_registry`) with its canonical path, last index
 * time, canonical git root and origin remote, then derives health diagnostics
 * from those rows: missing paths (the directory is gone) and duplicate
 * canonical scopes (two repo names pointing at one checkout).
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { SQLiteStore } from "../../storage/sqlite";
import type { CanonicalRepoIdentity } from "../../utils/repo-identity";
import { resolveCanonicalRepoIdentity } from "../../utils/repo-identity";
import type { RepoRegistryRow } from "../../entities/repo-registry";
import { Q_TABLE_CODEBASE_FILES, Q_TABLE_REPO_REGISTRY } from "../../utils/constants";
import { logger } from "../../utils/logger";

/** Timeout (ms) for the `git remote get-url` probe; exceeded → null. */
const GIT_REMOTE_TIMEOUT_MS = 2_000;

/** Registry entry exposed to diagnostics/tool callers (camelCase). */
export interface RepoRegistryEntry {
	repo: string;
	owner: string;
	repoPath: string;
	lastIndexedAt: string | null;
	canonicalGitRoot: string | null;
	gitRemote: string | null;
	createdAt: string;
	updatedAt: string;
}

/** One registered repo with its computed health flags. */
export interface RepoRegistryDiagnostic extends RepoRegistryEntry {
	/** True when `repoPath` currently exists on disk. */
	pathExists: boolean;
	/** Other repo names sharing the same canonical git root (or path for non-git roots). */
	duplicateOf: string[];
}

/** A group of repo scopes that resolve to the same canonical root/path. */
export interface DuplicateRepoScope {
	/** Canonical git root when known, otherwise the resolved repo path. */
	key: string;
	/** Every repo name in the duplicate group, sorted. */
	repos: string[];
}

/** Health report over the persisted repo registry. */
export interface RepoRegistryDiagnostics {
	repos: RepoRegistryDiagnostic[];
	/** Repo names whose recorded path no longer exists. */
	missingPaths: string[];
	/** Repo scopes that share one canonical git root/path. */
	duplicateScopes: DuplicateRepoScope[];
	/** Scopes present in `derived.codebase_files` but absent from the registry (legacy rows). */
	unregisteredScopes: string[];
}

/**
 * Probe the `origin` git remote URL for a repository root.
 * Total: never throws; a missing repo/binary or non-git dir yields null.
 */
export function probeGitRemote(repoPath: string): string | null {
	try {
		const result = spawnSync("git", ["remote", "get-url", "origin"], {
			cwd: repoPath,
			encoding: "utf8",
			timeout: GIT_REMOTE_TIMEOUT_MS,
			stdio: ["ignore", "pipe", "ignore"]
		});
		if (result.status !== 0 || typeof result.stdout !== "string") return null;
		const remote = result.stdout.trim();
		return remote === "" ? null : remote;
	} catch {
		return null;
	}
}

/** Input for {@link recordIndexedRepo}. */
export interface RecordIndexedRepoInput {
	repo: string;
	repoPath: string;
	owner?: string;
	lastIndexedAt?: string;
	/** Precomputed canonical identity (indexing pipeline already resolves it). */
	identity?: CanonicalRepoIdentity;
}

/**
 * Persist the registry row for a completed index run.
 * Never throws — a registry write failure must not fail indexing itself.
 */
export function recordIndexedRepo(db: SQLiteStore, input: RecordIndexedRepoInput): void {
	try {
		const identity = input.identity ?? resolveCanonicalRepoIdentity(input.repoPath);
		const canonicalGitRoot = identity.isGitRepo ? identity.repoPath : null;
		const gitRemote = canonicalGitRoot ? probeGitRemote(canonicalGitRoot) : null;
		db.repoRegistry.upsert({
			repo: input.repo,
			repoPath: identity.repoPath,
			owner: input.owner ?? "",
			lastIndexedAt: input.lastIndexedAt ?? new Date().toISOString(),
			canonicalGitRoot,
			gitRemote
		});
	} catch (err) {
		logger.warn("[RepoRegistry] Failed to record indexed repo", { repo: input.repo, error: String(err) });
	}
}

/** Convert a snake_case registry row to the public camelCase entry. */
function toEntry(row: RepoRegistryRow): RepoRegistryEntry {
	return {
		repo: row.repo,
		owner: row.owner,
		repoPath: row.repo_path,
		lastIndexedAt: row.last_indexed_at,
		canonicalGitRoot: row.canonical_git_root,
		gitRemote: row.git_remote,
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

/**
 * Build the registry health report: entries with `pathExists`/`duplicateOf`,
 * missing paths, duplicate canonical scopes, and unregistered index scopes.
 */
export function diagnoseRepoRegistry(db: SQLiteStore): RepoRegistryDiagnostics {
	const entries = db.repoRegistry.list().map(toEntry);

	const groups = new Map<string, string[]>();
	for (const entry of entries) {
		const key = entry.canonicalGitRoot ? `git:${entry.canonicalGitRoot}` : `path:${path.resolve(entry.repoPath)}`;
		const members = groups.get(key);
		if (members) members.push(entry.repo);
		else groups.set(key, [entry.repo]);
	}

	const duplicateByRepo = new Map<string, string[]>();
	const duplicateScopes: DuplicateRepoScope[] = [];
	for (const [groupKey, repos] of groups) {
		if (repos.length < 2) continue;
		const sorted = [...repos].sort();
		duplicateScopes.push({
			key: groupKey.startsWith("git:") ? groupKey.slice(4) : groupKey.slice(5),
			repos: sorted
		});
		for (const repo of sorted) {
			duplicateByRepo.set(
				repo,
				sorted.filter((other) => other !== repo)
			);
		}
	}
	duplicateScopes.sort((a, b) => a.key.localeCompare(b.key));

	const repos: RepoRegistryDiagnostic[] = entries.map((entry) => ({
		...entry,
		pathExists: fs.existsSync(entry.repoPath),
		duplicateOf: duplicateByRepo.get(entry.repo) ?? []
	}));
	const missingPaths = repos.filter((entry) => !entry.pathExists).map((entry) => entry.repo);

	let unregisteredScopes: string[] = [];
	try {
		const rows = db.db
			.prepare(
				`SELECT DISTINCT repo FROM ${Q_TABLE_CODEBASE_FILES}
				 WHERE repo NOT IN (SELECT repo FROM ${Q_TABLE_REPO_REGISTRY})
				 ORDER BY repo ASC`
			)
			.all() as Array<{ repo: string }>;
		unregisteredScopes = rows.map((row) => row.repo);
	} catch (err) {
		logger.warn("[RepoRegistry] Failed to scan unregistered scopes", { error: String(err) });
	}

	return { repos, missingPaths, duplicateScopes, unregisteredScopes };
}
