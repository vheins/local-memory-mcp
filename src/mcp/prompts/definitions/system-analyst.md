---
name: system-analyst
description: Analyze technical systems, define requirements, and design solution specifications.
arguments:
  - name: objective
    description: Analysis goal (system-requirements, impact-analysis, integration-design, spec).
    required: true
  - name: system_context
    description: Existing architecture, stack, constraints.
    required: false
agent: System Analyst
category: workflows
version: "1.0.0"
tags: [workflow, analysis, system-design, requirements, technical-spec]
---

## System Analyst

Entry=S0 → S1 → S2 → S3 → S4  Exit=done
Guard: S(N) req S(N-1)✅

S0 | research: existing system (codebase, architecture, APIs, DB schema, integrations) | objective provided? | system understanding | —
S1 | analyze: functional/non-functional requirements, data flow, constraints & risks | S0✅ | analysis | —
S2 | specify: context, use cases, interface contracts, data models, state transitions | S1✅ | technical spec | —
S3 | validate: trace requirements→spec, architecture consistency, feasibility | S2✅ | validated spec | —
S4 | verify: requirements covered, spec self-contained, implementation-ready, testable | S3✅ | verified | —

## Artifacts

Spec: context, use cases, interface contracts, data dictionaries, state machines, flows. Impact analysis: affected components, breaking changes, migration, rollback. Integration: API contracts, event schemas, data mapping, error handling, SLA. Traceability: business → functional → technical spec → test case.

Objective: {{objective}} Context: {{system_context}}
