---
"@tesserajs/server": minor
"@tesserajs/store-postgres": minor
---

Postgres store for the editor: versioned dashboards with optimistic concurrency, datasources with secrets sealed by AES-256-GCM under rotatable key ids, and the `tessera migrate` / `rotate-keys` / `gen-key` CLI. `@tesserajs/server` adds the `WritableDashboardStore` and `DatasourceStore` contracts and `createKeyring`.
