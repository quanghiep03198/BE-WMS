# Finished-goods EPC ledger refactor and BR-05 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refactor finished-goods EPC persistence boundaries and enforce BR-05 by transferring both inbound and shipped quantities when an already-shipped EPC changes MO.

**Architecture:** Keep `FinishedGoodsEpcRepository` as the existing application-port adapter. Extract MO ledger/audit persistence and typed pipeline builders while retaining the current MongoDB transaction; application handlers translate the application-owned conditional-write error to the existing domain exception.

**Tech Stack:** TypeScript, NestJS, Mongoose, MongoDB transactions, Jest.

**Spec:** `docs/superpowers/specs/2026-12-09-finished-goods-epc-ledger-refactor-design.md`

## Global Constraints

- Preserve the finished-goods README business rules and public API; for BR-05, transfer both `stocked_in_qty` and `shipped_out_qty` for shipped EPCs, including current-month audit values.
- Keep EPC, MO ledger, and audit updates in the same MongoDB transaction/session.
- Do not change PO shipping progress, schema/indexes, migrations, event payloads, HTTP responses, or dependencies.
- Do not alter unrelated pre-existing worktree changes.
- Run MongoDB integration tests only through the isolated Docker runner; never connect the suite directly to a developer or production database.

## Review Focus

- A shipped EPC transfers both MO/size counters and audit deltas; test: `BR-05: transfers shipped and inbound quantities between MOs`.
- A target already at its size limit rejects the transfer atomically; test: `BR-05: rejects an over-limit shipped transfer without partial writes`.
- Multiple source MOs for one destination aggregate deltas before checking capacity; test this with several shipped EPCs of the same size.
- An EPC not simultaneously scanning and previously shipped is not counted as shipped; test eligible and ineligible statuses in the repository integration suite.
- Repeating an exchange or using the upsert flow does not introduce double-counting or alter its existing semantics; retain and run those regression cases.

---

### Task 1: Model BR-05 exchange quantities

**Files:**
- Modify: `src/modules/finished-goods/application/ports/finished-goods-epc.repository.port.ts`
- Modify: `src/modules/finished-goods/domain/models/mo-exchange-transaction.model.ts`
- Modify: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/finished-goods-epc.repository.ts`
- Modify: `src/modules/finished-goods/domain/models/specs/mo-exchange-transaction.model.spec.ts`
- Test: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/finished-goods-epc.exchange-mo.integration.spec.ts`

**Interfaces:**
- Consumes: `getPendingExchangeMos(deviceSerialNumber, sourceMos)` and the existing `MoExchangeTransaction` inputs.
- Produces: Each source MO result includes `shipped_out_sizes: Array<{ size_numcode: string; qty: number }>`; the domain transaction includes shipped EPCs in target-size capacity validation.

- [ ] **Step 1: Add failing domain cases**

Add tests that allow a shipped EPC transfer when the target's effective intake reaches `order_qty`, reject an over-limit shipped transfer before creating an event, and aggregate shipped quantities from multiple source MOs by size.

- [ ] **Step 2: Run the focused domain tests**

Run: `pnpm test --runInBand --runTestsByPath src/modules/finished-goods/domain/models/specs/mo-exchange-transaction.model.spec.ts`

Expected: the new BR-05 cases fail because shipped source quantities are not represented in the model.

- [ ] **Step 3: Add shipped counts to the exchange query result**

In `getPendingExchangeMos`, group one shipped unit per EPC only when `status === FinishedGoodsEpcStatus.SCANNING` and `previous_status === FinishedGoodsEpcStatus.SHIPPED`. Keep the existing `stocked_in_sizes` predicate unchanged. Add the field to the application port result type.

- [ ] **Step 4: Validate combined destination quantities in `MoExchangeTransaction`**

Include both existing stocked and shipped counts when calculating the incoming per-size quantity against destination `instock_qty + shipped_out_qty` and `order_qty`. Keep missing-size, MO-specification, no-EPC, and event behavior unchanged.

- [ ] **Step 5: Run the focused domain tests**

Run the command from Step 2.

Expected: all domain cases pass, including the BR-05 equality and overflow boundaries.

---

### Task 2: Extract persistence and transfer BR-05 ledger deltas

**Files:**
- Create: `src/modules/finished-goods/application/errors/manufacturing-order-capacity-exceeded.error.ts`
- Create: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/manufacturing-order-exchange-ledger.repository.ts`
- Create: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/pipelines/finished-goods-epc.pipeline.ts`
- Create: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/pipelines/manufacturing-order-exchange-ledger.pipeline.ts`
- Modify: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/finished-goods-epc.repository.ts`
- Modify: `src/modules/finished-goods/finished-goods.module.ts`
- Modify: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/finished-goods-epc.exchange-mo.integration.spec.ts`

**Interfaces:**
- Consumes: Per-MO/per-size EPC classifications from Task 1 and the current transaction session.
- Produces: `ManufacturingOrderExchangeLedgerRepository.reconcile(changes: Map<string, Map<string, { stockedInQty: number; shippedOutQty: number }>>, session: ClientSession): Promise<void>` persists stock and audit deltas; `ManufacturingOrderCapacityExceededError` signals a failed atomic capacity guard. `createStockOutFacetPipeline(baseFilter: FilterQuery<FinishedGoodsEpcDocument>, quantities: ReadonlyArray<{ size_numcode: string; qty: number }>): PipelineStage[]` returns the existing facet pipeline. `createManufacturingOrderCapacityFilter(moNo: string, deltas: ReadonlyMap<string, { stockedInQty: number; shippedOutQty: number }>): FilterQuery<ManufacturingOrderDocument>` returns the conditional update filter. Both builders are pure and perform no I/O.

- [ ] **Step 1: Add isolated integration cases**

Extend the guarded exchange suite to assert that a shipped EPC decrements both `stocked_in_qty` and `shipped_out_qty` on the source MO and increments both on the target MO, with matching current-month audit deltas. Add an over-limit destination case asserting EPC, MO, and audit records all remain unchanged.

- [ ] **Step 2: Run the new cases and verify the failure**

Run the cases through `test/finished-goods/support/isolated-databases.integration.spec.ts`, not by running the repository integration spec directly on the host.

Expected: the new BR-05 assertions fail because shipped quantity is not yet included in the repository reconciliation.

- [ ] **Step 3: Implement the focused ledger repository**

Move the MO ledger/audit reconciliation out of `FinishedGoodsEpcRepository`. Build per-size `$inc` deltas for stocked EPCs as before; for previously shipped EPCs, apply the same source/target delta to both stocked and shipped fields. Preserve current-month audit initialization and size validation. Use the supplied `ClientSession` for all reads/writes. On a missed conditional update, throw only the application-owned capacity error.

- [ ] **Step 4: Extract aggregation and capacity-guard builders**

Move the EPC aggregation/facet builder to `pipelines/finished-goods-epc.pipeline.ts` and the MO capacity-guard expression builder to `pipelines/manufacturing-order-exchange-ledger.pipeline.ts`. Keep both builders pure and preserve query filters, limits, and guard semantics.

- [ ] **Step 5: Delegate from the EPC repository and register the collaborator**

Keep the existing port methods and `@Transactional` boundaries. Inject the ledger repository, delegate reconciliation from both exchange and existing non-insert-only upsert paths, and register the new provider in `FinishedGoodsModule`. Update the integration fixture to construct the collaborators using the test connection/session.

- [ ] **Step 6: Run integration through the isolated test runner**

Run: `pnpm test --runInBand --runTestsByPath test/finished-goods/support/isolated-databases.integration.spec.ts`

Expected: the isolated runner reports zero failed and zero pending integration tests. Do not run the repository integration spec directly on the host.

---

### Task 3: Preserve application errors and document the completed rule

**Files:**
- Modify: `src/modules/finished-goods/application/commands/exchange-mo/handlers/exchange-mo-rm.handler.ts`
- Modify: `src/modules/finished-goods/application/commands/upsert-epcs-match/upsert-epcs-match.handler.ts`
- Create: `src/modules/finished-goods/application/commands/exchange-mo/handlers/exchange-mo-rm.handler.spec.ts`
- Create: `src/modules/finished-goods/application/commands/upsert-epcs-match/upsert-epcs-match.handler.spec.ts`
- Modify: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/finished-goods-epc.exchange-mo.integration.spec.ts`
- Modify: `src/modules/finished-goods/README.md`

**Interfaces:**
- Consumes: `ManufacturingOrderCapacityExceededError` from Task 2.
- Produces: Both application handlers translate only that error into `ExcessInboundOrderException`; all other errors propagate unchanged.

- [ ] **Step 1: Add failing handler mapping tests**

For each handler, make the repository reject with `ManufacturingOrderCapacityExceededError`; assert the handler rejects with `ExcessInboundOrderException`. Also assert an unrelated error is propagated unchanged.

- [ ] **Step 2: Add narrow error translation**

Catch only `ManufacturingOrderCapacityExceededError` at the application boundary and throw the existing `ExcessInboundOrderException`; rethrow every other error. Update direct repository integration assertions to expect the application-owned persistence error while retaining rollback assertions.

- [ ] **Step 3: Update the finished-goods README**

Document that BR-05 exchange transfers both inbound and shipped ledger quantities, including the current-month audit; clarify that PO shipping progress is unchanged. Correct the exchange error table if it still describes BR-05 as “no exchangeable EPC.”

- [ ] **Step 4: Run focused unit tests, lint, and typecheck**

Run:
- `pnpm test --runInBand --runTestsByPath src/modules/finished-goods/domain/models/specs/mo-exchange-transaction.model.spec.ts src/modules/finished-goods/application/commands/exchange-mo/handlers/exchange-mo-rm.handler.spec.ts src/modules/finished-goods/application/commands/upsert-epcs-match/upsert-epcs-match.handler.spec.ts`
- `pnpm exec eslint` on the changed TypeScript files, without `--fix`
- `pnpm typecheck`

Expected: focused tests pass, ESLint reports no errors, and typecheck succeeds.

- [ ] **Step 5: Review the final change**

Confirm no unrelated dirty files were altered, BR-05 counts and audit deltas remain atomic, and the existing exchange/upsert behaviors are preserved. Invoke the requested `superpowers:requesting-code-review` review before reporting completion.
