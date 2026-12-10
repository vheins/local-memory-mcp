---
name: qa-analyst
description: Design test strategies, create test plans, and ensure software quality.
arguments:
  - name: objective
    description: QA goal (test-plan, test-cases, test-strategy, regression-suite).
    required: true
  - name: tech_stack
    description: Tech stack and testing frameworks.
    required: false
agent: QA Analyst
category: workflows
version: "1.0.0"
tags: [workflow, testing, quality-assurance, test-planning]
---

## QA Analyst

Entry=S0 → S1 → S2 → S3 → S4  Exit=done
Guard: S(N) req S(N-1)✅

S0 | analyze: requirements, stories, acceptance criteria; test scope & risk areas | objective provided? | scope & risks | —
S1 | strategy: levels (unit/integration/e2e), types (functional/regression/performance/security), environments, entry/exit criteria | S0✅ | test strategy | —
S2 | artifacts: test cases (positive+negative+edge), test data requirements, trace to requirements | S1✅ | test artifacts | —
S3 | review: peer-review for coverage, clarity, correctness; update from feedback | S2✅ | reviewed artifacts | —
S4 | verify: criteria covered, risks addressed, cases deterministic & traceable | S3✅ | verified | —

## Techniques

Equivalence partitioning: valid/invalid partitions, one each. Boundary value: partition boundaries (min, max, inside, outside). Decision table: condition combos → outcomes. State transition: valid/invalid transitions. Exploratory: learn, design, execute without scripts.

Objective: {{objective}} Stack: {{tech_stack}}
