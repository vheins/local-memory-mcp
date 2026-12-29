import { BaseEntity } from "../storage/base";
import { Q_TABLE_REPO_REGISTRY } from "../utils/constants";

/** Persisted registry row for one indexed repository scope. */
export interface RepoRegistryRow {
	repo: string;
	owner: string;
	repo_path: string;
	last_indexed_at: string | null;
	canonical_git_root: string | null;
	git_remote: string | null;
	created_at: string;
	updated_at: string;
}

/** Fields written on each successful index run (nullish extras preserve prior values). */
export interface RepoRegistryUpsertInput {
	repo: string;
	repoPath: string;
	owner?: string;
	lastIndexedAt?: string | null;
	canonicalGitRoot?: string | null;
	gitRemote?: string | null;
}

/**
 * CRUD for `derived.repo_registry` — one durable row per indexed repo scope.
 *
 * Recorded on every completed index run so missing paths and duplicate
 * canonical scopes survive a process restart; the primary key is `repo`
 * (the codebase index scope identity), so an upsert updates in place.
 */
export class RepoRegistryEntity extends BaseEntity {
	/**
	 * Insert or update the registry row for `repo`.
	 * Empty owner / null metadata never clobber a previously recorded value.
	 */
	upsert(input: RepoRegistryUpsertInput): void {
		const now = new Date().toISOString();
		this.run(
			`INSERT INTO ${Q_TABLE_REPO_REGISTRY}
				(repo, owner, repo_path, last_indexed_at, canonical_git_root, git_remote, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(repo) DO UPDATE SET
				owner = CASE WHEN excluded.owner = '' THEN owner ELSE excluded.owner END,
				repo_path = excluded.repo_path,
				last_indexed_at = COALESCE(excluded.last_indexed_at, last_indexed_at),
				canonical_git_root = COALESCE(excluded.canonical_git_root, canonical_git_root),
				git_remote = COALESCE(excluded.git_remote, git_remote),
				updated_at = excluded.updated_at`,
			[
				input.repo,
				input.owner ?? "",
				input.repoPath,
				input.lastIndexedAt ?? now,
				input.canonicalGitRoot ?? null,
				input.gitRemote ?? null,
				now,
				now
			]
		);
	}

	/** Registry row for `repo`, or null when never recorded. */
	getByRepo(repo: string): RepoRegistryRow | null {
		return this.get<RepoRegistryRow>(`SELECT * FROM ${Q_TABLE_REPO_REGISTRY} WHERE repo = ?`, [repo]) ?? null;
	}

	/** All registry rows, ordered by repo name for stable diagnostics output. */
	list(): RepoRegistryRow[] {
		return this.all<RepoRegistryRow>(`SELECT * FROM ${Q_TABLE_REPO_REGISTRY} ORDER BY repo ASC`);
	}

	/** Delete the registry row for `repo`; true when a row was removed. */
	deleteByRepo(repo: string): boolean {
		const result = this.run(`DELETE FROM ${Q_TABLE_REPO_REGISTRY} WHERE repo = ?`, [repo]);
		return result.changes > 0;
	}
}
