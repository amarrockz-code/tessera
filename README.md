# Tessera

Embeddable dashboard SDK: a Web Component plus a server-side query router that host apps mount behind their own login. The same packages also run as a standalone dashboard app (`packages/app`, in progress).

## Quick start: the dashboard app

Run Tessera as its own app, with sign-in, users, folders and the editor:

```sh
# npm, on a Linux server (Node 20+, a Postgres database)
sudo npm install -g @tesserajs/app
tessera-app serve --env-file /etc/tessera/app.env

# or Docker
docker run -d -p 127.0.0.1:3101:3101 -e TESSERA_STORE_URL=postgres://... ghcr.io/amarrockz-code/tessera-app:0.1
```

The full guide (settings, first admin, systemd, HTTPS, backups) is in [packages/app/README.md](packages/app/README.md). To put dashboards inside your own app instead, read on.

## Packages

| Package | Status | Contents |
| --- | --- | --- |
| `@tesserajs/core` | Phase 1 | Dashboard model + schema migrations, time ranges and intervals, variable validation, data frames. No DOM. |
| `@tesserajs/server` | Phase 1 | `createTessera` Fetch-API handler (permissions, access lists, `/query`), plugin contract, safe SQL templating. |
| `@tesserajs/viz` | Phase 1 | Panels: time series, bar, pie, heatmap (ECharts); stat, gauge, table (plain DOM/SVG, no ECharts). One lazy chunk per type. |
| `@tesserajs/element` | Phase 1 | `<tessera-dashboard>` and `<tessera-panel>` (Lit). |
| `@tesserajs/react` | Phase 1 | `<TesseraDashboard>` for React 18 and 19; renders on the server, upgrades in the browser. |
| `@tesserajs/datasource-postgres` | Phase 1 | Postgres plugin: read-only transaction, statement timeout, row cap, cancel on abort, read-only role check. |
| `@tesserajs/datasource-mysql` | Phase 1 | MySQL 8 plugin: read-only session, `max_execution_time`, row cap, `KILL QUERY` on abort, SELECT-only grant check. |
| `@tesserajs/datasource-redis` | Phase 1 | Redis plugin: read-command allowlist, key-prefix scope, capped scans and rows, ACL write check. |
| `@tesserajs/datasource-prometheus` | Phase 1 | Prometheus plugin: range/instant/label-values queries, escaped variables, range, step and series limits. |
| `@tesserajs/store-postgres` | Phase 2 | Dashboards with version history and stale-save refusal, datasources with encrypted secrets, `tessera migrate` CLI. |
| `@tesserajs/app` | Phase 4 | The standalone app: sign-in, users and roles, dashboards with folders, stars, search and settings, datasources. `tessera-app` CLI for serving and user admin. |

The editor (Phase 2) is done. Phase 4, the standalone app, is in progress; `progress.md` has the steps.

## Postgres store

```sh
npx tessera gen-key                       # once; keep it like any other secret
export TESSERA_STORE_URL=postgres://tessera_store:...@localhost/app
export TESSERA_SECRET_KEYS="k1:<key>"     # current key first
npx tessera migrate                       # creates schema "tessera"; --schema to change
```

```ts
import { createKeyring } from '@tesserajs/server';
import { postgresStore } from '@tesserajs/store-postgres';

const store = postgresStore({ connectionString: process.env.TESSERA_STORE_URL, keyring: createKeyring(process.env.TESSERA_SECRET_KEYS!) });
```

The store's role reads and writes the `tessera` schema only. Keep it separate from the read-only role datasources query with. `save` needs the version the editor started from (`expectedVersion`, 0 to create). A mismatch throws `VersionConflictError` instead of overwriting. Every save is kept in `dashboard_versions`.

Datasource secrets (the plugin's `secretFields`) are sealed with AES-256-GCM, bound to the datasource id and field, and tagged with the key id. To rotate keys: put the new key first (`TESSERA_SECRET_KEYS="k2:<new>,k1:<old>"`), run `npx tessera rotate-keys`, then drop `k1`.

## Demo

```sh
pnpm demo        # builds, then serves http://localhost:3100
```

`apps/demo` mounts the handler at `/tessera` with `nodeHandler` and shows a dashboard per datasource, over sample data: website visits and signups in Postgres (`DEMO_PG_URL`, read-only transactions), BullMQ-style job queues in Redis (`DEMO_REDIS_URL`, keys under `bull:` only), shop orders in MySQL (`DEMO_MYSQL_URL`) and Prometheus monitoring itself (`DEMO_PROM_URL`). All but Postgres are optional. `node apps/demo/seed.mjs` creates the Postgres tables (schema `web`) and the Redis keys; use a Redis database of its own, e.g. `redis://localhost:6379/14`. Each query is logged as an `[audit]` line. The top bar switches the demo user (superadmin, editor, viewer, not on the access list) and the host theme; `?theme=dark` also works.

With `DEMO_STORE_URL` (a Postgres database for the store, e.g. `tessera_dev`) the demo keeps dashboards in `postgresStore`, migrating on start and seeding the JSON files that are missing. With `DEMO_SECRET_KEYS` as well, superadmins can add datasources from the editor. The editor role has `dashboard.edit` and `query.adhoc` only: it can build a dashboard (New dashboard, then Edit) but not manage datasources.

## Standalone app

```sh
pnpm app         # builds, then serves http://127.0.0.1:3101 with the settings in .env.app
```

`packages/app` runs Tessera with its own sign-in, for services that have no UI to host it. It keeps everything in one Postgres schema: store-postgres' dashboards and datasources plus its own tables for users, sessions, folders, stars and recent views (`app_migrations`). Both sets of migrations run on start.

| Setting | Meaning |
| --- | --- |
| `TESSERA_STORE_URL` | Postgres URL; the role creates and writes schema `tessera` (required) |
| `TESSERA_SECRET_KEYS` | Seals datasource passwords (`id:key`, from `npx tessera gen-key`); without it, datasources can't be added |
| `TESSERA_PUBLIC_ORIGIN` | The URL people open, e.g. `https://dash.example.com`, when behind a TLS proxy (also turns on `Secure` cookies) |
| `TESSERA_SETUP_CODE` | Fixes the first-run setup code; default random |
| `TESSERA_SCHEMA`, `TESSERA_SESSION_DAYS` | Default `tessera`, 14 |
| `PORT`, `HOST` | Default 3101, 127.0.0.1 |

The local `.env.app` (gitignored) points at the `tessera_app_dev` database. On the first start with no users, the log prints a one-time setup code; the setup page asks for it before creating the first admin. Roles: `viewer` views, `editor` also builds dashboards and runs ad-hoc queries, `admin` also manages datasources.

Sign-in details: scrypt password hashes; an HttpOnly, SameSite=Lax session cookie whose SHA-256 is the only copy in the database; sessions slide to 14 days of inactivity; 10 failed sign-ins for one email lock it for 15 minutes; a password change signs out the other sessions.

What it has so far:

| Page | Who | What |
| --- | --- | --- |
| Dashboards (`/`) | everyone | Starred, recently viewed, folders and General; search by title (`?q=`). Editors also create folders and dashboards and import JSON |
| A dashboard (`/d/<uid>`) | everyone it is shared with | The viewer and editor element; the time range and variable values stay in the URL (`from`, `to`, `vars`) so a view can be bookmarked. Editors also get Settings (title, folder, default time range, who can view, delete) and Export JSON |
| Datasources (`/datasources`) | admins | Add, edit and test datasources; passwords are sealed with `TESSERA_SECRET_KEYS` |
| Users (`/users`) | admins | Add people, change roles, reset passwords, disable accounts. An admin can't demote or disable themselves |
| Your account (`/profile`) | everyone | Change password |

Who sees a dashboard is decided by Tessera's access check: editors and admins see all of them; a viewer sees those whose access list has the viewer role or names them.

To run it on a server (systemd, HTTPS proxy, terminal commands for users, backups, upgrades), see [packages/app/README.md](packages/app/README.md).

## Develop

```sh
pnpm install
pnpm test        # unit tests; live tests run for each service whose URL is set (below)
pnpm check       # build + typecheck + test + size budgets
set -a; . ./.env; set +a; pnpm check   # with the local services in .env
```

| Variable | Live tests |
| --- | --- |
| `TESSERA_TEST_PG_URL` | Postgres datasource, cross-tenant |
| `TESSERA_TEST_MYSQL_URL`, `TESSERA_TEST_MYSQL_RW_URL` | MySQL datasource (SELECT-only user, plus a writer to seed), cross-tenant |
| `TESSERA_TEST_REDIS_URL` | Redis datasource (flushes that db) and cross-tenant (flushes db 14) |
| `TESSERA_TEST_PROM_URL` | Prometheus datasource and cross-tenant; expects Prometheus to scrape itself as job `prometheus` |

`tests/cross-tenant.test.ts` sends requests through the real handler to each live datasource and checks that a tenant (`$__scope`, set from the logged-in user) only ever sees its own rows. `tests/element.browser.test.ts` drives `<tessera-dashboard>` in Chromium (`npx playwright-core install chromium` once) to check the variable dropdown and the narrow-width reflow; it needs `pnpm build` first and is skipped otherwise.

`pnpm size` also checks first-load budgets for the browser build (`scripts/bundle-budget.mjs`): about 12 KB gz for the element, 15 KB with stat/gauge/table panels, and about 195 KB once a chart panel loads ECharts.

Live Postgres tests need a read-only role, for example:

```sql
CREATE DATABASE tessera_test;
CREATE ROLE tessera_ro LOGIN PASSWORD 'change-me';
GRANT CONNECT ON DATABASE tessera_test TO tessera_ro;
```

```sh
TESSERA_TEST_PG_URL=postgres://tessera_ro:change-me@localhost:5432/tessera_test pnpm test
```

Live Redis tests run when `TESSERA_TEST_REDIS_URL` is set (e.g. `redis://localhost:6379/15`). They flush that database, so point it at an unused one.

## MySQL datasource

Same SQL templating as Postgres (`?` placeholders are rejected; values are bound through server-side prepared statements). Every connection is read-only for its whole session, not just per transaction: MySQL commits DDL implicitly, so a read-only transaction alone would let `CREATE TABLE` through. Only `SELECT`, `WITH`, `SHOW`, `DESCRIBE` and `EXPLAIN` statements run. Give it a user with SELECT only; `testConnection` fails on anything more, including `EXECUTE` (definer-rights procedures) and granted roles (whose rights `SHOW GRANTS` doesn't list):

```sql
CREATE USER 'tessera'@'%' IDENTIFIED BY 'change-me';
GRANT SELECT ON app.* TO 'tessera'@'%';
```

## Prometheus datasource

Queries: `{ expr, legendFormat?, instant? }` (a range query over the dashboard time range, or one sample at its end), or `{ labelValues: 'job', match? }` for variable options. PromQL has no bound parameters, so variables are escaped for where they appear:

| Template | Becomes |
| --- | --- |
| `{job="$job"}` | the value escaped as a string; several values need `=~` |
| `{job=~"$job"}` | each value regex-escaped, several joined as `(a\|b)`; none matches nothing |
| `{tenant="$__scope"}` | the host-set scope; `$__scope` is allowed only inside quotes |
| `$metric` (identifier variable), `topk($n, ...)` | outside quotes only metric/label names and single numbers |
| `$__interval`, `$__rate_interval`, `$__range` (`_ms`) | durations computed on the server |

The step is at least the panel interval and `minStepMs` (default 15 s), steps without samples become gaps, and ranges over `maxRangeMs` (31 days) or results over `maxSeries` (500) fail. Prometheus errors quote the query, so only editors see them. Series are named by `legendFormat` (`{{job}}`) or their labels, never the query.

## Panels

`stat` and `gauge` show the last value of the first number field (`gauge` options: `min`, `max`, `unit`, `decimals`, `thresholds: [{ value, color }]`). `heatmap` takes either one frame with an x column (time or text), a y column (text) and a value, such as hour by weekday, or a frame per series over time, such as Prometheus histogram buckets (numeric rows sort as numbers, bottom-up).

## React

```tsx
import { TesseraDashboard } from '@tesserajs/react';

<TesseraDashboard api="/api/tessera" uid="overview" timeFrom="now-7d" vars={{ region: ['eu'] }} onTimeChange={(r) => save(r)} />
```

It is a client component (`"use client"`) that renders the plain `<tessera-dashboard>` tag, so it works in Next.js server rendering, and loads the element in the browser.

## Mounting the handler

```ts
const tessera = createTessera({ basePath: '/api/tessera', datasources, store, currentUser, onQuery: audit });

// Next.js: app/api/tessera/[...path]/route.ts
export const runtime = 'nodejs';
export const { GET, POST, PUT, DELETE } = nextRoute(tessera);

// node:http / Express / NestJS
const tesseraNode = nodeHandler(tessera, { publicOrigin: 'https://admin.example.com' });
if (url.pathname.startsWith('/api/tessera/')) return tesseraNode(req, res);
```

Behind a TLS proxy, set `publicOrigin`: the Origin check compares against it. Query results are cached for 30 s per datasource, query, rounded time range, variables and scope (`cache: { ttlMs }`), and identical queries running at once share one database call.

### Editor API

With a `WritableDashboardStore` as `store` (e.g. `postgresStore`), plus `datasourceStore` and `plugins` for datasources managed in the app, the handler also serves the editor. Every write route checks the Origin like `/query`.

| Route | Permission | Does |
| --- | --- | --- |
| `PUT /dashboards/:uid` | `dashboard.edit` | Body `{ dashboard, expectedVersion, message? }`; 0 creates (201). Checked by `validateDashboard`, and every datasource it names must exist. A stale `expectedVersion` gets 409 with `currentVersion`. |
| `DELETE /dashboards/:uid` | `dashboard.edit` | Deletes the dashboard and its history. |
| `GET /dashboards/:uid/versions[/:n]` | `dashboard.edit` | Version list, newest first, or one version. Restore = PUT it back. |
| `POST /query/adhoc` | `query.adhoc` | Body `{ datasource, targets, variables?, vars?, timeRange? }`: runs an unsaved query for preview. Values still go through `validateVariables`, scope still comes from the user, the datasource's read-only controls still apply, the rate limit counts it, and results are never cached. Audited with `adhoc: true`. |
| `GET /datasources/:id/schema` | `query.adhoc` | `{ tables: [{ name, columns: [{ name, type }] }], supported }` for SQL autocomplete, from the plugin's optional `schema()` (Postgres and MySQL list what their role can read, up to 5,000 columns). |
| `GET /datasources` | `dashboard.edit`, `query.adhoc` or `datasource.manage` | Ids, types and names, plus each plugin's schemas. Managers also see config and which secrets are set, never their values. |
| `PUT /datasources/:id` | `datasource.manage` | Body `{ type, name, config, secrets? }`. Secret fields go in `secrets` (null clears, absent keeps). Datasources from `datasources` in code can't be edited. |
| `DELETE /datasources/:id` | `datasource.manage` | 409 with the dashboard uids while any dashboard uses it. |
| `POST /datasources/test` | `datasource.manage` | `{ id }` tests a datasource as configured; `{ type, config, secrets?, id? }` tests unsaved settings, filling in stored secrets. |

`GET /dashboards/:uid` also returns `canSave` (editor and a writable store) and `canPreview` (`query.adhoc`), which the element uses to offer editing and live previews. `GET /dashboards` returns `canCreate` (editor and a writable store).

An edited or deleted datasource is reconnected in the process that handled the edit. Other processes keep their old connection until they restart.

## Redis datasource

Queries are structured, never raw commands: `{ mode: 'command' | 'keys' | 'scan' | 'info', command, key | pattern, ... }`. Every key must start with `keyPrefix` (which may contain `$__scope`); variable values in keys may only use letters, digits, `_`, `.` and `-`. `XRANGE` reads stream entries inside the dashboard time range, so BullMQ event streams chart over time.

Read-only ACL user (`+select` is needed for a database other than 0; without it the connection silently stays on 0, which `testConnection` reports):

```
ACL SETUSER tessera on >change-me ~bull:* +@read +select +ping +client|info +acl|whoami +acl|dryrun
```

## Importing Grafana dashboards

`@tesserajs/server` converts Grafana dashboard JSON (an export, or a download from grafana.com) into a Tessera dashboard:

```ts
import { fromGrafana, mapDatasources } from '@tesserajs/server';

const { dashboard, datasources, warnings } = fromGrafana(grafanaJson);
// datasources: [{ key: 'DS_PROMETHEUS', type: 'prometheus', label: 'Prometheus' }, ...]
const ready = mapDatasources(dashboard, { DS_PROMETHEUS: 'prom' }); // your datasource ids
```

| Grafana | Tessera |
| --- | --- |
| Time series and graph, stat and singlestat, gauge, bar gauge, bar chart, pie chart, table, heatmap | The same panel types; bar, pie and table run Prometheus queries as instant queries |
| Prometheus queries, `legendFormat`, `$__rate_interval`, `$__interval`, `$__range` | Kept as they are |
| SQL (Postgres, MySQL): `$__timeFilter`, `$__timeGroup`, `$__timeGroupAlias`, `$__time`, `'$var'` | Rewritten: variables become bound parameters, so their quotes go |
| Variables: query (`label_values`, `query_result` with a label regex, SQL), custom, constant, interval, textbox | query, custom, textbox. Filters on other variables are dropped from variable queries |
| Units, decimals, min, max, thresholds | Kept where Tessera has the option; `percentunit` queries are scaled to % |
| Rows | Flattened, one section under the other |
| Text panels, plugin panels, transformations, overrides, ad hoc filters, panel repeats | Not carried over; each is listed in `warnings` |

The standalone app wraps this in its Import dialog, with templates and grafana.com ids (see [packages/app/README.md](packages/app/README.md#import-and-templates)).

## Embedding the element

Hosts with a bundler import `@tesserajs/element`. Hosts without one serve the folder
`@tesserajs/element/browser/` and load `tessera.js` from it with `<script type="module">`; panel
types are lazy chunks next to it, so serve the whole folder.

### Themes

The element ships two built-in themes, a soft neomorphic **light** and **dark**: panels the colour of
the page, lifted by a paired light and dark shadow, with no hard borders. `theme="auto"` (the
default) follows the page: a `dark` or `light` class or `data-theme` on `<html>` or `<body>`, else
the OS setting. `theme="light"` or `theme="dark"` fixes it. The React wrapper takes the same `theme` prop.

Every value of a theme is a fallback for a CSS custom property, so a host can override any of them
(or all, pointing them at its own tokens) on any ancestor:

| Variable | What |
|---|---|
| `--tessera-bg`, `--tessera-padding` | The dashboard's own background and padding. Set `transparent` and `0` to sit flush in the host page. |
| `--tessera-panel-bg`, `--tessera-panel-border`, `--tessera-panel-shadow`, `--tessera-radius` | Panels. |
| `--tessera-shadow-dark`, `--tessera-shadow-light` | The two shadow colours every raised or inset surface is built from. |
| `--tessera-raised-shadow`, `--tessera-inset-shadow`, `--tessera-control-radius` | Buttons and fields. |
| `--tessera-text`, `--tessera-text-muted`, `--tessera-border`, `--tessera-grid`, `--tessera-accent`, `--tessera-font` | Text, lines, the accent of focus rings and primary buttons. |
| `--tessera-gap`, `--tessera-row-height` | The grid. |
| `--tessera-good` / `-warning` / `-critical`, `--tessera-palette-1` to `-8` | Status colours and chart series. |

Charts re-read them when `class`, `data-theme` or `style` changes on `<html>` or `<body>`, without
refetching. More built-in themes are entries in `THEMES` (`packages/element/src/theme.ts`).

### Editing

Users with `dashboard.edit` see an **Edit** button when the store can save (`@tesserajs/store-postgres`,
or `memoryStore(dashboards, { writable: true })` for demos and tests). The editor is a separate chunk,
loaded on the first click, so viewers never download it. In edit mode:

- Drag a panel's header to move it and its corner to resize it; panels below make room and gaps
  close. With the keyboard, focus a panel's header: arrows move, Shift+arrows resize.
- Add, duplicate, remove and edit panels. The panel editor shows a live preview: display changes
  redraw at once, and **Run query** (Ctrl+Enter) runs the unsaved query through `/query/adhoc`.
  Users without `query.adhoc` can still arrange and save, but changed queries show results only after saving.
- Query forms come from the datasource plugin's `querySchema`. SQL fields autocomplete tables and
  columns (from `GET /datasources/:id/schema`), aliases, keywords, `$variables` and `$__` macros;
  Ctrl+Space asks for suggestions.
- **Variables** edits the dashboard's variables: custom lists, query-backed options (with a
  preview through `/query/adhoc`), text boxes with a type and pattern, and identifiers (allowed
  column or table names). They are checked with the server's rules before they apply. Renaming a
  variable does not rewrite the queries that use it.
- **Datasources** (with `datasource.manage` and a `datasourceStore`) lists, adds and edits
  datasources with a form built from each plugin's `configSchema`. **Test connection** checks
  unsaved settings. Secrets are write-only: the form says which are set and keeps them unless
  replaced or cleared. Datasources set in code are listed read-only.
- **History** lists saved versions; Restore puts one in the editor, and saving makes it a new version.
- Saving from an outdated copy is refused. The editor then offers to load the newer version or to save over it.

`<tessera-dashboard>` fires `tessera:saved` with `{ dashboard }` after a save, `tessera:time-change` with `{ from, to }` and `tessera:vars-change` with `{ vars }` (every variable's value) when a viewer changes them. To keep a view in the URL, write those back and pass them in as `time-from`, `time-to` and `vars` (JSON) when the page loads.

A host can also give datasource admins a page of their own: `await loadEditor()` (exported by `@tesserajs/element`) defines the editor elements, then `<tessera-datasource-admin api="/tessera" inline>` renders the list and form in the page instead of as a modal, in the page's light or dark theme.

For a **New dashboard** button, `GET /dashboards` returns `canCreate`, and `createDashboard` makes an empty one to open and edit:

```js
import { createDashboard } from '@tesserajs/element'; // or from the browser build's tessera.js
const d = await createDashboard('/api/tessera', { title: 'Signups', viewers: [{ role: 'admin' }] });
board.uid = d.uid;
```

Without `viewers`, only editors can see it.

If a query variable's query fails, the dashboard still opens: `GET /dashboards/:uid` returns the
variable with no options and the error in `variableErrors` (the driver message for editors, a
reference for viewers), and the bar shows it.

To fill empty time buckets with zeros (otherwise a line runs straight across gaps):

```sql
SELECT b.time, count(e.id) AS events
FROM generate_series(to_timestamp(floor(extract(epoch from $__timeFrom) / $__interval) * $__interval),
                     $__timeTo, make_interval(secs => $__interval)) AS b(time)
LEFT JOIN events e ON $__timeGroup(e.created_at, $__interval) = b.time AND $__timeFilter(e.created_at)
GROUP BY b.time ORDER BY b.time
```

## Install

The packages are published to npm under the `@tesserajs` scope:

```sh
npm install @tesserajs/server @tesserajs/datasource-postgres @tesserajs/element
```

Use `@tesserajs/react` instead of `@tesserajs/element` in a React app.

Each package ships ESM and CommonJS with type declarations (NestJS hosts load CommonJS). `@tesserajs/core` is built to ES2019 so older bundlers can parse it.

TypeScript is pinned to 6.x: TypeScript 7 drops the JS compiler API that tsup uses to emit declarations.

## Releasing

CI (`.github/workflows/ci.yml`) runs `pnpm check` on every push and pull request, with Postgres, MySQL, Redis and Prometheus running natively on the runner. Releases use [Changesets](https://github.com/changesets/changesets):

1. In the change's pull request, run `pnpm changeset`, pick the packages and the bump (patch, minor, major) and write one line for the changelog. Commit the generated `.changeset/*.md`.
2. After it merges, the Release workflow opens a "Version Packages" pull request that bumps versions and writes the changelogs.
3. Merging that pull request publishes the changed packages to npm with provenance, through npm trusted publishing: no npm token is stored. Each package trusts `.github/workflows/release.yml` (`npm trust github <package> --repo amarrockz-code/tessera --file release.yml`).

**The app (`@tesserajs/app`)** is released the same way, and each npm release of it also builds the Docker image: the Release workflow calls `.github/workflows/docker.yml`, which installs that version from npm into `packages/app/docker/Dockerfile`, smoke-tests it, and pushes `ghcr.io/amarrockz-code/tessera-app` for amd64 and arm64. To rebuild an image for a version already on npm, run the "Docker image" workflow by hand with that version.

**A new package** can't use trusted publishing for its first release, because a trusted publisher can only be added to a package that exists. Merge the "Version Packages" pull request as usual: the workflow publishes everything else and fails on the new package with `ENEEDAUTH`. Then, from an up-to-date `main`:

1. `npm login`, `pnpm install && pnpm build`.
2. Publish it once by hand with `pnpm publish --access public --no-git-checks` from its folder (plain `npm publish` keeps `workspace:*` dependencies, which nobody can install). Provenance only works in CI, and a package's `publishConfig.provenance: true` wins over `--no-provenance`, so remove that line for this one publish and restore it afterwards. Publish after its dependencies' new versions are on npm, or it may depend on versions without the features it needs.
3. Add the trusted publisher (`npm trust github ...` as above, or on npmjs.com under the package's Settings).
4. For the app, run the "Docker image" workflow by hand with that version (a hand publish doesn't trigger it). The image on ghcr.io is public.

While on 0.x, a minor bump may break the API.

## SQL templating

Queries are authored by users with `query.adhoc`; viewers only send a dashboard uid, panel id and variable values.

| Template | Becomes |
| --- | --- |
| `$__timeFilter(col)` | `col BETWEEN $1 AND $2` (bound Date parameters) |
| `$__timeGroup(col, $__interval)` or `$__timeGroup(col, 5m)` | dialect bucket expression with an integer literal |
| `$__interval` / `$__interval_ms` | bucket size as an integer literal, in seconds / ms |
| `$__timeFrom` / `$__timeTo` (or with `()`) | range bounds as typed bound parameters (`$1::timestamptz`), e.g. for `generate_series` |
| `$__scope` | host-set scope (e.g. tenant id), bound parameter |
| `$var`, `${var}` | validated values bound as parameters; multi-value expands to `$1, $2`; empty becomes `NULL` |
| identifier variable | quoted identifier from its allowlist |

Rejected: variables inside quoted strings, positional parameters (`$1`, `?`), unknown variables or macros, anything but a plain column name in macros.
