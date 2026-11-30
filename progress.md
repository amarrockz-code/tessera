# Progress

## Phase 0: repo
- [x] pnpm monorepo, tsup builds (ESM + CJS + d.ts), vitest, size-limit, changesets {priority: high, status: done}
- [x] Verify packed packages install and import (ESM and CJS) outside the repo {priority: high, status: done}
- [x] Registry: public npm, org `tesserajs` (packages renamed to `@tesserajs/*`); CI runs `pnpm check` with native services; Changesets release workflow publishes through npm trusted publishing (OIDC) {priority: low, status: done}
- [x] Switched to trusted publishing: npm silently dropped publishes from the bypass-2FA token (left only `0.0.0-stage` placeholders) {priority: medium, status: done}

## Phase 1: viewer in a pilot host app
- [x] core: dashboard model, schemaVersion migrations, time ranges, intervals, variable validation {priority: high, status: done}
- [x] server: datasource plugin contract, SafeQueryError, SQL templating for Postgres and MySQL {priority: high, status: done}
- [x] datasource-postgres: read-only transaction, timeout, row cap, cancel, read-only role check {priority: high, status: done}
- [x] Live Postgres tests pass (tessera_test DB; .env holds the URLs) {priority: high, status: done}
- [ ] Create a real read-only Postgres role for Tessera (the user creates it on the production server) {priority: medium, status: pending}
- [x] server: Fetch-API handler with permission map, access lists, viewer stripping, /query, Origin check, per-user rate limit, error redaction {priority: high, status: done}
- [x] server: handler tests (403s, stripping, redaction, rate limit, Origin, cache isolation, cancellation) {priority: high, status: done}
- [x] server: query cache + in-flight merge keyed by resolved vars and scope; audit (`onQuery`) {priority: high, status: done}
- [x] server: adapters: `nextRoute` (Next.js App Router) and `nodeHandler` (node:http, Express, NestJS; body cap, publicOrigin) {priority: high, status: done}
- [x] datasource-redis: read command allowlist, key-prefix scope ($__scope), SCAN/row caps, ACL write check, live tests on db 15 {priority: high, status: done}
- [ ] Create a read-only Redis ACL user for Tessera (the user creates it on the production server; recipe in README) {priority: medium, status: pending}
- [x] apps/demo: second dashboard over BullMQ-style job queues (Redis), dashboard picker {priority: medium, status: done}
- [x] datasource-mysql: read-only session (DDL-proof), max_execution_time + backstop, row cap, KILL QUERY on abort, SELECT-only grant check, live tests {priority: medium, status: done}
- [x] datasource-prometheus: range/instant/labelValues, context-aware escaping, max range/min step/max series, gap nulls, live tests {priority: medium, status: done}
- [x] viz: time series, bar, pie, stat, table; one lazy chunk each; theme from CSS variables {priority: high, status: done}
- [x] viz: gauge (SVG, no ECharts) and heatmap (long or per-series layout) panels; time series colours across frames {priority: low, status: done}
- [x] Bundle budgets enforced in `pnpm size` (scripts/bundle-budget.mjs): element 12 KB, no-ECharts panels 15 KB, line+bar 204 KB gz {priority: medium, status: done}
- [x] Bundle target for line+bar: accept ~200 KB gz (decided 2026-11-29). 150 KB is not reachable with ECharts, whose shared core alone is ~165 KB gz; limits stay in scripts/bundle-budget.mjs {priority: medium, status: done}
- [x] element: tessera-dashboard / tessera-panel (24-col grid, lazy panels, variables, time picker, re-theme without refetch) {priority: high, status: done}
- [x] apps/demo: local host on :3100 over sample data (`pnpm demo`) {priority: high, status: done}
- [x] react: `<TesseraDashboard>` for React 18/19, server-render safe ("use client", lazy element import) {priority: medium, status: done}
- [x] Pilot host app (private): an admin Dashboards tab via `nodeHandler`, host theme mapped onto --tessera-* {priority: high, status: done}
- [ ] Pilot host app in production (details in the local notes) {priority: medium, status: pending}
- [x] element: multi-value variables as a checkbox dropdown (applies on close, search over 8 options); grid reflows below 767px of its own width (container query); compact pie legend {priority: high, status: done}
- [x] element: browser tests in Chromium via playwright-core (dropdown, search, apply-once, reflow by own width) {priority: medium, status: done}
- [x] element: standalone browser build (`@tesserajs/element/browser/tessera.js`) for hosts with no build step {priority: high, status: done}
- [x] SQL: `$__timeFrom` / `$__timeTo` macros (typed bound timestamps) for gap-filled time series {priority: medium, status: done}
- [x] Security: cross-tenant end-to-end test through the real handler on live Postgres, MySQL, Redis and Prometheus (scope from user only, cache/in-flight isolation, injection as data, unscoped users refused) {priority: high, status: done}
- [x] apps/demo: MySQL shop and Prometheus self-monitoring dashboards; local MySQL on :3106 and Prometheus on :3107 (user-space installs under ~/.local/opt) {priority: medium, status: done}

## Phase 2: editor
- [x] server: dashboard CRUD, versions, /query/adhoc, datasource CRUD (`validateDashboard` in core; routes tested in-memory and end to end on live Postgres) {priority: medium, status: done}
- [ ] Other processes keep a stale connection after a datasource edit; reconnect on `updatedAt` change if multi-process hosts need it {priority: low, status: pending}
- [x] element: neomorphic light and dark themes as the default look (`theme` attribute: auto/light/dark; every `--tessera-*` variable still overrides; `THEMES` in element/src/theme.ts for more). Viewer budget 12.1 → 14.9 KB gz: themes ~1.5 KB, Lit now a chunk shared with the lazy editor ~1 KB {priority: high, status: done}
- [x] editor: edit mode on `<tessera-dashboard>` (lazy chunk, 12.6 KB gz): drag/resize with push-down and gravity, keyboard move/resize, add/duplicate/remove, save with 409 handling (load theirs / save over), history and restore; browser-tested {priority: high, status: done}
- [x] editor: panel editor (type, title, per-type options + JSON) with live preview through /query/adhoc; unchanged queries preview as saved, no query.adhoc shows a save-to-see note {priority: high, status: done}
- [x] editor: query forms from plugin querySchema (oneOf variants, enums, booleans, numbers, lists, JSON fallback); SQL autocomplete of tables/columns/aliases/keywords/$variables/macros via `GET /datasources/:id/schema` (plugin `schema()`, Postgres + MySQL) {priority: medium, status: done}
- [ ] editor: PromQL autocomplete (metric and label names from the Prometheus API) {priority: low, status: pending}
- [ ] editor: undo/redo in edit mode {priority: low, status: pending}
- [x] editor: variables editor (custom, query with options preview, textbox, identifier; checked with validateDashboard's rules); textbox variables shown in the viewer bar; a failing query variable no longer stops a dashboard opening (`variableErrors`) {priority: medium, status: done}
- [x] editor: datasource admin (editor chunk now ~21 KB gz, budget 40 KB with the viewer; viewer 15.4 KB) (list, add/edit from configSchema, secrets write-only, test connection, delete with in-use check; config datasources read-only) {priority: medium, status: done}
- [x] demo: Postgres store (`DEMO_STORE_URL`, tessera_dev), editor role (dashboard.edit + query.adhoc), New dashboard via `createDashboard` + `canCreate`; browser-tested {priority: medium, status: done}
- [x] Editor piloted in the private host app: a role with dashboard.edit + query.adhoc (not superadmin) builds a dashboard with a query variable and a panel without JSON, saved in postgresStore {priority: medium, status: done}
- [ ] editor: dashboard settings without JSON inside the element (access list / viewers, default time range, delete). The standalone app has them in its own Settings dialog (Phase 4 step 6); embedding hosts still edit JSON {priority: low, status: pending}
- [ ] editor: renaming a variable could offer to rewrite `$old` in the dashboard's queries {priority: low, status: pending}
- [x] server: Postgres store + `tessera migrate`, secret encryption with key ids (`@tesserajs/store-postgres`; `WritableDashboardStore`/`DatasourceStore` contracts and `createKeyring` in server; live tests in throwaway schemas) {priority: high, status: done}
- [x] Publish `@tesserajs/store-postgres` once by hand (0.1.0, done 2026-11-29; it has `workspace:*` deps, so 0.1.1 comes from the workflow) {priority: medium, status: done}
- [x] store-postgres trusted publishing set up on npmjs.com; 0.1.1 published by the workflow {priority: high, status: done}
- [ ] `npm deprecate @tesserajs/store-postgres@0.1.0 "Broken dependencies; use 0.1.1 or later"` (needs the user's npm sign-in) {priority: medium, status: pending}

## Phase 4: standalone app (`packages/app`, `@tesserajs/app`; started 2026-11-30, ahead of Phase 3 pilots; 0.1.1 released 2026-11-30)
Decisions: one package with a `tessera-app` CLI on :3101 (demo keeps :3100); Postgres only, in the store's schema; email + password first, OIDC later; one organisation per install; Lit UI in the element's neomorphic themes. The package stays `private` until step 9.
- [x] Step 1, skeleton: `createApp` (Fetch-style handler) + `serve` (node:http) + `tessera-app serve [--env-file]`; config from env (TESSERA_STORE_URL, TESSERA_SECRET_KEYS, TESSERA_PUBLIC_ORIGIN, PORT, HOST); store and app migrations on start (`app_migrations` beside store-postgres' `schema_migrations`); `/api/health`; security headers (CSP, nosniff, frame-ancestors none); local `pnpm app` uses gitignored `.env.app` → `tessera_app_dev` {priority: high, status: done}
- [x] Step 2, setup and sign-in: first admin only with a one-time setup code printed in the log (advisory lock, one winner); scrypt passwords; HttpOnly SameSite=Lax cookie sessions, only the token's SHA-256 stored, 14-day sliding expiry, hourly sweep; 10 failed sign-ins per email per 15 min → 429; same answer for unknown email and wrong password; password change signs out other sessions; Origin check on API POSTs; roles viewer/editor/admin mapped onto Tessera permissions; UI: setup, sign-in, profile/password, light/dark switch. Live tests (10) + Chromium test {priority: high, status: done}
- [x] Step 3, users and roles: admin Users page (add with a generated or typed password, change role, reset password, disable/enable); disabling or a reset ends that user's sessions; an admin can't demote or disable themselves, so one admin always remains; `/api/people` lists active users for access lists {priority: high, status: done}
- [x] Step 4, app layout: header (search, theme, account, sign out), side menu (Dashboards, Users for admins, Your account; a Menu button below 800px), client-side routing; `/d/<uid>` hosts `<tessera-dashboard>` loaded as a lazy chunk; time range (`from`, `to`) and variables (`vars`, JSON) kept in the URL through the element's new `tessera:vars-change` event. Budgets: first load 14.6 KB gz, dashboard page 19.2 KB without panels, users page 17.0 KB {priority: high, status: done}
- [x] Step 5, home page: starred, recently viewed (20 kept per user), folders (create, rename, delete when empty), General, search by title (`?q=`); stars and recents per user; app tables (migration 2) reference store-postgres' dashboards, so they go when a dashboard is deleted. Which dashboards a user sees is still Tessera's access check {priority: medium, status: done}
- [x] Step 6, dashboard settings without JSON: title, folder, default time range, who can view (viewer role and named people; group entries kept), delete with confirmation; saves with the loaded version so a concurrent edit is refused; Export JSON on the page, Import JSON on the home page (a copy when the uid exists) {priority: medium, status: done}
- [x] Step 7, Datasources page (admins): the element's datasource admin inline (new `inline` mode that applies the theme itself, and `loadEditor()` to load the editor chunk); without TESSERA_SECRET_KEYS the page explains how to set it {priority: medium, status: done}
- [x] Step 8, production: `tessera-app migrate | gen-key | rotate-keys | user list|create|reset-password|set-role` (passwords never as arguments: printed once or read with --password-stdin; reset/set-role re-enable the account), hardened systemd unit, env file and nginx examples in `packages/app/deploy`, install/backup/upgrade guide in `packages/app/README.md`; packed tarball installs with plain npm and serves. The running server stops offering setup once a user exists {priority: medium, status: done}
- [x] Step 9, release (2026-11-30): `@tesserajs/app` 0.1.1 on npm (first publish by hand, with server 0.3.0, element 0.3.0 and the rest from the Version Packages release); Docker image `ghcr.io/amarrockz-code/tessera-app` (`0.1.1`, `0.1`, `latest`; amd64 + arm64) built from the npm package by `.github/workflows/docker.yml` and public; quick start in the root README. 0.1.0 was never published: it would have depended on server 0.2.0, which has no Grafana import {priority: medium, status: done}
- [ ] Trusted publisher for `@tesserajs/app` on npmjs.com (`npm trust` answered 400 right after the first publish; retry, or add it in the package settings). Until then a CI release of the app fails with ENEEDAUTH {priority: high, status: pending}
- [ ] Docker workflow: the docker/* actions target Node 20, which runners are retiring; move to their next majors when out {priority: low, status: pending}
- [x] Docker image for the app (an exception to the no-Docker rule, for public users who prefer it): built and pushed only by GitHub Actions, amd64 + arm64, non-root, health check, smoke-tested before push; never built locally {priority: medium, status: done}
- [ ] Folder-level sharing (viewers per folder, applied through the access check), instead of per dashboard only {priority: low, status: pending}
- [x] Import: one dialog for templates, Tessera and Grafana files and grafana.com ids; choose datasources (pre-picked when one fits), title and folder; saves through the Tessera API. `fromGrafana` in @tesserajs/server (panels, Prometheus/SQL queries with macro and quoting rewrites, variables incl. query_result+regex, units, thresholds, rows flattened, warnings for the rest); checked on grafana.com 1860, 3662, 405, 763, 7362, 9628, 11074, 12708 (3662 renders on local Prometheus). Prometheus allows single duration variables outside quotes. Five templates (Postgres, MySQL, Prometheus targets, node_exporter, Redis), every query run against local services {priority: medium, status: done}
- [ ] Import: the element's time picker shows Grafana ranges it has no preset for (e.g. now-30m) as raw text; add presets or a custom range {priority: low, status: pending}
- [ ] Later: OIDC sign-in, public read-only share links, API tokens, alerts, multiple organisations {priority: low, status: pending}
