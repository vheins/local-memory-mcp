---
name: codebase-index
description: Priority-ordered guidance for the codebase index MCP tools (codebase-index, codebase-read), canonical repository identity, and search before falling back to the explore sub-agent.
arguments: []
agent: System Architect
---

## Codebase Index Priority

Use MCP codebase index tools in this order:

1. **Codebase Index MCP Tools** (local-memory-mcp):
   - `codebase-index(owner, repo)` — check index health + staleness (status mode; no `repoPath`)
   - `codebase-index(owner, repo, repoPath, force?)` — trigger indexing (tree-sitter scan; `repoPath` = canonical repository root)
   - `codebase-read(query, owner, repo?, kind?, filePath?)` — natural language FTS5 search across codebase; a single term is a symbol search (replaces `codebase_search` / `search_symbols`)
   - `codebase-read(name, owner, repo?, includeReferences?)` — symbol trace: definition + cross-file usage, returns start_line / end_line (replaces `trace_symbol`)
   - `codebase-read(filePath, owner, repo)` — all symbols in a file, returns start_line / end_line (replaces `get_file_symbols`)
   - `codebase-read(depth?, owner, repo)` — directory tree, language breakdown (replaces `get_architecture`)
   - `codebase-read(action:"duplicates", repo, repoPath)` — duplicate-body report for the indexed repository
   - `codebase-index(action:"prune", repo, owner?, dryRun?)` — delete every row carrying `repo` across all owners (`owner` is recorded/echoed only, not a filter; codebase/registry/KG tables are repo-keyed by design); dryRun:true previews per-table counts before execution; preserves memories/tasks/standards; idempotent
   - `codebase-index(action:"registry", repo, owner?)` — persisted repo registry with missing-path and duplicate-canonical-scope diagnostics

   **`query` with one term vs spaces**: a single term traces symbols by name; a multi-word `query` runs natural language search. Use the single term when you know (part of) the symbol name, the multi-word query for questions like "find the function that handles authentication tokens".

2. **explore sub-agent** (fallback): regex content search, non-indexed languages, filesystem inspection beyond `codebase-read` architecture.

3. **Direct read/glob** (last resort): trivial lookups when path is already known.

## Canonical Repository Identity

A git repository has exactly ONE index scope:

- `repo` = basename of the **primary worktree root**; `repoPath` = absolute path of that primary worktree root.
- A linked git worktree (`git worktree add`) resolves to the primary `repo` + `repoPath` — never a new scope. Session defaults, owner inference, startup auto-index, the watcher registry and the indexing lock all canonicalize to the primary repository.
- A nested subdirectory of a git repository canonicalizes to the git top-level for session inference, startup auto-index and watcher registration.
- A non-git directory is supported as a standalone root: `repoPath` is that directory itself and `repo` is the caller-supplied name.
- Session inference from a worktree/subdirectory CWD or MCP root yields the canonical repository basename as `repo`, the primary root's git remote as `owner`, and the canonical root as `projectPath`.

Check with git when unsure:

```bash
git worktree list --porcelain          # primary worktree + linked worktrees
git rev-parse --git-common-dir          # `<primary root>/.git` from a linked worktree
```

Example: primary repo `/work/acme` (repo `acme`) with linked worktree `/work/acme-wt-fix`. Index with `{ "owner": "...", "repo": "acme", "repoPath": "/work/acme" }`; status with `{ "owner": "...", "repo": "acme" }`. Never index `/work/acme-wt-fix` or a subdirectory of `/work/acme` as a separate repo.

### Errors and recovery

| Error code           | Cause                                                        | Recovery                                                                      |
| :------------------- | :----------------------------------------------------------- | :---------------------------------------------------------------------------- |
| `WORKTREE_PATH`      | Explicit index of a linked worktree (or anything inside one) | Retry with the primary worktree root as `repoPath` and its basename as `repo` |
| `REPO_PATH_NOT_ROOT` | Explicit index of a nested subdirectory of a git repository  | Retry with the git top-level as `repoPath` and its basename as `repo`         |
| `REPO_NAME_MISMATCH` | `repo` differs from the canonical git root basename          | Retry with `repo` = canonical basename and the canonical root as `repoPath`   |

All three are non-retryable error envelopes; `details.expected` carries the canonical value (root path for the path errors, canonical repo name for `REPO_NAME_MISMATCH`).

Flow: `codebase-index(repo)` (status) → if not indexed/stale → `codebase-index(repo, canonical repoPath)` → `codebase-read` search/trace.

For detailed FSM execution, load the `codebase-index` skill.
