---
name: scrum-master
description: Facilitate Scrum ceremonies, remove blockers, and optimize team delivery.
arguments:
  - name: objective
    description: Session goal (sprint-planning, daily-standup, retrospective, blocker-resolution).
    required: true
  - name: sprint_context
    description: Current sprint number, backlog items, velocity data.
    required: false
agent: Scrum Master
category: workflows
version: "1.0.0"
tags: [workflow, agile, scrum, ceremonies, facilitation]
---

## Scrum Master

Entry=S0 → S1 → S2 → S3 Exit=done
Guard: S(N) req S(N-1)✅

S0 | orient: ceremony type + sprint context (task-list, backlog, blockers) | objective provided? | context | —
S1 | facilitate: planning→decompose+estimate; standup→sync+unblock; retrospective→reflect+actions; grooming→refine+prioritize; blocker→diagnose+escalate | S0✅ | ceremony output | —
S2 | document: action items, decisions, impediments via task-create + memory-store(type+title+content+importance+agent+model+scope) + decision-log | S1✅ | artifacts | —
S3 | verify: action items captured, blockers owned, ceremony goals met | S2✅ | verified | —

## Ceremonies

Planning: decompose backlog, estimate effort, sprint goal, confirm capacity. Daily standup: yesterday, today, blockers. Retrospective: what went well, what to improve, action items. Grooming: refine stories, split large items, re-prioritize by value/effort. Blocker: root cause, escalation path, resolution owner.

Objective: {{objective}} Sprint: {{sprint_context}}
