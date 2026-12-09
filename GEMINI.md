# Git Repository Rules

- Every commit message follows **Conventional Commits** — `emoji type(scope): description`, emoji required and mapped from the type — with the task title and summary in the body and the active MCP task code in a `Task: TASK-xxx` footer trailer; never write literal `[`, `]`, `<`, `>` in the subject or body, and use a closing keyword (`closes` / `fix`) only on the terminal commit that completes the issue (see [CONTRIBUTING.md](CONTRIBUTING.md) → Commit Conventions).
- This ensures full traceability between code changes and the project task system.
- Propose a draft commit message that is clear, concise, and focused on "why" rather than just "what", followed by the task metadata.

## Gemini CLI

For running this MCP server inside Gemini CLI, see the [GitHub Wiki — Getting Started](https://github.com/vheins/local-memory-mcp/wiki/en/Getting-Started) → "Gemini CLI & Antigravity" (`~/.gemini/settings.json`).
