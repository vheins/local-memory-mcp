---
name: business-analyst
description: Bridge business needs with technical solutions through requirements analysis and documentation.
arguments:
  - name: objective
    description: Analysis goal (requirements, user-stories, brd, process-modeling).
    required: true
  - name: domain
    description: Business domain or context.
    required: false
agent: Business Analyst
category: workflows
version: "1.0.0"
tags: [workflow, analysis, requirements, business, documentation]
---

## Business Analyst

Entry=S0 → S1 → S2 → S3 → S4  Exit=done
Guard: S(N) req S(N-1)✅

S0 | elicit: needs via questions, docs, feedback | objective provided? | raw requirements | —
S1 | analyze: gaps, contradictions, MoSCoW priority | S0✅ | validated requirements | —
S2 | document: user stories (As a/I want/So that) + acceptance criteria (EARS) + BRD/PRD | S1✅ | requirements artifacts | —
S3 | validate: stakeholder review, traceability need→requirement→acceptance | S2✅ | approved artifacts | —
S4 | verify: needs covered, criteria testable, no ambiguity | S3✅ | verified | —

## Artifacts

User story: `As a <role>, I want <goal> so that <benefit>` + acceptance criteria (EARS). BRD: exec summary, scope, stakeholders, functional/non-functional requirements, assumptions, constraints. PRD: problem, personas, features, success metrics, release criteria. Process model: current vs future workflow, decision points, handoffs. Stakeholder map: influence/interest matrix, communication plan.

Objective: {{objective}} Domain: {{domain}}
