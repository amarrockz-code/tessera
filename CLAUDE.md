# CLAUDE.md

Tessera: embeddable dashboard SDK (pnpm monorepo, TypeScript). `progress.md` is the live task list. Private development notes, if present, are in `CLAUDE.local.md` (gitignored).

This repo is public. Commit messages, docs, code, comments, test data and demo data never name the maintainer's other projects or private host apps, and never link private planning documents. Say "a pilot host app" or use generic sample data instead; keep specifics in `CLAUDE.local.md`.

## Rules that matter here

- Security model: viewers never send queries. They send a dashboard uid, panel id and variable values; the server loads the saved query. Every browser value goes through `validateVariables` (core) before `interpolateSql` (server). Don't add a path that skips either.
- SQL values are always bound parameters. Only server-computed integers (interval seconds) and allowlisted, dialect-quoted identifiers are inlined.
- SQL datasources run every query in a read-only transaction with a statement timeout and row cap. The read-only transaction is the control (MySQL: a read-only session, since DDL commits implicitly); statement checks are a convenience.
- Errors: throw `SafeQueryError` only for messages safe to show viewers. Driver errors may echo SQL or schema names and are shown to editors only.
- Browser packages (`core`, later `viz`, `element`, `react`) target ES2019 and must not import Node APIs. Server packages target node20 and ship ESM + CJS.
- `packages/app` (the standalone app) is an app, not a library: ESM only, node20, its browser UI in `src/ui` (ES2019, Lit bundled into `dist/ui`). Published as `@tesserajs/app` (0.1.1 first) and as the Docker image below. Its auth rules: no session token stored in clear (SHA-256 only), Origin check on every API POST, and every new `/api` route that changes state needs a live test.
- TypeScript stays on 6.x until tsup supports TypeScript 7's declaration output.
- No Docker locally (workspace rule): local Postgres/Redis are native installs. The one exception is the public image of the app, `packages/app/docker/Dockerfile`, which only GitHub Actions builds and pushes (`.github/workflows/docker.yml`); never build or run it on this machine.

## Commands

`pnpm check` = build, typecheck, tests, size budgets. `pnpm demo` serves the demo on :3100; `pnpm app` serves the standalone app on :3101 with the gitignored `.env.app` (database `tessera_app_dev`). Live tests need the service URLs from `.env` loaded (`set -a; . ./.env; set +a`); see README.

## Local services (no sudo, no Docker)

Postgres and Redis are the shared system installs. MySQL 8 and Prometheus are user-space installs for Tessera only, in its port block, and are not system services, so start them after a reboot:

```sh
M=~/.local/opt/mysql; LD_LIBRARY_PATH=$M/usr/lib/x86_64-linux-gnu $M/usr/sbin/mysqld --defaults-file=$M/my.cnf &   # :3106, root password in $M/root.pass
P=~/.local/opt/prometheus; $P/prometheus --config.file=$P/tessera.yml --storage.tsdb.path=$P/data --web.listen-address=127.0.0.1:3107 &
```

MySQL databases: `tessera_test` (live tests) and `tessera_demo` (seeded `orders` for the demo).
