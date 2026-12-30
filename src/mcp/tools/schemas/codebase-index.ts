import { z } from "zod";
import { normalizeRepo } from "../../utils/normalize";

/**
 * Unified codebase-index schema (replaces index_repository / index_status).
 *
 * Auto-infer rules (ADR-005):
 *   `action:"prune"`    → PRUNE (remove every row carrying `repo` across all owners; `dryRun:true` previews counts)
 *   `action:"registry"` → REGISTRY (persisted repo registry + diagnostics)
 *   `repoPath` + `repo` → INDEX (tree-sitter scan)
 *   `repo` alone        → STATUS (freshness + count)
 *
 * Single source of truth for the `codebase-index` tool contract — the tool
 * definition derives its `inputSchema` from this schema (see
 * `definitions/codebase-index.ts`), and the handler in `codebase-index-sdk.ts`
 * imports it for runtime validation.
 */
export const CodebaseIndexSchema = z.object({
	owner: z.string().min(1).optional(),
	repo: z
		.string()
		.min(1)
		.transform(normalizeRepo)
		.describe(
			"Canonical repository name: the basename of the primary worktree root for a git repository. " +
				"A linked git worktree or nested subdirectory resolves to the primary repository name, never a new scope; " +
				"a non-git directory is a standalone root and keeps the caller-supplied name. " +
				"With repoPath → index mode; without repoPath → status mode (lookup key)."
		),
	repoPath: z
		.string()
		.optional()
		.describe(
			"Absolute path of the canonical repository root (the primary worktree root for git). " +
				"Present → index mode (tree-sitter scan); omit → status mode. " +
				"Rejected non-retryable: WORKTREE_PATH for a linked git worktree, REPO_PATH_NOT_ROOT for a nested " +
				"subdirectory of a git repository, REPO_NAME_MISMATCH when repo differs from the git root basename. " +
				"Recovery: call again with repoPath = canonical primary worktree root and repo = its basename " +
				"(details.expected carries the canonical value). Non-git directories are supported as standalone roots " +
				"(repoPath = the directory itself, repo = caller-supplied name)."
		),
	action: z
		.enum(["prune", "registry"])
		.optional()
		.describe(
			"Explicit action. `prune` deletes every row carrying `repo` across all owners: requires repo; `owner` is " +
				"recorded/echoed only (not a filter), because codebase/registry/KG tables are repo-keyed by design; " +
				"deletes codebase_references, codebase_symbols (+ FTS via trigger), codebase_files, codebase_symbol queue_jobs, " +
				"exploration_evidence + exploration_observations (for every owner), KG observations/relations/entities/kg_degrees and the " +
				"repo_registry row; memories/tasks/standards/handoffs/claims are preserved; idempotent (repeat run reports 0). " +
				"`registry` returns the persisted repo registry with missing-path and duplicate-canonical-scope diagnostics. " +
				"Omit for auto-infer: repoPath + repo → index, repo alone → status."
		),
	dryRun: z
		.boolean()
		.optional()
		.describe(
			"For action:'prune' only. true → preview per-table row counts before execution without deleting anything; " +
				"false or omitted → perform the delete. Idempotent: a repeat run reports 0 rows. " +
				"Result carries per-table counts plus VACUUM guidance for reclaiming freed pages."
		),
	warmup: z.boolean().optional(),
	force: z.boolean().optional(),
	includeGlobs: z.array(z.string()).optional(),
	excludeGlobs: z.array(z.string()).optional()
});

/**
 * Index-repo params. `owner` is OPTIONAL for the same reason as
 * `IndexStatusSchema`: the dashboard repo-keyed view (ADR-008) and
 * `injectOwner` legitimately omit it when no owner can be inferred (the
 * codebase index is keyed on `repo` only). An explicit owner is still
 * validated as a non-empty string when provided.
 */
export const IndexRepoSchema = z.object({
	owner: z.string().min(1).optional(),
	repo: z
		.string()
		.min(1)
		.transform(normalizeRepo)
		.describe(
			"Canonical repository name: the basename of the primary worktree root for a git repository. " +
				"A linked worktree or nested subdirectory resolves to the primary repository name, never a new scope; " +
				"a non-git directory is a standalone root and keeps the caller-supplied name. " +
				"Mismatch with a git root basename → REPO_NAME_MISMATCH (use the canonical name)."
		),
	repoPath: z
		.string()
		.min(1, "repoPath is required")
		.describe(
			"Absolute path of the canonical repository root (the primary worktree root for git). " +
				"Rejected non-retryable: WORKTREE_PATH for a linked git worktree, REPO_PATH_NOT_ROOT for a nested " +
				"subdirectory of a git repository, REPO_NAME_MISMATCH when repo differs from the git root basename. " +
				"Recovery: call again with repoPath = canonical primary worktree root and repo = its basename " +
				"(details.expected carries the canonical value). Non-git directories are supported as standalone roots " +
				"(repoPath = the directory itself, repo = caller-supplied name)."
		),
	force: z.boolean().optional(),
	includeGlobs: z.array(z.string()).optional(),
	excludeGlobs: z.array(z.string()).optional()
});

/**
 * Index-status params. `owner` is OPTIONAL: the dashboard repo-keyed view
 * (ADR-008) and `injectOwner` legitimately omit it when no owner can be
 * inferred (codebase index is keyed on `repo` only). An explicit owner is
 * still validated as a non-empty string when provided.
 */
export const IndexStatusSchema = z.object({
	owner: z.string().min(1).optional(),
	repo: z
		.string()
		.min(1)
		.transform(normalizeRepo)
		.describe(
			"Canonical repository name: the basename of the primary worktree root for a git repository " +
				"(a linked worktree or nested subdirectory resolves to the primary repository name, never a new scope; " +
				"a non-git standalone root keeps its caller-supplied name). Status looks up index health, file/symbol " +
				"counts and staleness by this name."
		),
	repoPath: z
		.string()
		.optional()
		.describe(
			"Optional canonical repository root (primary worktree root for git) used to compute staleness against the " +
				"indexed files; the path is resolved to its canonical root before comparison. Omit to skip staleness. " +
				"Non-git directories are standalone roots (repoPath = the directory itself)."
		)
});
