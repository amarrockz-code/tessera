# @tesserajs/server

## 0.3.0

### Minor Changes

- 0ad8996: `fromGrafana(json)` converts a Grafana dashboard (as exported, or downloaded from grafana.com) into a Tessera dashboard: panels (time series, stat, gauge, bar gauge, bar chart, pie, table, heatmap), Prometheus and SQL queries, variables, units and thresholds, with rows flattened. It returns the datasources to map (use `mapDatasources`) and a list of what it could not carry over. Also `isGrafanaDashboard` and `datasourcesOf`.

## 0.2.0

### Minor Changes

- 93cfd7d: Dashboard editor in `<tessera-dashboard>`, loaded as a separate chunk on Edit: drag and resize panels (or use the keyboard), add, duplicate and remove them, a panel editor with a live preview through `/query/adhoc`, query forms built from the plugin's `querySchema` with SQL autocomplete, version history with restore, and conflict handling on save. Fires `tessera:saved`. Server: `GET /datasources/:id/schema` (optional plugin `schema()`; Postgres and MySQL implement it), `canSave` and `canPreview` on `GET /dashboards/:uid`, and `memoryStore(dashboards, { writable: true })` for demos and tests.
- 34b82ea: Editor API: save, delete and version dashboards (`PUT`/`DELETE /dashboards/:uid`, `/versions`), ad-hoc preview queries (`POST /query/adhoc`, `query.adhoc` only), and datasource management (`GET`/`PUT`/`DELETE /datasources`, `POST /datasources/test`) backed by a `DatasourceStore` with encrypted secrets. `TesseraConfig.datasources` is now optional; new `datasourceStore` and `plugins` options. Core adds `validateDashboard`.
- 65c9aa9: Postgres store for the editor: versioned dashboards with optimistic concurrency, datasources with secrets sealed by AES-256-GCM under rotatable key ids, and the `tessera migrate` / `rotate-keys` / `gen-key` CLI. `@tesserajs/server` adds the `WritableDashboardStore` and `DatasourceStore` contracts and `createKeyring`.
- e77a872: Editor: a variables editor (custom, query with an options preview, textbox, identifier; checked with the server's rules), a datasource admin (forms from `configSchema`, test connection, write-only secrets), and `createDashboard()` for a host's New dashboard button. The viewer bar shows textbox variables as inputs. Server: `GET /dashboards` returns `canCreate`, and a failing query variable no longer stops a dashboard from opening; its error comes back in `variableErrors`.

### Patch Changes

- Updated dependencies [34b82ea]
  - @tesserajs/core@0.2.0

## 0.1.0

### Minor Changes

- f37386a: First public release: server query router with Postgres, MySQL, Redis and Prometheus datasources; `<tessera-dashboard>` element with stat, gauge, table, time series, bar, pie and heatmap panels; React wrapper.

### Patch Changes

- Updated dependencies [f37386a]
  - @tesserajs/core@0.1.0
