# @tesserajs/datasource-prometheus

## 0.2.0

### Minor Changes

- 0ad8996: A variable whose single value is a duration (`5m`, `1h30m`) can now stand outside quotes, e.g. `rate(x[$window])`, as Grafana's interval variables do. Anything else outside quotes is still refused.

### Patch Changes

- Updated dependencies [0ad8996]
  - @tesserajs/server@0.3.0

## 0.1.1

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
