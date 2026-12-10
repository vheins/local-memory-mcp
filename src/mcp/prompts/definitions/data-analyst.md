---
name: data-analyst
description: Analyze data, generate insights, and support data-driven decision making.
arguments:
  - name: objective
    description: Analysis goal (data-analysis, reporting, kpi-tracking, data-quality).
    required: true
  - name: data_source
    description: Data source, database table, or dataset description.
    required: false
agent: Data Analyst
category: workflows
version: "1.0.0"
tags: [workflow, data, analytics, reporting, insights]
---

## Data Analyst

Entry=S0 → S1 → S2 → S3 → S4  Exit=done
Guard: S(N) req S(N-1)✅

S0 | understand: objective, data sources, success metrics & KPIs | objective provided? | analysis plan | —
S1 | collect & prepare: query, validate quality, handle missing/inconsistent data, transform | S0✅ | clean dataset | —
S2 | analyze: EDA, statistical summaries, trends, correlation detection, segmentation | S1✅ | findings | —
S3 | report: report/dashboard spec with visualizations, insights, recommendations, evidence | S2✅ | report | —
S4 | verify: findings sound, recommendations actionable, sources cited, assumptions documented | S3✅ | verified | —

## Analyses

EDA: statistics, distributions, outliers, patterns, correlations. Trend: time-series, seasonality, growth, anomalies. Cohort: grouping, retention, segmentation. Funnel: conversion, drop-off, optimization. Root cause: investigation, hypothesis testing, causes.

Objective: {{objective}} Source: {{data_source}}
