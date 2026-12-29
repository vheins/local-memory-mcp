import fs from "node:fs";
import path from "node:path";
import { CodebaseIndexSchema, IndexRepoSchema, IndexStatusSchema } from "./schemas/index";
import { cleanupRepoScope } from "../services/repo-cleanup";
import { IndexInProgressError } from "../codebase-index/services/indexing-cache";
import { diagnoseRepoRegistry } from "../codebase-index/services/repo-registry";
import { SQLiteStore } from "../storage/sqlite";
import { VectorStore } from "../types";
import { createMcpResponse, McpResponse } from "../utils/mcp-response";
import { createMcpErrorResponse } from "../utils/mcp-error";
import { createCodebaseIndexService } from "../codebase-index/services/indexing-service";
import { getCodebaseParserPool } from "../codebase-index/parser/singleton";
import { registerRepo } from "../codebase-index/services/file-watcher";
import { logger } from "../utils/logger";
import { getRuntimeCapabilities } from "../runtime-capabilities";
import { validateCanonicalRepoPath } from "../utils/repo-identity";

// ── Handlers ────────────────────────────────────────────────────────────

export async function handleCodebaseIndexRepository(
	params: Record<string, unknown>,
	db: SQLiteStore,
	_vectors: VectorStore
): Promise<McpResponse> {
	const validated = IndexRepoSchema.parse(params);

	const repo = validated.repo.trim();
	const resolvedPath = path.resolve(validated.repoPath.trim());

	// Validate path exists and is a directory
	let stat: fs.Stats;
	try {
		stat = fs.statSync(resolvedPath);
	} catch {
		return createMcpErrorResponse({
			code: "PATH_NOT_FOUND",
			message: `Repository path not found: ${resolvedPath}`,
			retryable: false
		});
	}

	if (!stat.isDirectory()) {
		return createMcpErrorResponse({
			code: "NOT_A_DIRECTORY",
			message: `Repository path is not a directory: ${resolvedPath}`,
			retryable: false
		});
	}

	// Canonical repository identity (issue #168): a linked git worktree or a
	// nested subdirectory must never create a second repo scope. Reject them
	// with a clear error instead of indexing under a worktree/subdir name.
	// Non-git directories are explicitly supported as standalone roots.
	const validation = validateCanonicalRepoPath(resolvedPath);
	if (!validation.ok) {
		return createMcpErrorResponse({
			code: validation.code,
			message: validation.message,
			retryable: false,
			details: validation.details
		});
	}
	const identity = validation.identity;
	const canonicalPath = identity.repoPath;

	// A git repository's scope name is its canonical root basename — reject a
	// mismatched repo param so the same checkout cannot be filed under a second
	// scope name. Non-git standalone directories keep the caller-supplied name.
	if (identity.isGitRepo && repo !== identity.repoName) {
		return createMcpErrorResponse({
			code: "REPO_NAME_MISMATCH",
			message: `repo "${repo}" does not match the canonical repository name "${identity.repoName}" for ${resolvedPath}. Use repo "${identity.repoName}" with the canonical repository root.`,
			retryable: false,
			details: { repo, expected: identity.repoName, supplied: resolvedPath }
		});
	}

	const pool = getCodebaseParserPool();
	const service = createCodebaseIndexService(db, pool);

	try {
		const result = await service.indexRepository(repo, canonicalPath, {
			owner: validated.owner,
			force: validated.force,
			includeGlobs: validated.includeGlobs,
			excludeGlobs: validated.excludeGlobs
		});

		// Register with the polling file watcher (TASK-322 / US-08) so the
		// repo stays fresh after this build. Idempotent; in the dashboard
		// process (which imports this handler too) the entry is a harmless
		// no-op — the watcher loop only runs in the MCP server process.
		// The owner is captured so watcher-triggered re-indexes keep the
		// codebase→KG enqueue scoped (FIX-OWNER-CODEBASE).
		registerRepo(repo, canonicalPath, validated.owner);
		const capabilities = getRuntimeCapabilities();
		capabilities.markReady("indexing");
		void capabilities.ensure("watcher");

		const errorLines =
			result.errors.length > 0
				? `\nErrors:\n${result.errors.map((err) => `- ${err.filePath}: ${err.error}`).join("\n")}`
				: "";
		const contentSummary = `Indexed ${repo}: ${result.totalSymbols} symbols across ${result.totalFiles} files in ${result.durationMs}ms\nParsed: ${result.parsedFiles} | Skipped: ${result.skippedFiles} | Errors: ${result.failedFiles}${errorLines}`;

		return createMcpResponse(
			result,
			`Indexed ${result.totalSymbols} symbols across ${result.totalFiles} files in ${result.durationMs}ms.`,
			{ includeJson: true, contentSummary }
		);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		logger.error("[handleCodebaseIndexRepository] Index failed", { repo, error: message });
		return createMcpErrorResponse({
			code: "INDEX_FAILED",
			message: `Index failed for ${repo}`,
			retryable: true
		});
	}
}

export async function handleCodebaseIndexPrune(params: Record<string, unknown>, db: SQLiteStore): Promise<McpResponse> {
	const validated = CodebaseIndexSchema.parse(params);
	const repo = validated.repo.trim();
	const dryRun = validated.dryRun === true;

	// Hold the exclusive write lock to exclude cross-process writers while the
	// cleanup yields between batches. It is reentrant in-process (the maintenance
	// sweep already holds it), so an in-flight index run is refused by
	// cleanupRepoScope's shared indexingRepos guard instead.
	let result: Awaited<ReturnType<typeof cleanupRepoScope>>;
	try {
		result = await db.withExclusiveWrite(() => cleanupRepoScope(db, { repo, owner: validated.owner }, { dryRun }));
	} catch (err) {
		if (err instanceof IndexInProgressError) {
			return createMcpErrorResponse({
				code: "INDEX_IN_PROGRESS",
				message: `Repo prune refused: an index run is in progress for repo "${err.repo}". Dry-run is also refused while an index is in flight; retry after the index run completes.`,
				retryable: true,
				details: { repo: err.repo, dryRun }
			});
		}
		throw err;
	}

	const lines: string[] = [];
	lines.push(`## Repo Scope Prune: ${result.repo}${result.dryRun ? " (dry run — nothing deleted)" : ""}`);
	lines.push("");
	lines.push(`Rows ${result.dryRun ? "matched" : "deleted"}: ${result.totalRows}`);
	for (const [table, count] of Object.entries(result.counts)) {
		lines.push(`- ${table}: ${count}`);
	}
	lines.push("");
	lines.push(result.vacuumGuidance);

	const summary = `Repo scope ${result.repo}: ${result.totalRows} row(s) ${result.dryRun ? "would be removed (dry run)" : "removed"}.`;
	return createMcpResponse(result, summary, { includeJson: true, contentSummary: lines.join("\n") });
}

export function handleCodebaseIndexRegistry(db: SQLiteStore): McpResponse {
	const diagnostics = diagnoseRepoRegistry(db);
	const lines: string[] = [`## Repo Registry (${diagnostics.repos.length} registered)`, ""];

	for (const entry of diagnostics.repos) {
		const flags: string[] = [];
		if (!entry.pathExists) flags.push("MISSING_PATH");
		if (entry.duplicateOf.length > 0) flags.push(`DUPLICATE_OF:${entry.duplicateOf.join(",")}`);
		lines.push(`- ${entry.repo} → ${entry.repoPath}${flags.length > 0 ? ` [${flags.join("; ")}]` : ""}`);
	}
	if (diagnostics.missingPaths.length > 0) {
		lines.push("", `Missing paths: ${diagnostics.missingPaths.join(", ")}`);
	}
	if (diagnostics.duplicateScopes.length > 0) {
		lines.push(
			"",
			`Duplicate scopes: ${diagnostics.duplicateScopes.map((group) => `${group.repos.join(" = ")} (${group.key})`).join("; ")}`
		);
	}
	if (diagnostics.unregisteredScopes.length > 0) {
		lines.push("", `Unregistered scopes: ${diagnostics.unregisteredScopes.join(", ")}`);
	}

	const summary = `Repo registry: ${diagnostics.repos.length} registered, ${diagnostics.missingPaths.length} missing path(s), ${diagnostics.duplicateScopes.length} duplicate scope(s).`;
	return createMcpResponse(diagnostics, summary, { includeJson: true, contentSummary: lines.join("\n") });
}

export async function handleCodebaseIndexStatus(
	params: Record<string, unknown>,
	db: SQLiteStore,
	_vectors: VectorStore
): Promise<McpResponse> {
	const validated = IndexStatusSchema.parse(params);
	const repo = validated.repo.trim();
	const repoPath = validated.repoPath?.trim();

	const service = createCodebaseIndexService(db, getCodebaseParserPool());
	const status = await service.getIndexStatus(repo, repoPath);
	const runtime = getRuntimeCapabilities().snapshot();

	// Build key-value detail output
	const lines: string[] = [];
	lines.push(`## Index Status: ${repo}`);
	lines.push(``);
	lines.push(`Indexed: ${status.isIndexed ? "✅ Yes" : "❌ No"}`);
	lines.push(`Files: ${status.totalFiles}`);
	lines.push(`Symbols: ${status.totalSymbols}`);

	if (status.lastIndexedAt) {
		const date = new Date(status.lastIndexedAt);
		lines.push(`Last Indexed: ${date.toLocaleString()}`);
	}

	if (status.isIndexing) {
		const p = status.progress;
		if (p) {
			lines.push(`Indexing: 🔄 ${p.stage} (${p.current}/${p.total})`);
		} else {
			lines.push(`Indexing: 🔄 In progress...`);
		}
	}

	if (status.stale !== undefined && status.lastIndexedAt) {
		if (status.stale) {
			lines.push(`Staleness: ⚠️ STALE — ${Math.round((status.staleRatio ?? 0) * 100)}% of files changed`);
		} else {
			lines.push(`Staleness: ✅ Up to date`);
		}
	}

	const summary = lines.join("\n");

	return createMcpResponse({ ...status, runtime }, summary, {
		includeJson: true
	});
}
