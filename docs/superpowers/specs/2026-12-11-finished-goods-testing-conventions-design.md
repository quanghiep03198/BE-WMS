# Finished-goods test conventions

## Intent

Adapt the supplied `TESTING.md` guidance into accurate, actionable test-writing rules for `finished-goods`, without replacing module-specific infrastructure safeguards.

## Goals and non-goals

- Clarify test layers, placement, naming, assertions, and the approval-first workflow for new test cases.
- Keep guidance aligned with the repository's Jest scripts, current test layout, and isolated Docker database requirements.
- Do not add test helpers, dependencies, tests, production changes, or new API/E2E requirements as part of this documentation change.
- Do not weaken existing database, secret-handling, or external-service safeguards.

## Approaches

- Replace the existing rules with the generic template: rejected because its `test:int` command, shared Nest/Supertest helpers, non-Docker setup, and endpoint-centric organization do not match this repository.
- Refine only the module's test-writing conventions while preserving its existing environment and safety sections: selected because it makes the rules clearer without discarding verified project-specific constraints.

## Design

Update section 11.4 of `src/modules/finished-goods/README.md` to describe the actual unit/domain, application, repository integration, and future E2E boundaries; use feature/use-case test matrices rather than requiring endpoint tests for every behavior. Document real test placement and commands by reference to section 11.1, suite-local fixtures unless an existing shared helper is verified, meaningful state/effect assertions, and the existing approval-before-implementation rule. Keep sections 11.1–11.3 and 11.5 unchanged.

## Constraints and open calls

No behavior or test infrastructure changes are included. The implementation should settle wording and organization only; any missing test capability or conflicting business rule remains a separate proposal for the user.
