# Finished-goods Testing Conventions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the `finished-goods` test-writing rules accurate to this repository while retaining its module-specific safety and Docker isolation requirements.

**Architecture:** Documentation-only change to section 11.4 of the module README. Keep the existing test commands, infrastructure setup, and candidate test matrix in neighboring sections; describe test boundaries and workflow using the actual project layout and Jest setup.

**Tech Stack:** Markdown, NestJS, Jest, MongoDB, MSSQL, Redis, Docker.

**Spec:** [2026-12-11-finished-goods-testing-conventions-design.md](../specs/2026-12-11-finished-goods-testing-conventions-design.md)

## Global Constraints

- Keep guidance aligned with the repository's Jest scripts, current test layout, and isolated Docker database requirements.
- Do not add test helpers, dependencies, tests, production changes, or new API/E2E requirements as part of this documentation change.
- Do not weaken existing database, secret-handling, or external-service safeguards.
- Keep sections 11.1–11.3 and 11.5 unchanged.

## Review Focus

- The generic `test:int` command and shared Nest/Supertest helpers do not exist here; refer to the real command and do not invent helpers.
- Repository integration suites require isolated Docker infrastructure; do not imply that integration tests run against local/shared databases.
- E2E business-test bootstrap is not yet verified; do not prescribe unimplemented helpers or promise endpoint coverage.
- Test placement spans colocated domain/application tests, adapter `specs`, and `test/finished-goods`; keep the documented paths consistent.
- Approval and safety requirements must not imply permission to change production code or access non-test databases.

---

### Task 1: Refine finished-goods test-writing rules

**Files:**
- Modify: `src/modules/finished-goods/README.md` section 11.4 only

**Interfaces:**
- Consumes: Current command and environment guidance in section 11.1; Docker isolation requirements in section 11.3; candidate coverage areas in section 11.5.
- Produces: An accurate convention for selecting test layers, placing and naming tests, proposing a feature/use-case test matrix, and asserting behavior.

- [x] **Step 1: Update section 11.4 to distinguish test layers**

Document domain/unit tests as isolated business-rule tests; application tests as use-case tests with ports mocked where appropriate; repository integration tests against the isolated Docker infrastructure; and E2E only for important HTTP flows once its bootstrap is available. Do not prescribe API validation or E2E coverage where the module does not have the setup.

- [x] **Step 2: Align organization and workflow with the existing module**

Use the real colocated and `specs` paths and section 11.1 commands by reference. State that fixtures remain suite-local unless a shared helper is verified. Require a feature/use-case matrix covering applicable success, validation/boundary, permission, business constraint, concurrency/idempotency, and side effects; wait for approval before writing the tests. Do not require endpoint-only matrices for non-HTTP behavior.

- [x] **Step 3: Specify useful assertions and preserve safety rules**

Require assertions on meaningful outputs, persisted state, and relevant side effects; prohibit weak assertions and order-dependent tests. Reiterate that a suspected production bug is reported rather than fixed as part of test work, and do not relax existing database, secret, or external-service restrictions.

- [x] **Step 4: Verify the documentation-only diff**

Run `git diff --check -- src/modules/finished-goods/README.md` and inspect the README diff to confirm only section 11.4 changed and neighboring sections remain intact. No test suite is needed for this documentation-only change.
