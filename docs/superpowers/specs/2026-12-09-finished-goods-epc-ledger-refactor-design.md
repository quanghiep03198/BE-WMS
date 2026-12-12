# Finished-goods EPC repository refactor and BR-05 design

## Intent

Make the finished-goods EPC persistence code easier to maintain without changing its public API or existing behavior, and implement the updated BR-05 safety rule for exchanging already-shipped EPCs.

## Goals

- Keep `FinishedGoodsEpcRepository` as the implementation of the existing application port.
- Move MO ledger and monthly audit persistence into a focused MongoDB repository, using the existing transaction/session.
- Move aggregate-pipeline construction out of the EPC repository.
- Ensure an exchanged EPC previously shipped transfers both `stocked_in_qty` and `shipped_out_qty` from source MO to target MO, including current-month audit values.
- Enforce the MO/size order limit atomically and preserve the existing user-facing `ExcessInboundOrderException` behavior.

## Non-goals

- No schema, index, migration, event payload, HTTP response, or dependency changes.
- No change to PO shipping progress; this exchange changes MO attribution only.
- No changes to unrelated pre-existing worktree edits or to `upsertEpcsMatch` business rules.

## Constraints

- Preserve BR-01, BR-03, and BR-04. BR-05 applies to the MO exchange flow described in the module README.
- EPCs previously in stock transfer inbound quantities as before. EPCs previously shipped transfer both inbound and shipped quantities, so calculated on-hand inventory remains zero on both MOs.
- Keep EPC, MO ledger, and monthly audit changes atomic. A failed capacity guard must roll back all writes.
- The new exchange-ledger collaborator must not throw a domain exception. It may raise an application-owned capacity-guard error to abort the transaction; application handlers translate that into the existing domain exception.
- Integration tests that write MongoDB run only through the isolated Docker runner documented by the module.

## Approaches

1. **Keep the existing EPC port adapter and extract focused persistence collaborators (selected).** Move MO ledger/audit updates to a separate repository and aggregation builders to pipeline files. Retain the current port and transaction boundary; translate the persistence guard error in application handlers. This is the smallest change that clarifies responsibilities and preserves atomicity.
2. **Split the EPC repository by use case.** Separates exchange/upsert methods more completely, but expands DI, test setup, and port implementation changes without being required to address the current responsibility problem.
3. **Move MongoDB reconciliation into a domain service.** Rejected because Mongo expressions, conditional writes, audit upserts, and race-safe transaction enforcement are infrastructure responsibilities.

## Design

`getPendingExchangeMos` will report shipped EPC counts per MO/size in addition to the existing stocked counts. `MoExchangeTransaction` will include both counts when validating destination capacity. The MongoDB ledger collaborator will transfer the appropriate per-size deltas and current-month audits in the same transaction, with a conditional update enforcing the persisted invariant under concurrency. The existing EPC repository remains the port adapter and delegates ledger work. Pure pipeline builders live beside the repositories. Application handlers map the application-owned persistence guard error to `ExcessInboundOrderException`; all other errors continue to propagate.

## Verification

Add focused domain and handler tests, extend the guarded exchange integration suite for shipped-quantity transfer, capacity rejection, and rollback, and update the exchange documentation. Run unit tests, typecheck, targeted lint, and the isolated integration runner where its required test environment is available. Invoke the requested code review after implementation.
