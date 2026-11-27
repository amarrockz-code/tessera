# Tessera

Embeddable dashboard SDK: a Web Component plus a server-side query router that host apps mount behind their own login. Plan: https://claude.ai/artifact/PU8gez3UNbeLsAYjtKhezg

## Packages

| Package | Status | Contents |
| --- | --- | --- |
| `@tessera/core` | Phase 1, in progress | Dashboard model + schema migrations, time ranges and intervals, variable validation, data frames. No DOM. |
| `@tessera/server` | Phase 1, in progress | `createTessera` Fetch-API handler (permissions, access lists, `/query`), plugin contract, safe SQL templating. |
| `@tessera/viz` | Phase 1, in progress | ECharts panels: time series, bar, pie, stat, table. One lazy chunk per type. |
| `@tessera/element` | Phase 1, in progress | `<tessera-dashboard>` and `<tessera-panel>` (Lit). |
| `@tessera/datasource-postgres` | Phase 1, in progress | Postgres plugin: read-only transaction, statement timeout, row cap, cancel on abort, read-only role check. |
| `@tessera/datasource-redis` | Phase 1, in progress | Redis plugin: read-command allowlist, key-prefix scope, capped scans and rows, ACL write check. |

Packages for react, editor and the MySQL and Prometheus datasources are added when their work starts (see `progress.md`).

## Demo

```sh
pnpm demo        # builds, then serves http://localhost:3100
```

`apps/demo` mounts the handler at `/tessera` with `nodeHandler` and shows two dashboards: myrooots family data (`DEMO_PG_URL`, read-only transactions) and WA-faq's BullMQ queues (`DEMO_REDIS_URL`, optional, keys under `bull:` only). Each query is logged as an `[audit]` line. The top bar switches the demo user (superadmin, viewer, not on the access list) and the host theme; `?theme=dark` also works.

## Develop

```sh
pnpm install
pnpm test        # unit tests; live Postgres tests run only when TESSERA_TEST_PG_URL is set
pnpm check       # build + typecheck + test + size budget
```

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

## Redis datasource

Queries are structured, never raw commands: `{ mode: 'command' | 'keys' | 'scan' | 'info', command, key | pattern, ... }`. Every key must start with `keyPrefix` (which may contain `$__scope`); variable values in keys may only use letters, digits, `_`, `.` and `-`. `XRANGE` reads stream entries inside the dashboard time range, so BullMQ event streams chart over time.

Read-only ACL user (`+select` is needed for a database other than 0; without it the connection silently stays on 0, which `testConnection` reports):

```
ACL SETUSER tessera on >change-me ~bull:* +@read +select +ping +client|info +acl|whoami +acl|dryrun
```

## Embedding the element

Hosts with a bundler import `@tessera/element`. Hosts without one serve the folder
`@tessera/element/browser/` and load `tessera.js` from it with `<script type="module">`; panel
types are lazy chunks next to it, so serve the whole folder.

The host owns the theme through CSS custom properties, which can point at its own tokens:
`--tessera-font`, `--tessera-text`, `--tessera-text-muted`, `--tessera-border`, `--tessera-grid`,
`--tessera-panel-bg`, `--tessera-panel-border`, `--tessera-panel-shadow`, `--tessera-radius`,
`--tessera-gap`, `--tessera-row-height`, `--tessera-good` / `-warning` / `-critical`,
`--tessera-palette-1` to `-8`. Charts re-read them when `class`, `data-theme` or `style` changes
on `<html>` or `<body>`, without refetching.

To fill empty time buckets with zeros (otherwise a line runs straight across gaps):

```sql
SELECT b.time, count(e.id) AS events
FROM generate_series(to_timestamp(floor(extract(epoch from $__timeFrom) / $__interval) * $__interval),
                     $__timeTo, make_interval(secs => $__interval)) AS b(time)
LEFT JOIN events e ON $__timeGroup(e.created_at, $__interval) = b.time AND $__timeFilter(e.created_at)
GROUP BY b.time ORDER BY b.time
```

## Use from a local host app

Until a registry is chosen, pilot apps load the built packages from this checkout at runtime
(myrooots admin: `TESSERA_DIR=../tessera`, see its `admin/tessera.ts`). A `file:` dependency would
break `pnpm install` wherever this repo isn't checked out next to the host, such as its CI and
production deploys.

Each package ships ESM and CommonJS with type declarations (NestJS hosts load CommonJS). `@tessera/core` is built to ES2019 so older bundlers can parse it.

TypeScript is pinned to 6.x: TypeScript 7 drops the JS compiler API that tsup uses to emit declarations.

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
