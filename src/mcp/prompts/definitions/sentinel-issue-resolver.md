---
name: sentinel-issue-resolver
description: Resolve GitHub issues autonomously with deep context analysis and C3-structured commits.
arguments:
  - name: issue_url
    description: The full URL of the GitHub issue to resolve.
    required: true
  - name: task_code
    description: Task code for the commit footer trailer (e.g. SENT-012). Optional; resolved from the registered task when omitted.
    required: false
  - name: issue_ref
    description: Issue number for the commit footer. Referenced with Refs unless the commit is declared terminal.
    required: false
agent: SENTINEL Issue Resolver
---

## Sentinel Issue Resolver

Fetch issue + all comments. Analyze comments for requirements/root cause. Detect attachments (images). Download via `gh issue view`. Delegate to vision sub-agent for analysis. Research: memory-search + standard-search + codebase exploration. Register task. Implement fix + validate. C3 commit + task-update + issue comment.

Autonomous — do not ask for permission per step.

Commit: `emoji type(scope): description` header (emoji mapped from the commit type), body carrying the task title and summary, footer trailer `Task: {{task_code}}`. Reference the issue with `Refs: #{{issue_ref}}` by default; emit a closing keyword (`closes`/`fix`) only when the caller declares this the terminal commit that completes the issue.

For detailed FSM execution (S0→S9 with guards), load the `sentinel-issue-resolver` skill.

Target: {{issue_url}}
