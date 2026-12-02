# RFID Devtool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the approved two-page local RFID simulator and transaction reset tool with the supplied branding.

**Architecture:** A standalone Fastify process serves plain HTML/CSS/JavaScript and a token-protected, same-origin internal API. Mongo access is explicitly local, RFID requests are forwarded server-to-server, and an extracted restoration service is shared by the web UI and CLI.

**Tech Stack:** Existing TypeScript, Fastify, Zod, Mongoose/Mongo driver, ioredis, mssql, date-fns, Rspack/SWC, Jest; browser-native JavaScript.

**Spec:** [Approved design](../specs/2026-12-02-rfid-devtool-design.md)

**Execution:** Implemented in-place at the user's request, without commits.
Final verification: 56 focused tests, devtool typecheck, Rspack build, browser
syntax check, HTTP/asset smoke checks, and fixture-driven browser flows.
All four final-review findings were reproduced and fixed with regression checks.
Real destructive database/API integration was deliberately not executed.

## Global Constraints

- "Standalone Fastify server, using the existing dependency."
- "Mongo connections are local only; users select the database name/data source."
- "The MSSQL host is fixed, not a UI setting." Its exact value is `10.30.0.18`.
- "Refuse reset when persisted EPCs do not match the Redis snapshot."
- "No React, component library, Tailwind build, new database, or extra dependency merely to serve static files."
- "Never report that inventory was committed merely because the RFID API accepted a job."
- Use `.devtools/logo.png` and `.devtools/favicon.ico` unchanged.
- Work on Windows; use backslash paths in shell commands, noninteractive Git, and preserve unrelated dirty changes.
- Do not run live destructive resets or send real EPCs for verification.
- Do not commit unrelated changes. Commit steps below apply only when commits are authorized; otherwise retain scoped changes for review.

## Review Focus

1. Tab/settings changes during pending requests must not repopulate stale EPCs or transaction details; pin in Task 5.
2. Redis LPUSH during restoration must not void a different transaction; pin in Task 3.
3. API timeouts or non-JSON upstream responses must show the actual/unknown outcome without retry; pin in Task 2.
4. Malformed snapshots, missing ledger targets, and stale EPC ownership must refuse restoration without partial Mongo writes; pin in Task 3.
5. Cross-origin requests, malicious database names, and static traversal must not gain local database access; pin in Tasks 1 and 4.

## File map and shared contracts

Create:

- `.devtools/config.ts`: validated settings, defaults, timeouts, fixed local topology.
- `.devtools/rfid.ts`: device map, shared payload types/builder, endpoint resolution.
- `.devtools/mongo.ts`: explicitly local Mongo connection lifecycle.
- `.devtools/scan.ts`: current-month MO listing, random EPC sampling, API send.
- `.devtools/restore.ts`: extracted snapshot parsing, preflight, Mongo/MSSQL/Redis restoration.
- `.devtools/app.ts`: injectable Fastify app, internal routes, origin/token/static gates.
- `.devtools/server.ts`: env loading, listening, shutdown, production adapters.
- `.devtools/web/index.html`, `styles.css`, `app.js`: both pages and Settings.
- `.devtools/rspack.config.ts`, `tsconfig.json`: isolated build and typecheck.
- `.devtools/specs/rfid.spec.ts`, `scan.spec.ts`, `restore.spec.ts`, `app.spec.ts`.
- `.devtools/README.md`: commands, prerequisites, behavior, safety limitations.

Modify `.devtools/post-data.ts` and `.devtools/restore-tx.ts` into thin shared-helper
consumers without losing their CLI behavior; modify only needed package scripts
and add `.devtools/dist` to `.gitignore`. Do not modify backend modules or migration
helpers. Read the current files again before editing because the user has been
moving scripts and correcting imports.

Shared public types (define once in the owning file; import elsewhere):

- `StockFlow = 'inbound' | 'outbound'` in `rfid.ts`.
- `DevtoolSettings = { apiBaseUrl: string; database: string }` in `config.ts`.
- `MongoContext = { client: mongo.MongoClient; db: mongo.Db }` in `mongo.ts`,
  using the Mongo driver re-exported by Mongoose.
- `EpcSample = { flow: StockFlow; moNo: string; database: string; requested: number; actual: number; source: string; epcs: string[] }` in `scan.ts`.
- `RestorePhase = 'preflight' | 'mongo' | 'mssql' | 'redis'` in `restore.ts`.
- `RestorePreview = { id: string; flow: StockFlow; database: string; txType: 'stock_in' | 'recall' | 'stock_out'; epcCount: number; reversible: boolean; fingerprint: string; snapshotSummary: QuantitySummary; persistedSummary: QuantitySummary; issues: string[] }`.
- `QuantitySummary = Record<string, Record<string, Qty>>`; `Qty` retains the
  original script's four numeric quantity fields.
- `RestoreResult = { id: string; epcCount: number; completed: RestorePhase[]; voided: true }`.
- `RestoreError` carries `message`, HTTP `statusCode`, `id`, `completed`,
  `failedPhase`, and `outcomeUnknown` where applicable. No success-shaped fallback.

### Task 1: Local runtime foundations and shared reader payload

**Files:** Create `config.ts`, `rfid.ts`, `mongo.ts`, `rspack.config.ts`,
`tsconfig.json`, `specs/rfid.spec.ts`; modify `post-data.ts`, `package.json`,
`.gitignore` and start a minimal `README.md`.

**Interfaces:**
- `parseSettings(input: unknown): DevtoolSettings`.
- `buildReaderPayload(deviceKey: DeviceKey, epcs: readonly string[], now?: Date): ReaderPayload`.
- `readerEndpoint(baseUrl: string, flow: StockFlow): string`.
- `withMongo<T>(database: string, operation: (context: MongoContext) => Promise<T>): Promise<T>`.
- Export `DEVICES` with the original six key/serial mappings and compatible flow.
- Defaults: HTTP port `3105`, API `http://localhost:3001`, database
  `GL4_data_warehouse`, local three-port topology and replica set `rs0`.
- Timeouts: Mongo selection `5000ms`, upstream HTTP `15000ms`. HTTP body limit
  `1MiB`, with explicit 413 errors rather than silently truncating EPCs.

- [ ] **Step 1: Add focused failing tests.** Assert `GL4_101 -> ca6bd3d3`,
  `GL4_103 -> X600000000009479`; preserve every tag field and fresh timestamp
  shape from the existing payload. Assert
  `readerEndpoint('http://localhost:3001/', 'inbound') === 'http://localhost:3001/api/rfid/inbound/post-data'`.
  Cover whitespace-only/forbidden Mongo database names, embedded API credentials,
  query/fragment URLs, and unsupported schemes. Explicitly allow a LAN HTTP
  API target while never accepting a Mongo host through settings.
- [ ] **Step 2: Run** `pnpm exec jest --runInBand --runTestsByPath .devtools\specs\rfid.spec.ts`.
  Expect failure because the new exports do not exist.
- [ ] **Step 3: Implement the interfaces.** Use Zod validation and WHATWG URL;
  preserve optional URL path prefixes. Use `mongoose.mongo.MongoClient` with an
  explicitly constructed loopback URI, bounded selection time, and `finally`
  cleanup. Do not read `MONGO_URI` as a fallback. Refactor the legacy posting CLI
  to share device/payload helpers and correct its moved imports if needed.
- [ ] **Step 4: Add isolated build/typecheck scripts.** Rspack entries are
  `server`, `post-data`, and `restore-tx`, outputting `.devtools/dist/*.cjs`.
  Reuse the repository's SWC/Node-external pattern, not its migration entry.
  Add `build:devtools`, `dev:rfid`, `test:devtools`, `typecheck:devtools`.
  `dev:rfid` builds then runs the server; output cleaning must stay inside
  `.devtools/dist`. Use a no-incremental, no-emit devtool typecheck.
- [ ] **Step 5: Rerun the focused test.** Expect all reader/config cases to pass.
  Complete build verification after the server entry exists in Task 4.
- [ ] **Step 6: Commit only this task's scoped files if authorized.**

### Task 2: Current-month MO selection, random sampling, and forwarding

**Files:** Create `.devtools/scan.ts`, `.devtools/specs/scan.spec.ts`.

**Consumes:** Task 1 configuration, `StockFlow`, `ReaderPayload`, and `MongoContext`.
**Produces:**
- `listMos(context: MongoContext, now?: Date): Promise<{ yearMonth: string; mos: string[] }>`.
- `sampleEpcs(context: MongoContext, request: { flow: StockFlow; moNo: string; limit: number }, now?: Date): Promise<EpcSample>`.
- `sendEpcs(request: { settings: DevtoolSettings; flow: StockFlow; deviceKey: DeviceKey; moNo: string; epcs: string[] }, fetchImpl?: typeof fetch): Promise<{ accepted: true; upstreamStatus: number; response: unknown }>`.
- The request validator rejects unknown flow, device/flow mismatch, empty EPCs,
  duplicate send EPCs, empty MO, and non-positive/non-safe-integer limits.

- [ ] **Step 1: Add failing sampling tests.** Fix the date to December 2026;
  assert MO query `year_month: '2026-12'`, distinct sorted nonempty MO values,
  rejection of a MO absent from that month, inbound match collection, outbound
  `status: 'instock'`, deduplication before `$sample`, and actual counts `0` and
  `3` for limit `10`. Use mocked collection results; do not test randomness by
  hoping two calls differ.
- [ ] **Step 2: Add failing forwarding tests.** Assert the exact submitted list
  reaches the correct endpoint once, incompatible device never sends, 201
  returns `accepted: true`, and 429/non-JSON/timeout cases retain useful details.
  Assert each error path calls fetch at most once.
- [ ] **Step 3: Run** `pnpm exec jest --runInBand --runTestsByPath .devtools\specs\scan.spec.ts`.
  Expect missing implementation failures.
- [ ] **Step 4: Implement the three interfaces.** Query current-month audit MOs;
  validate the selected MO against the same month. Use Mongo aggregation to
  remove empty EPCs, group distinct EPCs, then `$sample`. Construct a new reader
  payload at Send time; use bounded fetch, disable redirect following so a
  target change is explicit, preserve upstream status/body, and never retry.
  Cap collected upstream response data to a documented reasonable size and
  report oversized responses as errors.
- [ ] **Step 5: Rerun Tasks 1-2 tests together.** Expect PASS; verify all payload
  fields against the existing DTO, without modifying that DTO.
- [ ] **Step 6: Commit only this task's files if authorized.**

### Task 3: Shared, guarded transaction restoration

**Files:** Create `.devtools/restore.ts`, `.devtools/specs/restore.spec.ts`;
modify `.devtools/restore-tx.ts`.

**Consumes:** `MongoContext`, `StockFlow`, root server env and existing nested
JSON convention. Reuse the original restore algorithm, not the backend's
asynchronous rollback commands.

**Produces:**
- `listTransactions(redis: Redis, flow: StockFlow): Promise<TransactionList>`;
  `TransactionList` contains parsed rows and explicit malformed-entry issues.
- `previewRestore(context: RestoreContext, request: { flow: StockFlow; id: string }): Promise<RestorePreview>`.
- `executeRestore(context: RestoreContext, request: { flow: StockFlow; id: string; fingerprint: string }): Promise<RestoreResult>`.
- `RestoreContext = MongoContext & { redis: Redis; sql: TestSqlAdapter }`.
  `TestSqlAdapter` exposes `connect(): Promise<void>`,
  `deleteReaderRecords(epcs: readonly string[], station: '101' | '103'): Promise<void>`,
  and `disconnect(): Promise<void>`. Its production implementation uses a
  dedicated `mssql.ConnectionPool`, fixed host `10.30.0.18`, and parameterized SQL.
- Fingerprint hashes selected database, flow, raw snapshot and normalized
  persisted summary; preview is advisory and execution rereads data.

- [ ] **Step 1: Add failing summary/preflight tests.** Cover stock-in,
  inbound return, recall, and outbound quantities; nested Redis JSON; missing,
  voided, malformed and unsupported snapshots; empty EPC sets; snapshot mismatch;
  absent monthly/daily/order targets; stale `last_tx` and statuses.
  Assert every refusal performs zero writes.
- [ ] **Step 2: Add failing mutation/failure tests.** Assert exact per-size
  quantity deltas and EPC state restoration for each flow; outbound with two MOs;
  Mongo transaction abort on missing update matches; no MSSQL deletion for recall
  or returned-only inbound; station `101`/`103` cleanup on the fixed host.
  Assert MSSQL failure after Mongo yields `completed: ['preflight','mongo']`,
  `failedPhase: 'mssql'`, and no Redis void. Assert Redis failure remains partial.
  Assert a second execution cannot reapply Mongo decrements.
- [ ] **Step 3: Add the Redis race test.** Simulate LPUSH between snapshot read
  and final marking. Assert only the entry with the original raw snapshot is
  replaced. A removed, changed or duplicated target produces a conflict/partial
  error, never updates another index.
- [ ] **Step 4: Run** `pnpm exec jest --runInBand --runTestsByPath .devtools\specs\restore.spec.ts`.
  Expect failures for absent service exports.
- [ ] **Step 5: Extract and harden restoration.** Keep original quantity formulas,
  collection names and test-host station rules. Reread/verify EPCs and required
  targets inside the Mongo transaction; guard updates by ownership/status and
  require expected matched counts. Reject quantity changes that would subtract
  from missing, nonnumeric or insufficient ledger counters rather than
  introducing negative/corrupt counters. Ignore zero-delta fields.
  Establish required connections before writes. Use the existing three-phase
  mutation order, explicit phase tracking, and no broad success fallbacks.
  Serialize local reset execution; preview need not acquire the execution lock.
- [ ] **Step 6: Make Redis marking atomic.** Use Lua to find the exact original
  raw entry and replace only that entry with the voided snapshot; do not trust an
  old array index. Refuse zero/multiple matches. Do not require JSON decoding
  inside Lua because the existing nested serialization is handled in TypeScript.
- [ ] **Step 7: Convert the restore CLI to a thin wrapper.** Preserve `--tx`,
  choose the database from `MONGO_DB_NAME` or the documented local default,
  search the two keys for the transaction, call preview then execute, print
  partial phases on failure, and close resources. Importing the service must
  have no CLI effects. Set a nonzero exit code for failure, not inside helpers.
- [ ] **Step 8: Run Tasks 1-3 tests together.** Expect PASS; do not connect to
  live Redis/MSSQL/Mongo from unit tests.
- [ ] **Step 9: Commit only this task's scoped files if authorized.**

### Task 4: Same-origin internal API, safe assets, and runnable process

**Files:** Create `.devtools/app.ts`, `.devtools/server.ts`,
`.devtools/specs/app.spec.ts`; finish runtime scripts/config from Task 1.

**Consumes:** Task 1-3 services and types.
**Produces:** `createApp(deps: AppDependencies): FastifyInstance`, with typed
injectable scan/restore operations for `app.inject()` tests. Server adapters use
`withMongo` and env-backed Redis/MSSQL. Do not create real connections on import.

Routes (JSON operations use POST to keep validated settings out of query text):

| Route | Request / response |
|---|---|
| `GET /devtool/bootstrap` | session token, defaults, devices; no secrets |
| `POST /devtool/mos` | `{ settings }` -> `{ yearMonth, mos }` |
| `POST /devtool/sample` | `{ settings, flow, moNo, limit }` -> `EpcSample` |
| `POST /devtool/send` | Task 2 send request -> upstream acknowledgment |
| `POST /devtool/transactions` | `{ settings, flow }` -> `TransactionList` |
| `POST /devtool/restore/preview` | `{ settings, flow, id }` -> `RestorePreview` |
| `POST /devtool/restore/execute` | `{ settings, flow, id, fingerprint }` -> `RestoreResult` |

All operations except bootstrap require `X-Devtool-Token`; create the token
randomly per server process. Reject unknown Host, foreign Origin/Sec-Fetch-Site,
and invalid token before service invocation. Allowed origins use only actual
localhost/127.0.0.1 listener port. No permissive CORS.

- [ ] **Step 1: Add failing API tests.** Inject stubs and assert each route calls
  the correct service with validated context, proper 400/404/409/upstream errors,
  413 on oversized requests, partial reset details, and no leaked credentials.
  Pin foreign-origin and wrong-host rejection, missing token rejection, safe
  bootstrap, and no invocation of data services when access checks fail.
- [ ] **Step 2: Add failing static tests.** Root and explicit web/logo/favicon
  routes return proper MIME types. Reject `.env`, scripts, encoded traversal and
  arbitrary paths; favicon is `image/x-icon` or another correct ICO MIME type.
- [ ] **Step 3: Run** `pnpm exec jest --runInBand --runTestsByPath .devtools\specs\app.spec.ts`.
  Expect failures for absent app creation.
- [ ] **Step 4: Implement app and process entry.** Serve an explicit asset map
  using Node fs, no static-serving plugin. Resolve source web/assets independently
  of the process working directory. Load root env only in entries. Bind
  `127.0.0.1:3105` by default, optionally validate `DEVTOOLS_PORT`. Provide clear
  missing-env/connection failures only for operations needing those resources.
  Support shutdown without leaving Redis/pools open. Do not log passwords or
  URLs with credentials. Return `Cache-Control: no-store` for internal responses.
- [ ] **Step 5: Verify** `pnpm test:devtools`,
  `pnpm typecheck:devtools`, and `pnpm build:devtools`.
  Expected: focused suite PASS, typecheck exit 0, all three CJS entry bundles
  exist. Do not regenerate the backend's incremental typecheck cache.
- [ ] **Step 6: Commit only this task's scoped files if authorized.**

### Task 5: Approved browser UI, branding, and end-to-end verification

**Files:** Create `.devtools/web/index.html`, `styles.css`, `app.js`;
finish `.devtools/README.md`. Preserve the two supplied image files.

**Consumes:** Task 4 route contract; token from bootstrap.
**Produces:** Working two-page UI at the root URL and documented CLI commands.

- [ ] **Step 1: Implement the accepted layout.** Use the session mockup
  `C:\Users\Administrator\.copilot\session-state\3458a6d0-3e29-4d42-84b9-9fc526a7d984\files\rfid-mockup\content\rfid-branded-layout.html`
  as visual reference only; remove fake data, mock callbacks and prototype-only
  labels. Split HTML/CSS/JS by responsibility. Use the real logo/favicon routes,
  Vietnamese labels, keyboard focus, responsive tables and visible errors.
- [ ] **Step 2: Wire Settings and scan.** Validate/load/save nonsecret settings;
  show read-only local topology, source, current month, resolved API destination
  and environment-alignment reminder. Implement library-free searchable MO
  selection, compatible devices, limit, Fetch and Send. Keep list/count visible
  even at zero. Use request-generation counters/AbortController to discard stale
  responses; reset the sample on every context change. Send the displayed list
  once and show upstream acceptance rather than completed inventory.
- [ ] **Step 3: Wire reset.** Render both Redis tabs with IDs, time, type,
  MO/PO, snapshot quantities, voided and unverified status. Show malformed-entry
  issues. Fetch/inspect preflight on demand; show mismatch details and no confirm
  action when inconsistent. Confirmation names database, Redis environment and
  MSSQL test host. Execute with fingerprint, disable conflicting actions and
  show phase-specific partial errors without automatic retry.
- [ ] **Step 4: Browser-test with controlled route fixtures.** Use browser
  request interception/fixtures, not live writes. Assert the initial list shows
  zero; requesting 100 but returning 8 displays/sends exactly 8; switching flow
  removes old EPCs; a delayed old-MO response cannot refill them. Test settings
  persistence, no-results and connection-error states, disabled double-send,
  inbound/outbound devices, and that accepted API jobs are not labeled committed.
  Test reset preview mismatch/voided states, confirmation payload/fingerprint,
  full success and partial-MSSQL error rendering. Verify real logo and favicon
  responses and narrow viewport overflow. Do not leave fixture interception
  active in the user's browser when handing over.
- [ ] **Step 5: Complete the README.** Document `pnpm dev:rfid`, focused test,
  typecheck and build commands; bundled CLI usage; root env variable names
  (`REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `REDIS_DB`, `DB_USERNAME`,
  `DB_PASSWORD`, optional MSSQL port/certificate/timeouts); local replica set
  requirements, defaults, EPC sources, API queue acknowledgments, full reset
  scope, environment alignment, no force reset and manual reconciliation after
  partial failure. Include no real credentials.
- [ ] **Step 6: Final verification.** Run `pnpm test:devtools`,
  `pnpm typecheck:devtools`, `pnpm build:devtools`; start via `pnpm dev:rfid` and
  check HTTP/bootstrap/assets respond. Record which checks use fixtures versus
  real read-only services. Inspect scoped `git diff --check` and status; confirm
  no unrelated edits, dependency changes or secrets were introduced. Stop
  self-contained test servers. Leave a user-facing server only when requested,
  using a tracked detached process and verified readiness.
- [ ] **Step 7: Request one final focused code review and address meaningful
  issues.** Review scan context consistency and destructive reset failure paths;
  rerun the smallest affected checks after changes.
- [ ] **Step 8: Commit only this task's scoped files if authorized.**

## Self-review

- Every spec area maps to Tasks 1-5, including CLI preservation, malformed
  snapshots, Redis index races, queued acknowledgment semantics, static safety,
  branding, settings persistence, responsive UI and directly related docs.
- Contracts above are shared across services/routes/UI; UI sends `database`
  inside `settings`, while results retain the sampled database explicitly.
- Review Focus items have explicit unit/API/browser checks in their owner tasks.
- No migration-runtime rewrite, backend feature change, new dependency or
  distributed-recovery subsystem is needed.
