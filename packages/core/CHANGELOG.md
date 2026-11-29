# @tesserajs/core

## 0.2.0

### Minor Changes

- 34b82ea: Editor API: save, delete and version dashboards (`PUT`/`DELETE /dashboards/:uid`, `/versions`), ad-hoc preview queries (`POST /query/adhoc`, `query.adhoc` only), and datasource management (`GET`/`PUT`/`DELETE /datasources`, `POST /datasources/test`) backed by a `DatasourceStore` with encrypted secrets. `TesseraConfig.datasources` is now optional; new `datasourceStore` and `plugins` options. Core adds `validateDashboard`.

## 0.1.0

### Minor Changes

- f37386a: First public release: server query router with Postgres, MySQL, Redis and Prometheus datasources; `<tessera-dashboard>` element with stat, gauge, table, time series, bar, pie and heatmap panels; React wrapper.
