# Finished-goods TESTING.md design

## Intent

Create `src/modules/finished-goods/TESTING.md` as a concise guide for agents writing tests in this module, adapted from the supplied template and the repository's actual test setup.

## Goals and non-goals

- Explain the real Jest test layers, locations, naming, test-case planning, fixtures, and assertion expectations.
- Refer to the module README for BR-xx rules, verified commands, Docker database setup, and safety requirements instead of copying those details.
- Do not add test helpers, dependencies, tests, production changes, E2E setup, or a README backlink.

## Approaches

- Make a full standalone guide that duplicates environment and business-rule details: rejected because duplicated operational instructions can drift.
- Write a focused test-authoring guide with links to the module README for source-of-truth details: selected because it stays actionable while avoiding contradictory setup guidance.

## Design

The new file will document the repository's Jest usage; domain, application, adapter integration, and conditional E2E boundaries; real finished-goods test locations and file patterns; an approval-first feature/use-case matrix; concrete behavior/state/side-effect assertions; and suite-local fake fixtures. It will explicitly avoid generic `test:int` commands and assumed `createTestApp`/`resetDb`/`loginAs` helpers. All test execution and database safety instructions remain in the README and are referenced there.

## Constraints and open calls

Create only `src/modules/finished-goods/TESTING.md`. Use relative links to the module README and relevant test locations. No further product or infrastructure choices remain open.
