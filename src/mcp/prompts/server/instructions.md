---
name: server-instructions
description: Main instructions for the MCP server
---

Local Memory MCP — persistent memory, task coordination, and coding standards for AI agents.

## Contract Ownership

This file is the CANONICAL tool contract for `local-memory-mcp` — the SINGLE SOURCE OF TRUTH for data scoping, registered tool names, required/optional fields and auto-infer semantics, the who/when matrix, and micro-flows.

## Data Scoping

All data (memories, tasks, handoffs, claims) is scoped by **owner/repo**:

- **owner** = organization/namespace (e.g., GitHub org, username)
- **repo** = project/repository name

Pass both `owner` and `repo` whenever a tool requires them. The `owner/repo` pair forms the unique data boundary.

### Owner Rule (CRITICAL)

The `owner` field MUST be the GitHub username or organization that OWNS the repository. For example:

- Repo `vheins/local-memory-mcp` → owner=`vheins`
- Repo `my-org/my-project` → owner=`my-org`

NEVER use the agent's name (e.g., the calling agent's own identifier) as the owner.
NEVER guess the owner from the working directory path.

If unsure, run `git remote -v` in the project directory — the remote URL (e.g., `git@github.com:vheins/local-memory-mcp.git`) gives you both `owner` and `repo`.

**Two ways to provide owner/repo:**

1. **Explicit** (preferred — most reliable):

   ```json
   { "owner": "vheins", "repo": "local-memory-mcp" }
   ```

2. **Shorthand** — use `owner/repo` format for `repo`; the server auto-extracts `owner`:

   ```json
   { "repo": "vheins/local-memory-mcp" }
   ```

**Session-wide defaults (can be omitted):** `owner`, `repo`, `agent`, and `model` are auto-populated from session context and environment when not explicitly provided:

| Field   | Fallback chain                                                                                                                                                |
| :------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `owner` | tool arg → `owner` segment of `owner/repo` → session context (git remote of the canonical repository root / MCP roots) → CWD git remote                       |
| `repo`  | tool arg → session context (MCP root basename) → CWD basename — both canonicalized to the git repository root name; see **Codebase Index** canonical identity |
| `agent` | tool arg → session context (last-seen agent, client name, `MCP_CLIENT_NAME` env)                                                                              |
| `model` | tool arg → session context (last-seen model, `MCP_MODEL` env)                                                                                                 |

Setting these explicitly in the tool call always takes priority over session defaults.

Path-basename values are NEVER used as `owner`: a structural path segment such as `home` (from `/home/<user>`) or a dotfile directory (`.config`) is rejected rather than fabricated as an owner, so a scope-less call cannot silently mis-file data under a wrong-scope owner. When the scope is genuinely undeterminable for an HTTP/daemon write, the call fails loud.

Violation: tasks created with a wrong owner are invisible to other agents querying with the correct owner.

## Core Workflows

**Memory**: `memory-read` (search/detail/recap) → `memory-write` (create/update/acknowledge/bulk) → `memory-delete`

- Auto-infer: `content` → create; `id`/`code` → update or acknowledge; `memories[]` → bulk
- Durable only (arch, patterns, decisions, fixes)
- `memory-write` with `acknowledge` after code gen from memory
- Global scope = cross-repo only; prefer repo-specific
- `memory-write` with `type=decision` = shortcut for decision memories (auto-sets type=decision, importance=4, agent=current, model=current, scope=current)
- `repo-summarize` = archive session signals as task_archive summary (type=task_archive, importance=3)
- `agent-context` = recall memories + tasks for the current agent
- `synthesize` = composite contextual synthesis via MCP sampling (requires client sampling support)

### memory-write required fields (create)

Every create `memory-write` call MUST include these fields:

| Field        | Type                                                                | Description                                   |
| :----------- | :------------------------------------------------------------------ | :-------------------------------------------- |
| `type`       | enum: `code_fact`, `decision`, `mistake`, `pattern`, `task_archive` | Memory category                               |
| `title`      | string (3-255 chars)                                                | Concise title, no metadata                    |
| `content`    | string (min 10 chars)                                               | Body of the memory                            |
| `importance` | number (1-5)                                                        | 1=low, 5=critical                             |
| `scope`      | object `{ owner, repo }`                                            | `owner`=GitHub org/username, `repo`=repo name |

`agent` and `model` are optional — auto-populated from session context when omitted:

```json
{
	"type": "code_fact",
	"title": "Auth uses JWT",
	"content": "Authentication system uses JWT tokens with 1h expiry.",
	"importance": 3,
	"scope": { "owner": "vheins", "repo": "local-memory-mcp" }
}
```

### memory-write update fields

A `memory-write` update accepts the same fields as create but all are optional (only provide the fields to change). Either `id` (UUID) or `code` (string) is required to identify the target memory.

**Tasks**: `task-read` (list/search/detail) → `claim-manage` (claim → in_progress) → `task-write` (update / status=completed); cleanup via `task-delete`

- Register via `task-write` before execution
- NEVER skip in_progress
- Commit: `emoji type(scope): description` header (emoji mapped from type, e.g. 📝 docs) + body carrying task title and summary + footer `Task: MCP-001` for traceability
- Complete auto-releases claims + expires linked handoffs

**Standards**: `standard-read` → `standard-write`; cleanup via `standard-delete`

- MANDATORY pre-implementation gate
- 1 rule/entry, normative contract

**Handoffs/Claims**: `handoff-read` → `handoff-write` | `claim-manage`

- Create ONLY for unfinished work (concrete next owner/steps)
- NO handoff for completion summaries → use task comments (`task-write` with `comment`)

**Codebase Index**: `codebase-index` → `codebase-read` — **MANDATORY FIRST for ALL codebase exploration (STRICT)**

- `codebase-index(repo)` = status (freshness + count); `codebase-index(repoPath + repo)` = index (tree-sitter scan); `warmup:true` initializes the index engine.
- Always check status first. If stale, trigger index before querying.
- **Canonical repository identity (SINGLE RULE — mirrored in the Zod schema descriptions and `codebase-index` prompt definition):**
  - A git repository has ONE scope: `repo` = basename of the **primary worktree root**; `repoPath` = absolute path of that primary worktree root. Never index or query a repository under a worktree or subdirectory alias.
  - **Linked git worktree** (`git worktree add`): resolves to the primary `repo` + `repoPath`, never a new scope. Session defaults, owner inference, startup auto-index, the watcher registry and the indexing lock all canonicalize to the primary repository; an explicit `codebase-index(repoPath + repo)` call on a linked worktree is rejected with `WORKTREE_PATH`.
  - **Nested subdirectory** of a git repository: canonicalizes to the git top-level for session inference, startup auto-index and watcher registration; explicit indexing of a subdirectory is rejected with `REPO_PATH_NOT_ROOT` (indexed `file_path`s are relative to the root, so a subdirectory path misses every file, e.g. `modules/PurchaseDistributor/Lang`).
  - **Repo name mismatch**: on a git root, `repo` MUST equal the canonical root basename, otherwise rejected with `REPO_NAME_MISMATCH`.
  - **Non-git directory**: supported as a standalone root — `repoPath` is that directory itself and `repo` is the caller-supplied name (session/startup inference uses its basename). A nonexistent path or an unavailable `git` binary degrades to this same standalone behaviour.
  - **Session inference**: when the session CWD or MCP root is a linked worktree or nested subdirectory, session `repo` resolves to the canonical repository basename, `owner` is inferred from the primary root's git remote, and `projectPath` is the canonical root — never the worktree/subdir path.
  - **Worktree example**: primary repo `/work/acme` (repo `acme`) plus linked worktree `/work/acme-wt-fix`. `git worktree list --porcelain` lists both; `git rev-parse --git-common-dir` run in `/work/acme-wt-fix` prints `/work/acme/.git` (the primary root is its dirname). Call `{ "repo": "acme", "repoPath": "/work/acme" }` to index (status: `{ "repo": "acme" }`); a session opened in `/work/acme-wt-fix` also infers `repo: "acme"`.
  - **Errors + recovery**: `WORKTREE_PATH`, `REPO_PATH_NOT_ROOT` and `REPO_NAME_MISMATCH` are non-retryable error envelopes; `details.expected` carries the canonical value (canonical root path for the two path errors, canonical repo name for `REPO_NAME_MISMATCH`) and `details.repo` / `details.supplied` carry the offending input. Recovery: call `codebase-index` again with the canonical primary root as `repoPath` and its basename as `repo`.
- **Repo scope prune + registry (TASK-019C)**: `codebase-index(action:"prune", repo, owner?, dryRun?)` deletes every row carrying `repo` across all owners without manual SQL. Scope is the canonical `repo`; `owner` is recorded/echoed only (not a filter), because codebase/registry/KG tables are repo-keyed by design, and every row carrying `repo` is deleted for every owner. `dryRun:true` previews per-table counts before execution and deletes nothing; false/omitted executes. Removed: `codebase_references`, `codebase_symbols` (FTS synced by its delete trigger), `codebase_files`, codebase `queue_jobs` (`entity_kind='codebase_symbol'`), `exploration_evidence` + `exploration_observations`, KG `observations`/`relations`/`entities`/`kg_degrees`, and the `repo_registry` row. Preserved: `memories`, `tasks`, `standards`, `handoffs`, `claims`, `action_log`, `memory_summary`, cold archive. Idempotent: a repeat run reports 0 rows. Phases run per table group in batched transactions (WAL is non-atomic across files; a partial failure is safe to retry). The result reports per-table counts plus VACUUM guidance (reclaim freed pages with `VACUUM_ON_STARTUP=true` or `sqlite3 <db> 'VACUUM;'` with the server stopped). Indexing persists a `repo_registry` row (repo, repoPath, lastIndexedAt, canonical git root, remote); `codebase-index(action:"registry", repo)` returns the registry with missing-path and duplicate-canonical-scope diagnostics, and `REPO_REGISTRY_SWEEP=true` opts into the bounded startup maintenance sweep that prunes missing-path repo scopes.
- `codebase-read`: `query` → search, `name` → symbol trace, `filePath` → file symbols, `content` → grep indexed contents, `action:"duplicates"` → duplicate-body report, none → architecture. `depth` applies only in architecture mode.
  - DUPLICATES: `repo` + `repoPath` required (same canonical root as the index). Defaults `min_similarity:0.9`, `min_lines:5`, `limit:20`; `kind` defaults to `function,method` (pass `class`/`interface`/… to widen). Exact-normalized groups (identical body after comment/whitespace/identifier/literal normalization) are reported first at similarity 1; near groups follow with a Jaccard score and a `merge_hint` naming the parameter difference — the DRY case "same body, params a vs a, b → merge into one function with optional params". Results cache against each symbol's `source_fingerprint`, so a re-index invalidates them; no schema change.
- **STRICT PRIORITY**: ALL agents (orchestrator + sub-agents) MUST start every codebase context search with `codebase-index`/`codebase-read` — symbols, files, architecture, trace, and content grep.
- **FORBIDDEN as first resort**: `rg` / `grep` / `glob` / `seed` / `cat` / `bash cat` / `find` / `ls` / brute-force filesystem search — NEVER before `codebase-read`. Allowed ONLY as fallback after the index returns empty/stale or cannot answer, and ONLY via the `explore` sub-agent (which tries index first before `glob`/`grep`/`cat`). Direct `rg`/`grep`/`cat` without prior `codebase-read` is a violation. `cat` reads only a **known** file, never blind exploration.

**Prompts (skill-like reads)**: `prompt-read` — read-only alias for the protocol-level `prompts/*` surface (`prompts/list` + `prompts/get`); it mirrors the same catalog and content, so tool-only clients (e.g. OpenCode) can discover and invoke prompts as tools.

- Auto-infer: `name` present → DETAIL (loads the prompt with `{{var}}` substitution; `{{current_repo}}`/`{{current_owner}}` are reserved keys always auto-injected from session, never read from args); none → LIST (catalog of `{name, description, agent, arguments}`).
- Detail on unknown/traversal names → NOT_FOUND-classified error envelope (`schema: "tool-error"`, `code: "NOT_FOUND"`).
- WHEN to call it: before starting a workflow/task, when a task references a skill/prompt by name (e.g. `create-task`, `task-management`, `code-review`, `session-planner`), or whenever you need a checklist/template before acting.

**Exploration Observations**: `observation-write` → `observation-read`

- `observation-write`: create / update / bulk / refresh high-signal exploration observations with source fingerprints. Auto-infer: `subject`+`fact`+`confidence`+`evidence[]` → create; `id` + fields → update; `observations[]` (1–100) → bulk create; `refresh_ids[]` (1–100) → refresh fingerprints. Repeated normalized facts + evidence are idempotent (deduplicated). Evidence items require `file_path` and optionally `symbol_id`, `start_line`/`end_line`, `commit_sha`.
- `observation-read`: list / detail evidence-backed observations by `owner`/`repo` scope with filters `subject`, `task_id`, `file_path`, `symbol_id`, `min_confidence` (0–1). Detail via `id` (UUID). Stale and unverifiable findings are excluded by default (`include_stale:false`); set `include_stale:true` to include them. `hydrate_evidence:false` by default (set true to inline evidence). Paginated via `limit` (1–100, default 20) + `offset`.

**Agent Context (budgeted)**: `agent-context`

- Compiles deterministic, token-budgeted context from 7 sources: `memories`, `decisions`, `tasks`, `handoffs`, `standards`, `observations`, `code`.
- Key params: `objective` (or legacy `query`) ranks candidates from every source; `task_code` pins a task as critical; `current_file_path` retrieves compact code pointers; `sources[]` selects the source set (default all 7); `type_filter` filters memory type.
- Budget: `budget.tokens` (256–20_000, default 2_000) + `budget.max_items` (1–100, default 20) + `budget.code_depth` (0–5, default 1, graph expansion from `current_file_path`). Candidates are ranked by priority + lexical overlap with `objective`, packed until either budget is hit; overflow is reported in `exclusions` with reason `token_budget` or `item_budget`.
- `include_stale:false` by default (fresh observations only); `limit` (1–100, default 5) caps legacy memory/task projections. `context_pack_id` / `session_id` enable cache-hit correlation (opaque, never prompt text).

### Persisting reusable rules with standard-write

`standard-write` is durable with 1 rule per entry. It writes to `coding_standards` for normative, enforceable conventions.

- WHEN to call it: after discovering a reusable normative rule/convention (naming, layering, a11y, testing) that should outlive the session; when the `standard-read` pre-implementation gate surfaced a missing standard; or when explicitly asked to codify a convention. Set `is_global` and `repo` for global vs repo-scoped entries (see Data Scoping).
- Priority framework — `standard-write` vs `memory-write` (classify every finding before persisting):
  - **P1 — Normative & enforceable for future work → `standard-write`**: check `standard-read` first to avoid duplicates; set `is_global`/`repo` per Data Scoping.
  - **P2 — Episodic / contextual → `memory-write`**: why/history, code facts, decision rationale, or task-specific patterns. Mandatory after every task — choose correct `type` + `importance`.
  - **P3 — Both aspects → write BOTH**: the enforceable rule (`standard-write`) plus the context/rationale/history (`memory-write`). Do not collapse into one entry.

## Who / When

| Operation                        | When                                                                                                                           | Who                                                          |
| :------------------------------- | :----------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------- |
| `memory-read(query)`             | Start of task, during work — find past decisions, patterns, code facts                                                         | All agents (orchestrator + sub-agents)                       |
| `memory-write`                   | After completing work — persist decisions, patterns, code facts                                                                | All agents (orchestrator + sub-agents)                       |
| `memory-read(id/code)`           | When a task prompt includes a memory code — retrieve full context                                                              | Sub-agents only                                              |
| `memory-write` (acknowledge)     | After consuming a memory — mark it as used/reviewed                                                                            | Sub-agents only                                              |
| `memory-read` (recap)            | At macro-workflow start — summary of recent memory activity                                                                    | Orchestrator                                                 |
| `memory-write` (`type=decision`) | Log a structured architectural decision (importance=4)                                                                         | All agents                                                   |
| `task-read`                      | Sync — list/search/detail of pending, backlog, in_progress                                                                     | Orchestrator + sub-agents                                    |
| `claim-manage`                   | Claim task start (`task_code` + `agent`) → `in_progress`                                                                       | Agent executing the task                                     |
| `task-write(status=completed)`   | Mark task done — auto-releases claim, expires linked handoffs                                                                  | Agent executing the task                                     |
| `handoff-read`                   | Check incoming handoffs at workflow start; search/list pending                                                                 | Orchestrator                                                 |
| `handoff-write`                  | Create handoff ONLY for unfinished work (concrete next owner + steps)                                                          | Agent leaving work behind                                    |
| `standard-read(query)`           | Hydrate — load applicable coding standards before implementation                                                               | All agents                                                   |
| `standard-write`                 | After discovering a durable reusable pattern/convention worth persisting (check `standard-read` first)                         | Any agent that produced code/docs and found a normative rule |
| `standard-delete`                | Delete coding standards (single/bulk, UUID or code)                                                                            | All agents                                                   |
| `memory-delete`                  | Soft-delete memories (single/bulk, UUID or code)                                                                               | All agents                                                   |
| `task-delete`                    | Soft-delete tasks → canceled, release claims, expire handoffs                                                                  | All agents                                                   |
| `repo-summarize`                 | Archive session signals as task_archive summary                                                                                | All agents                                                   |
| `synthesize`                     | Composite synthesis via sampling (requires client sampling)                                                                    | All agents                                                   |
| `agent-context`                  | Compile token-budgeted cross-source context for an objective                                                                   | All agents                                                   |
| `observation-write`              | Create/update/bulk/refresh exploration observations with fingerprints                                                          | All agents                                                   |
| `observation-read`               | Read observations by scope, subject, task, file, symbol, confidence                                                            | All agents                                                   |
| `codebase-index`                 | Check index freshness/status before querying; refresh a stale index; `warmup:true` initializes the engine                      | All agents                                                   |
| `codebase-read`                  | Primary codebase exploration (symbol/NL search, trace, file symbols, architecture, content grep, duplicate-body analysis)      | All agents                                                   |
| `prompt-read(name?)`             | Before executing a skill/workflow — load its definition/template (LIST catalog when no name, DETAIL with {{var}} substitution) | Orchestrator + sub-agents needing guided execution           |

## Rules

- Do NOT invent method names — call ONLY the tools this server exposes in the MCP tool catalog. No legacy dotted aliases exist; the server only normalizes `'.'` → `'-'` in a name.
- `memory-write` is **mandatory** after every task (min 1 entry).
- Sub-agents **MUST** call `memory-read(query)` during work and `memory-write` (acknowledge) after consuming a memory.
- Orchestrator calls `memory-read` (recap) at macro-workflow start.
- **Codebase exploration (STRICT)**: `codebase-index` + `codebase-read` are the MANDATORY first tools for any codebase context discovery — see §Core Workflows → Codebase Index for the full rule and fallback chain.
