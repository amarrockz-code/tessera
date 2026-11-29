# @tesserajs/element

## 0.1.1

### Patch Changes

- 7ecc1f7: Below 768px the dashboard grid uses two columns instead of 24, so a host's `--tessera-gap` no longer makes the page wider than a phone screen (23 gaps of 20px needed 460px).

## 0.1.0

### Minor Changes

- f37386a: First public release: server query router with Postgres, MySQL, Redis and Prometheus datasources; `<tessera-dashboard>` element with stat, gauge, table, time series, bar, pie and heatmap panels; React wrapper.

### Patch Changes

- Updated dependencies [f37386a]
  - @tesserajs/core@0.1.0
  - @tesserajs/viz@0.1.0
