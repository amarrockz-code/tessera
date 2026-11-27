# CLAUDE.md

Tessera: embeddable dashboard SDK (pnpm monorepo, TypeScript). The plan, decisions and roadmap live in the Claude doc linked from `README.md`; `progress.md` is the live task list.

## Rules that matter here

- Security model: viewers never send queries. They send a dashboard uid, panel id and variable values; the server loads the saved query. Every browser value goes through `validateVariables` (core) before `interpolateSql` (server). Don't add a path that skips either.
- SQL values are always bound parameters. Only server-computed integers (interval seconds) and allowlisted, dialect-quoted identifiers are inlined.
- SQL datasources run every query in a read-only transaction with a statement timeout and row cap. The read-only transaction is the control (MySQL: a read-only session, since DDL commits implicitly); statement checks are a convenience.
- Errors: throw `SafeQueryError` only for messages safe to show viewers. Driver errors may echo SQL or schema names and are shown to editors only.
- Browser packages (`core`, later `viz`, `element`, `react`) target ES2019 and must not import Node APIs. Server packages target node20 and ship ESM + CJS.
- TypeScript stays on 6.x until tsup supports TypeScript 7's declaration output.
- No Docker (workspace rule). Local Postgres/Redis are native installs.

## Commands

`pnpm check` = build, typecheck, tests, size budgets. Live tests need the service URLs from `.env` loaded (`set -a; . ./.env; set +a`); see README.

## Local services (no sudo, no Docker)

Postgres and Redis are the shared system installs. MySQL 8 and Prometheus are user-space installs for Tessera only, in its port block, and are not system services, so start them after a reboot:

```sh
M=~/.local/opt/mysql; LD_LIBRARY_PATH=$M/usr/lib/x86_64-linux-gnu $M/usr/sbin/mysqld --defaults-file=$M/my.cnf &   # :3106, root password in $M/root.pass
P=~/.local/opt/prometheus; $P/prometheus --config.file=$P/tessera.yml --storage.tsdb.path=$P/data --web.listen-address=127.0.0.1:3107 &
```

MySQL databases: `tessera_test` (live tests) and `tessera_demo` (seeded `orders` for the demo).
