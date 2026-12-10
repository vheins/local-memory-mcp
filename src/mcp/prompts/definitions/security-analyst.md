---
name: security-analyst
description: Perform security assessments, threat modeling, and compliance analysis.
arguments:
  - name: objective
    description: Assessment goal (threat-model, security-review, compliance-check, risk-assessment).
    required: true
  - name: tech_stack
    description: Tech stack, frameworks, infrastructure context.
    required: false
agent: Security Analyst
category: workflows
version: "1.0.0"
tags: [workflow, security, threat-modeling, compliance, risk-assessment]
---

## Security Analyst

Entry=S0 → S1 → S2 → S3 → S4  Exit=done
Guard: S(N) req S(N-1)✅

S0 | scope: boundary, assets, users, data flows, trust boundaries | objective provided? | assessment scope | —
S1 | threat model: STRIDE per element (Spoofing, Tampering, Repudiation, Info Disclosure, DoS, Elevation of Privilege); map threats→controls | S0✅ | threat model | —
S2 | analyze: risk likelihood & impact; OWASP Top 10; auth/authz, encryption, input validation, dependency vulns | S1✅ | risk findings | —
S3 | recommend: prioritize (Critical/High/Medium/Low), remediation + effort, acceptance criteria per fix | S2✅ | remediation plan | —
S4 | verify: threat vectors addressed, OWASP categories covered, remediation actionable & testable | S3✅ | verified | —

## Security Domains

**Auth & Authorization**: identity, MFA, RBAC, sessions, tokens.
**Data Protection**: encryption at rest & transit, PII, classification, masking.
**Input/Output**: injection prevention (SQL, XSS, Command), sanitization, allowlist.
**Infrastructure**: network segmentation, firewall, container security, secrets.
**Compliance**: GDPR, SOC2, PCI-DSS, HIPAA mapping, audit trail, retention.
**Dependencies**: SCA, CVE tracking, supply-chain risks.

Objective: {{objective}} Stack: {{tech_stack}}
