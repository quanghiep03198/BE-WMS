# RFID Lab

Standalone local RFID simulator. Start with `pnpm rfid-devtools` and open
`http://localhost:3105`. Uses existing dependencies; no separate install.
After backend changes, stop and restart the devtool so its server bundle matches
the current web assets, then reload the page.

Verification: `pnpm test:devtools`, `pnpm typecheck:devtools`,
`pnpm build:devtools`.

## Connection setup

Run commands from the repository root. Entries load the root `.env`; credentials
stay on the server. `DEVTOOLS_PORT` optionally overrides port `3105`.

- Mongo is always `127.0.0.1:27017,127.0.0.1:27018,127.0.0.1:27019`,
  replica set `rs0`. `MONGO_URI` cannot redirect this tool to another host.
  The tool probes these ports using direct connections and selects the writable
  `rs0` primary; it never follows replica discovery to a remote host. Reset
  requires transactions; standalone Mongo is not supported. Operation failures
  are not retried on another member.
- Settings selects the database (default `GL4_data_warehouse`) and API base URL
  (default `http://localhost:3001`). Nonsecret settings persist in localStorage.
  API path prefixes are supported; `/api/rfid/{flow}/post-data` is appended.
  No API credentials, query strings, or fragments are accepted.
- Redis uses `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `REDIS_DB`.
  Defaults are localhost, port 6379, DB 0, no password.
- MSSQL is fixed to test host `10.30.0.18`, database `DV_DATA_LAKE`.
  Set `DB_USERNAME` and `DB_PASSWORD`; optional `DB_PORT` (1433),
  `DB_CONNECTION_TIMEOUT` (30000 milliseconds) and
  `DB_TRUST_SERVER_CERTIFICATE` (`true`/`false`, default `true`).
  Credentials are needed only when a reset requires SQL cleanup.

The API deployment, selected Mongo database, and Redis env must correspond.
The tool cannot automatically verify their environment identity. Do not select
production APIs. Changing the Mongo database does **not** change Redis DB/env.
The tool listens only on loopback and checks Host, Origin and a session token;
do not expose it through a public proxy.

## Scanning

1. Select inbound/outbound and a matching reader. The MO, Hình thể, Màu and
   Size filters come from `manufacturing_orders` with `brand_name: UGG`.
2. Select an EPC status in either tab. **Mới** (inbound) / **Chưa nhập**
   (outbound) samples `finished_goods_epcs_match` EPCs absent from
   `finished_goods_epcs`, regardless of MO or status in that collection.
   **Đã nhập** and **Đã thu hồi** sample `finished_goods_epcs` with
   `scannable: true` and `status: instock` or `recalled`, respectively.
   **Đã xóa** samples `finished_goods_epcs` with `deleted: true`, regardless
   of status and scannable.
   Inbound defaults to Mới; outbound defaults to Đã nhập.
3. Selecting a MO fills its Hình thể and Màu. Alternatively select a Hình thể
   and optionally Màu to narrow the MO list, then select a MO. Size suggestions
   come from that MO's `size_ledger` keys; leave Size blank for all sizes or
   choose one of its listed values. Enter a positive integer limit and fetch EPCs.
4. Distinct nonempty EPCs are randomly sampled without replacement. The list
   displays each EPC's MO, factory shoes style, color and size, plus the actual
   count, which can be below the requested limit, including zero.
5. Send posts exactly the displayed EPCs once, with fresh timestamps and the
   selected reader serial. No automatic retries. HTTP response details/job IDs
   are displayed; API acceptance is **not** completed inventory processing.

Changing MO, size, status, Hình thể, Màu, limit, flow or settings, leaving Scan, or starting a reset clears
the sample. Late responses from
previous contexts are discarded. The list uses 100-row pages; all selected EPCs
are sent, not just the visible page.

HTTP request bodies and collected upstream responses are limited to 1 MiB.
Oversized requests are rejected explicitly; use a smaller limit. Upstream
requests time out after 15 seconds. A timeout/lost response can mean the backend
already accepted the job; inspect its state before manually resending.

## Reset

Tabs read `transactions:inbound` and `transactions:outbound`. Listing does not
verify that transactions are reversible. Malformed snapshots are reported.
Select **Kiểm tra & reset**, inspect the quantities, and confirm only after
checking the database and fixed SQL host.

Shared logic from the original restore script handles stock-in, returned
stock-in, recall, and stock-out. It can affect:

- `finished_goods_epcs`, `manufacturing_orders`, `mo_inventory_audit`;
- `daily_mo_inventory_ledger` for inbound/recall;
- `purchase_orders`, `daily_po_shipping_progress` for outbound;
- matching RFID reader records in MSSQL test (`101` inbound / `103` outbound);
- the Redis snapshot's `voided` flag.

The service refuses missing, already-voided, unsupported, stale, or mismatching
snapshots, missing or voided daily-history entries, missing ledger targets,
invalid/insufficient counters, MO capacity/inventory violations, and changed
EPC ownership. Recall restores the verified `previous_status` of each EPC
(`scanning` or `instock`); an unknown previous status is refused.
No force reset or batch reset is available. Confirmation is
revalidated inside a Mongo transaction, and Redis marking compares the exact
snapshot rather than an old list index. This tool serializes its own reset
requests, but cannot lock ordinary backend activity or another CLI process.

**Mongo -> MSSQL -> Redis is not a distributed transaction.** The UI reports
completed phases and the failed/unknown phase. If Mongo committed but a later
step failed, do not rerun blindly: the intact-snapshot check will normally refuse
it because EPC states changed. Reconcile Mongo/MSSQL/Redis manually. Repairing
partially written backend transactions or interrupted cross-system resets is
deliberately outside this tool's scope.

## CLI compatibility

Build first; Node bundles work without adding a TypeScript runtime:

```powershell
pnpm build:devtools
node .devtools\dist\post-data.cjs --flow inbound --device GL4_101 --mo MO_NUMBER --api http://localhost:3001
node .devtools\dist\restore-tx.cjs --tx TRANSACTION_ID --database GL4_data_warehouse
```

Posting retains comma-separated `--mo` and inbound `--epcs` selection.
`--database` defaults to `MONGO_DB_NAME` from env, then `GL4_data_warehouse`.
Unlike the old unchecked posting script, API failures exit nonzero and do not
print a false success.

## Verification boundaries

Focused Jest tests use mocked I/O around real service logic and Fastify routes.
They never connect to or reset shared databases. Browser checks use intercepted
fixture requests to exercise real UI states and stale-response handling.
The Redis Lua compare-and-set is not executed against a live Redis by these
unit tests; live infrastructure behavior still needs an isolated integration
environment before broader use. No real destructive reset is part of the test
commands.
