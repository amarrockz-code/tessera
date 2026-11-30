# @tesserajs/datasource-postgres

## 0.2.1

### Patch Changes

- Updated dependencies [0ad8996]
  - @tesserajs/server@0.3.0

## 0.2.0

### Minor Changes

- 93cfd7d: Dashboard editor in `<tessera-dashboard>`, loaded as a separate chunk on Edit: drag and resize panels (or use the keyboard), add, duplicate and remove them, a panel editor with a live preview through `/query/adhoc`, query forms built from the plugin's `querySchema` with SQL autocomplete, version history with restore, and conflict handling on save. Fires `tessera:saved`. Server: `GET /datasources/:id/schema` (optional plugin `schema()`; Postgres and MySQL implement it), `canSave` and `canPreview` on `GET /dashboards/:uid`, and `memoryStore(dashboards, { writable: true })` for demos and tests.

### Patch Changes

- Updated dependencies [93cfd7d]
- Updated dependencies [34b82ea]
- Updated dependencies [65c9aa9]
- Updated dependencies [e77a872]
  - @tesserajs/server@0.2.0
  - @tesserajs/core@0.2.0

## 0.1.0

### Minor Changes

- f37386a: First public release: server query router with Postgres, MySQL, Redis and Prometheus datasources; `<tessera-dashboard>` element with stat, gauge, table, time series, bar, pie and heatmap panels; React wrapper.

### Patch Changes

- Updated dependencies [f37386a]
  - @tesserajs/core@0.1.0
  - @tesserajs/server@0.1.0
