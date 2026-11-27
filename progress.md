# Progress

## Phase 0: repo
- [x] pnpm monorepo, tsup builds (ESM + CJS + d.ts), vitest, size-limit, changesets {priority: high, status: done}
- [x] Verify packed packages install and import (ESM and CJS) outside the repo {priority: high, status: done}
- [ ] Choose registry and add a CI pipeline before a wider rollout {priority: low, status: pending}

## Phase 1: viewer in pilot host app admin
- [x] core: dashboard model, schemaVersion migrations, time ranges, intervals, variable validation {priority: high, status: done}
- [x] server: datasource plugin contract, SafeQueryError, SQL templating for Postgres and MySQL {priority: high, status: done}
- [x] datasource-postgres: read-only transaction, timeout, row cap, cancel, read-only role check {priority: high, status: done}
- [x] Live Postgres tests pass (tessera_test DB, dev role; .env holds the URLs) {priority: high, status: done}
- [ ] Create a real read-only Postgres role for Tessera (needs a Postgres admin login) {priority: medium, status: pending}
- [x] server: Fetch-API handler with permission map, access lists, viewer stripping, /query, Origin check, per-user rate limit, error redaction {priority: high, status: done}
- [ ] server: dashboard CRUD, versions, /query/adhoc, datasource CRUD {priority: medium, status: pending}
- [x] server: handler tests (403s, stripping, redaction, rate limit, Origin, cache isolation, cancellation) {priority: high, status: done}
- [ ] server: Postgres store + `tessera migrate`, secret encryption with key ids {priority: high, status: pending}
- [x] server: query cache + in-flight merge keyed by resolved vars and scope; audit (`onQuery`) {priority: high, status: done}
- [x] server: adapters: `nextRoute` (Next.js App Router) and `nodeHandler` (node:http, Express, NestJS; body cap, publicOrigin) {priority: high, status: done}
- [x] datasource-redis: read command allowlist, key-prefix scope ($__scope), SCAN/row caps, ACL write check, live tests on db 15 {priority: high, status: done}
- [ ] Create a read-only Redis ACL user for Tessera (local Redis has only the all-rights default user) {priority: medium, status: pending}
- [x] apps/demo: second dashboard over BullMQ-style job queues (Redis), dashboard picker {priority: medium, status: done}
- [ ] datasource-mysql: read-only transaction, MAX_EXECUTION_TIME, row cap {priority: medium, status: pending}
- [ ] datasource-prometheus: query_range client, max range/min step, label escaping {priority: medium, status: pending}
- [x] viz: time series, bar, pie, stat, table; one lazy chunk each; theme from CSS variables {priority: high, status: done}
- [ ] viz: gauge and heatmap panels {priority: low, status: pending}
- [ ] Bundle budget: line+bar first load is ~200 KB gz vs 150 KB target (ECharts core + tooltip/axisPointer/legend ~167 KB) {priority: medium, status: pending}
- [x] element: tessera-dashboard / tessera-panel (24-col grid, lazy panels, variables, time picker, re-theme without refetch) {priority: high, status: done}
- [x] apps/demo: local host on :3100 over the demo database (`pnpm demo`) {priority: high, status: done}
- [ ] react: wrapper for React 18/19 {priority: medium, status: pending}
- [x] pilot host app admin: Dashboards tab (site traffic, family overview) via `nodeHandler`, loaded from TESSERA_DIR at runtime so CI/prod deploys are unaffected; admin theme mapped onto --tessera-* {priority: high, status: done}
- [ ] pilot host app admin in production: needs a real package source (registry or vendored build) instead of TESSERA_DIR, and TESSERA_PUBLIC_ORIGIN behind nginx {priority: medium, status: pending}
- [x] element: multi-value variables as a checkbox dropdown (applies on close, search over 8 options); grid reflows below 767px of its own width (container query); compact pie legend {priority: high, status: done}
- [ ] element: DOM tests (dropdown, reflow) with a browser test runner {priority: medium, status: pending}
- [x] element: standalone browser build (`@tessera/element/browser/tessera.js`) for hosts with no build step {priority: high, status: done}
- [x] SQL: `$__timeFrom` / `$__timeTo` macros (typed bound timestamps) for gap-filled time series {priority: medium, status: done}
- [ ] Security test suite: handler, SQL and Redis tests cover most of it; still to add a cross-tenant end-to-end test over live Postgres with $__scope {priority: high, status: pending}
