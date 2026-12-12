# Finished-goods TESTING.md Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a focused, accurate `TESTING.md` guide for agents writing tests in the `finished-goods` module.

**Architecture:** Create one module-local Markdown file for test-authoring conventions. Keep business rules, verified commands, Docker setup, and security-sensitive database procedures in the module README and link to it rather than duplicating them.

**Tech Stack:** Markdown, Jest, NestJS, MongoDB, MSSQL, Redis, Docker.

**Spec:** [2026-12-11-finished-goods-testing-guide-design.md](../specs/2026-12-11-finished-goods-testing-guide-design.md)

## Global Constraints

- Create only `src/modules/finished-goods/TESTING.md`.
- Do not add test helpers, dependencies, tests, production changes, E2E setup, or a README backlink.
- Refer to the module README for BR-xx rules, verified commands, Docker database setup, and safety requirements.
- Use relative links to the module README and relevant test locations.

## Review Focus

- A claimed `test:int` script or unverified helper could send agents toward commands/APIs that do not exist; document only verified repository facilities.
- Calling mocked repository tests “integration” could give false confidence; distinguish unit/application tests from real-adapter database integration.
- Unverified HTTP bootstrap could lead to unsafe or non-runnable E2E instructions; label E2E as conditional and point to the README status.
- Copying database/secret instructions could diverge from the module’s safety source of truth; link instead of duplicating.
- Fake fixtures versus a cloned test baseline could be confused; define their separate roles and preserve the README’s data safeguards.

---

### Task 1: Create the finished-goods test-authoring guide

**Files:**
- Create: `src/modules/finished-goods/TESTING.md`

**Interfaces:**
- Consumes: Business rules and operations in `src/modules/finished-goods/README.md`; verified test commands and isolation instructions in its section 11.
- Produces: A focused test-writing guide that points readers to the README for source-of-truth module rules and environment setup.

- [x] **Step 1: Document verified test layers and locations**

Describe domain/unit tests near code or in `domain/models/specs`, application handler tests near the handler, adapter integration tests in adapter `specs` using Docker test databases, and E2E under `test/finished-goods` only when bootstrap is verified. Use actual patterns (`*.spec.ts`, `*.integration.spec.ts`, `*.e2e-spec.ts`); do not invent commands or helpers.

- [x] **Step 2: Document the test-planning and assertion conventions**

Require reading module business rules and relevant code, preparing a feature/use-case matrix of applicable success, validation/boundary, permission, business constraint, concurrency/idempotency, and side-effect cases, and waiting for user approval before writing tests. Specify meaningful result/exception, persisted-state, and relevant side-effect assertions; independent cases; suite-local fake fixtures; and the existing rules against `.skip`, `.only`, fixed sleeps, weak assertions, and production fixes.

- [x] **Step 3: Link to README source-of-truth details**

Use relative links to `./README.md`, `./domain/models/specs/`, `./application/commands/`, `./infrastructure/persistence/mongodb/repositories/specs/`, and `../../../test/finished-goods/`. Direct readers to README section 11 for exact commands, database setup, and safety procedures; do not copy credentials, environment-variable values, or cloned-data steps.

- [x] **Step 4: Validate the documentation**

Run `git diff --check -- src/modules/finished-goods/TESTING.md` and manually verify every linked path exists and each Review Focus item is addressed. No automated test suite is needed for this documentation-only file.
