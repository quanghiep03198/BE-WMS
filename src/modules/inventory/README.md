# Inventory

## Manual inventory audit checkout

The manual checkout command checks eligibility within the closure transaction.
After a checkout commits, it publishes `CheckedOutInventoryEvent` with the
checkout month to the in-process NestJS event bus. A failed or skipped checkout
does not publish the event; scheduled checkout does not publish it.

Event delivery is not durable: a process failure after commit can prevent
publication.

Supplemental quantity updates use MongoDB 5.0+ literal-field expressions for
both integer and decimal sizes. The local regression check uses only
`data_warehouse_test` on a local replica set and aborts its fixture transactions:

```powershell
$env:NODE_ENV = 'test'; node .\node_modules\jest\bin\jest.js --runInBand --runTestsByPath test\inventory\inventory-audit-supplemental.local.spec.ts
```

Checkout and rollback acquire a closure lock outside a new transaction. Before
committing their changes, they fence the lock within the transaction to detect
expired or lost ownership. An automatic checkout may finish without persisting
checkout records when there is no eligible work; its result reports
`executed: false`.

The checkout write uses the injected audit model's collection directly to
preserve unknown nested ledger fields that Mongoose's strict nested schema
would otherwise strip.

The opt-in MongoDB model integration check targets only the local
`data_warehouse_test` replica set. It aborts fixture transactions except for a
commit test, which removes only its own marked records. It also removes only
its own marked lock and refuses to modify an existing checkout lock or control
record. Run it only when no other writers are using that test database.

```shell
pnpm test --runInBand --testRegex 'inventory-audit-models\.integration-check\.ts$' --runTestsByPath test/inventory/inventory-audit-models.integration-check.ts
```
