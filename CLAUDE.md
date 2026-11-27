# CLAUDE.md

Tessera: embeddable dashboard SDK (pnpm monorepo, TypeScript). The plan, decisions and roadmap live in the Claude doc linked from `README.md`; `progress.md` is the live task list.

## Rules that matter here

- Security model: viewers never send queries. They send a dashboard uid, panel id and variable values; the server loads the saved query. Every browser value goes through `validateVariables` (core) before `interpolateSql` (server). Don't add a path that skips either.
- SQL values are always bound parameters. Only server-computed integers (interval seconds) and allowlisted, dialect-quoted identifiers are inlined.
- SQL datasources run every query in a read-only transaction with a statement timeout and row cap. The read-only transaction is the control; statement checks are a convenience.
- Errors: throw `SafeQueryError` only for messages safe to show viewers. Driver errors may echo SQL or schema names and are shown to editors only.
- Browser packages (`core`, later `viz`, `element`, `react`) target ES2019 and must not import Node APIs. Server packages target node20 and ship ESM + CJS.
- TypeScript stays on 6.x until tsup supports TypeScript 7's declaration output.
- No Docker (workspace rule). Local Postgres/Redis are native installs.

## Commands

`pnpm check` = build, typecheck, tests, size budget. Live Postgres tests need `TESSERA_TEST_PG_URL` (see README).
