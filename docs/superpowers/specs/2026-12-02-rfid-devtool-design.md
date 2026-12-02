# RFID development tool

Status: Approved by the user on 2026-12-02.

## Intent and scope

Build a standalone, local-only web tool under `.devtools` to simulate RFID
readers and undo intact development stock transactions. It must remain usable
when the main backend is broken. Add a package script to start it.

The user wants two pages, plain HTML/CSS, minimal dependencies, and a
shadcn/ui Vega-inspired Neutral appearance. The interactive layout was accepted:
left navigation, shared Settings drawer, scan criteria next to an always-visible
EPC list, and a transaction table with reset confirmation. Use the user's
`.devtools/logo.png` and `.devtools/favicon.ico`, not the mockup's placeholder.

### Confirmed decisions

- Standalone Fastify server, using the existing dependency.
- Mongo connections are local only; users select the database name/data source.
- Reset retains the complete existing scope: Mongo, Redis, and MSSQL test host
  `10.30.0.18`. The MSSQL host is fixed, not a UI setting.
- Refuse reset when persisted EPCs do not match the Redis snapshot. Do not add a
  force-reset or partial-transaction repair mode.
- Preserve device mappings and RFID payload shape from `.devtools/post-data.ts`.

### Goals

- Select current-month MOs, sample EPCs, inspect the actual count, then explicitly send.
- Inspect inbound/outbound Redis transactions and reset one intact transaction.
- Surface API/database failures and partial cross-system reset outcomes explicitly.
- Share restoration logic with the existing CLI rather than copying its algorithm.

### Non-goals and anti-goals

- No React, component library, Tailwind build, new database, or extra dependency
  merely to serve static files.
- No production admin UI, remote Mongo browser, backend feature changes, background
  scanning, automatic resend, bulk reset, or automatic data repair.
- Never report that inventory was committed merely because the RFID API accepted
  a job; never report complete restoration after only some systems succeeded.
- Do not touch unrelated dirty worktree changes or replace the supplied assets.

## Approaches

1. **Standalone Fastify (selected).** Existing dependency provides routing,
   validation, body limits, and error handling. Independent of the Nest app.
2. **Node HTTP server.** Also no additional dependency, but duplicates routing,
   body parsing, and error-handling work for no useful benefit here.

Embedding this tool into the main Nest app was ruled out because the tool is
needed when that backend is failing.

## Current behavior and integration

- `.devtools/post-data.ts` maps GL1/GL3/GL4 devices to reader serial numbers.
  Inbound devices end in `101`; outbound devices end in `103`.
- Inbound EPCs currently come from `finished_goods_epcs_match` by `mo_no`.
  Outbound EPCs come from `finished_goods_epcs` by `mo_no` and `status: instock`.
  Retain these source semantics; do not silently add inventory eligibility rules.
- Main endpoints are public `POST /api/rfid/inbound/post-data` and
  `POST /api/rfid/outbound/post-data`. Both queue jobs rather than synchronously
  completing inventory processing.
- `.devtools/restore-tx.ts` verifies persisted EPC summaries against Redis,
  restores Mongo data in a Mongo transaction, deletes applicable MSSQL reader
  records, then marks the Redis snapshot voided.
- Existing Rspack/SWC tooling can bundle TypeScript for Node without adding a TS
  runtime dependency. Existing Jest tooling is available for focused tests.

## Runtime and organization

Use a small TypeScript Fastify application plus static HTML/CSS/JavaScript.
Keep server entry, shared RFID helpers, restoration service, web files, tests,
and build configuration within `.devtools`; avoid an elaborate module hierarchy.

Refactor `.devtools/restore-tx.ts` into an import-safe restoration module and a
thin CLI entry as appropriate. Importing the service must not parse process
arguments, connect to databases, or call `process.exit`. Preserve `--tx` CLI
behavior and make its supported execution command explicit in the README.
Reuse/refactor payload/device definitions from `post-data.ts` without duplicating
them; preserve that script's supported behavior if it is touched.

Add `pnpm dev:rfid` to build the devtool using Rspack and run its Node bundle.
Generated output lives in `.devtools/dist`, ignored by Git and separate from the
backend build. A focused devtool test command and a dedicated typecheck can use
existing tools. No dependency installation is expected.

Read secrets from the existing server-side environment. Use the root `.env`
convention; document required Redis/MSSQL variables without copying real values.
Do not let migration helpers choose a remote Mongo URI from environment defaults.
Pass an explicit local Mongo configuration and the selected database.

The default Mongo topology follows the current simulator:
`127.0.0.1:27017,127.0.0.1:27018,127.0.0.1:27019`, replica set `rs0`.
Default data source is `GL4_data_warehouse`. Both pages use that selected source.
Mongo transactions require a working replica set; fail visibly rather than
falling back to nontransactional writes.

Bind the HTTP server to `127.0.0.1`, use a documented default port, and fail
clearly if unavailable. Serve only an explicit allowlist of static assets
including the logo/favicon, never arbitrary workspace paths or `.env`.
Use same-origin requests, restrict accepted hosts/origins, and require a
server-issued session token for internal API operations. No wildcard CORS.
Validate bodies with existing Fastify/Zod facilities. Keep credentials and
internal connection details out of browser responses and logs.

## Shared Settings

User-editable fields:

- API base URL, initially `http://localhost:3001`. Accept HTTP(S), reject embedded
  credentials, query strings, and fragments. Display the resolved target URL.
  Append `/api/rfid/{flow}/post-data` without platform-dependent filesystem paths.
  The local-only restriction applies to Mongo and the tool's HTTP listener,
  not this explicitly configured RFID target: LAN test backends remain supported
  as in the original script. Do not invent an API host allowlist. Clearly show
  the target before Send and state that production endpoints must not be used.
- Data source: a validated, nonempty Mongo database name.

Show the fixed local Mongo topology and replica-set name as read-only connection
information. Redis uses the existing env-selected instance/DB; it does not
automatically change when the Mongo database name changes. Show a clear reminder
that API deployment, Mongo data source, and Redis env must correspond.
The reminder and explicit target/source confirmation are the safeguards for this
version; the repository exposes no reliable environment-identity handshake.
Do not claim automatic environment matching. Snapshot/EPC consistency checks
still gate every reset. These restrictions are assistant design calls rather
than additional requirements the user explicitly requested.

Persist non-secret settings in browser localStorage. Browser requests carry a
validated settings snapshot; do not mutate a global connection database during
other requests. Changing settings clears sampled EPCs and transaction details,
and reloads relevant lists. Do not retain stale async responses after context
changes. Never store credentials in localStorage.

These defaults and persistence choices are the assistant's proposals.

## Page 1: scan EPCs

### Layout and states

Navigation: Scan EPCs / Reset data; Settings button in the header.
Two scan tabs: inbound and outbound, each offering only compatible devices.

```
Scan EPCs                                  Settings
[Inbound] [Outbound]
| Criteria              | EPC list                 |
| Device / serial       | Actual count: 0          |
| Current-month MO      | Empty state or EPC rows  |
| Requested limit       |                          |
| [Fetch EPCs]          | Target URL    [Send N]   |
```

Use a searchable MO picker if the list is long, with no additional library.
The list pane stays visible while empty/loading/failed. Show requested limit
and actual count distinctly. An empty successful query is not a connection error.

### Data behavior

1. List distinct `mo_no` values from `mo_inventory_audit` where `year_month` is
   the current `yyyy-MM`, using the server's local calendar consistently with
   the existing code. Display that month. Do not use document creation time.
2. Require a selected current-month MO and a positive safe-integer limit.
3. Filter the source collection by that MO (plus `status: instock` for outbound),
   exclude invalid/empty EPC values, deduplicate by EPC, then randomly sample up
   to the requested count. No replacement and no arbitrary business cap.
   Apply an explicit request-size limit and expose size-limit errors if needed.
4. Return EPC rows, source collection, MO, flow, and actual count. The client
   retains the context the list was fetched for.
5. Disable Send while no EPCs exist or a request is pending. Invalidate the
   sample when MO/limit/flow/data-source/API settings change.
6. Send exactly the displayed EPC list with the selected compatible reader.
   Build fresh RFID timestamps at send time, preserving the original payload.
   Make one request; no automatic retries or resampling on Send.
7. Display API status and response/job details. A successful response means
   "API accepted the request", not "stock operation completed". A timeout means
   outcome unknown; the backend may already have accepted the job.

Server-to-server forwarding avoids browser CORS problems. Use bounded connection
and HTTP timeouts, validate submitted device/flow/MO/EPC data, and never blindly
forward a client-supplied arbitrary payload or arbitrary path. Preserve the EPC
list after a send to support inspection; prevent simultaneous duplicate clicks.

## Page 2: reset data

Tabs map exactly to `transactions:inbound` and `transactions:outbound`. Read their
entries using the project's nested JSON convention. Display transaction ID,
timestamp, type, MO(s)/PO, quantities from the snapshot, and voided status.
List all available entries, with client-side filtering/pagination if needed.
Do not imply all rows have been verified against Mongo simply by listing them.
Report malformed entries explicitly rather than silently dropping them.

```
Reset data                                  Refresh
Mongo local + Redis + MSSQL TEST 10.30.0.18
[Inbound] [Outbound]
| Transaction | MO / PO | Type | Qty | Status | Inspect/reset |
```

Selecting an unvoided transaction opens a read-only preflight:
snapshot summary versus persisted EPC summary, affected data source and systems,
actual EPC count, and any mismatch. Show confirmation only for intact data.
Already-voided entries are disabled. Revalidate on execution; the preflight is
not authorization to mutate stale data later.

### Restoration invariants

- Retain handling for stock-in, return stock-in, recall, and stock-out.
- Preserve all existing affected collections: `finished_goods_epcs`,
  `manufacturing_orders`, `mo_inventory_audit`, `purchase_orders`,
  `daily_mo_inventory_ledger`, and `daily_po_shipping_progress`, where applicable.
- Derive quantity reversals from verified persisted EPCs, not editable UI values.
- Reject missing/voided transactions, empty or mismatching persisted EPC sets,
  unsupported snapshot structures, and invalid identifiers before writes.
- Verify required Mongo targets exist and the intended writes matched; no
  successful response for an incomplete Mongo rollback.
- Require the daily ledger's matching, unvoided transaction history. Preserve
  MO quantity invariants (shipped <= effective inbound <= order quantity) and
  restore recalled EPCs to their verified `previous_status`, refusing unknown
  states. These safety checks follow the existing backend's rollback rules.
- Check EPC transaction ownership/status within the Mongo transaction and guard
  updates accordingly, so changed data aborts rather than being overwritten.
- Serialize reset requests in this local tool, and disable conflicting UI
  actions during a reset. Concurrent normal backend activity can still make
  verification fail; do not claim a lock over the external backend.
- Delete MSSQL records only under the fixed test host and the existing station
  suffix rules (`101` or `103`); preserve recall/returned-EPC exclusions.
- Update the Redis entry by identity with an atomic compare-and-set, not a list
  index captured before Mongo work: new LPUSH entries must not void another tx.
- Do not remove history; mark the successfully restored snapshot `voided: true`.
- Clear sampled EPCs and invalidate pending sample responses when leaving Scan
  or starting a reset, since restoration may change those EPCs.

### Cross-system failure behavior

Preserve the Mongo -> MSSQL -> Redis ordering. Establish required connections
before writes when practical. Mongo changes are atomic with one another, but
there is no distributed transaction across Mongo, MSSQL, and Redis.

Return and visibly retain the transaction ID, completed phases, failed/unknown
phase, and diagnostic message. Treat Mongo commit errors conservatively if the
commit outcome is unknown. A post-Mongo failure is an incomplete restoration,
not a safe-to-retry success. Do not automatically retry, compensate, or pretend
the operation is all-or-nothing. The existing intact-snapshot check must prevent
reapplying quantity reversals after EPC restoration.

Document that such cases require manual reconciliation. This tool deliberately
does not repair interrupted cross-system resets or partially committed backend
transactions; that is the user's chosen refusal policy, not hidden functionality.

## Internal API shape

Use a small namespaced API for:

- device/default connection metadata (no secrets);
- current-month MO listing;
- EPC sampling;
- sending a displayed sample;
- transaction listing;
- reset preflight;
- confirmed reset execution.

Successful responses return named objects with counts/context; error responses
have a useful message and optional structured mismatch or reset-phase details.
Use 400 for invalid input, 404 for absent transactions, 409 for stale/voided/
inconsistent data, and appropriate upstream failure/timeout statuses. Avoid
success-shaped fallbacks. Exact route names and low-level type organization
are left to the implementer.

## Appearance and accessibility

Match the approved mockup: light Neutral palette, compact Vega-like controls,
subtle borders, restrained shadows, no gradients or emoji navigation.
Use the provided logo at approximately 32px in the sidebar with its aspect
ratio preserved, and serve the provided ICO as favicon.
Vietnamese labels, readable monospaced EPC/transaction identifiers, visible
keyboard focus, labeled inputs, disabled/loading states, and inline errors.
Responsive layout stacks criteria above the list on narrow screens; tables
scroll horizontally rather than clipping identifiers.

## Verification

Use existing Jest/SWC tooling and a dedicated devtool typecheck/build.
Focused automated cases:

- correct device restriction and exact payload/endpoint shape;
- current-month MO filtering and distinct random EPC sampling, including fewer
  rows than limit, no results, duplicate EPCs, and invalid limit/MO;
- no automatic resend, preserved upstream errors/timeouts;
- restoration summary consistency for stock-in/returns/recall/outbound;
- refusal for voided/stale/mismatching transactions before writes;
- correct collection deltas and station-restricted MSSQL cleanup;
- Redis list changes do not cause the wrong snapshot to be voided;
- partial failures expose completed/failed phases and never report success;
- local-only access, invalid settings, and safe static-asset serving.

Browser-check both pages, tabs, Settings, empty/results/error states, logo and
favicon, reset confirmation, and responsive layout with controlled fixtures.
Do not send test EPCs to real backends or perform live destructive resets merely
to validate the tool. A live read-only connectivity check is optional only when
the needed local services are available; distinguish it from mocked verification.

Add `.devtools/README.md` covering start/test commands, env requirements, local
replica set, settings, EPC source semantics, queued-job acknowledgments, full
reset scope and fixed MSSQL host, and incomplete-restoration warnings.

## Left to the implementer

Exact filenames, route names, default HTTP port, timeout values, readable
pagination sizes, connection lifecycle details, and small visual refinements
within this behavior. Reuse existing helpers only where they preserve local-only
Mongo and explicit failure semantics; otherwise inject adapters around them.
