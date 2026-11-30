# @tesserajs/store-postgres

## 0.1.2

### Patch Changes

- Updated dependencies [0ad8996]
  - @tesserajs/server@0.3.0

## 0.1.1

### Patch Changes

- 75536d8: Republish with real dependency versions: 0.1.0 was published by hand with `workspace:*` dependencies and cannot be installed.

## 0.1.0

### Minor Changes

- 65c9aa9: Postgres store for the editor: versioned dashboards with optimistic concurrency, datasources with secrets sealed by AES-256-GCM under rotatable key ids, and the `tessera migrate` / `rotate-keys` / `gen-key` CLI. `@tesserajs/server` adds the `WritableDashboardStore` and `DatasourceStore` contracts and `createKeyring`.

### Patch Changes

- Updated dependencies [93cfd7d]
- Updated dependencies [34b82ea]
- Updated dependencies [65c9aa9]
- Updated dependencies [e77a872]
  - @tesserajs/server@0.2.0
  - @tesserajs/core@0.2.0
