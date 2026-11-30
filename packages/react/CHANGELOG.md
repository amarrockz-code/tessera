# @tesserajs/react

## 0.2.1

### Patch Changes

- Updated dependencies [413e823]
- Updated dependencies [d067b12]
  - @tesserajs/element@0.3.0

## 0.2.0

### Minor Changes

- 93cfd7d: Built-in neomorphic light and dark themes are now the default look (soft raised panels, no borders), picked by the new `theme` attribute: `auto` (default; follows the page's dark/light class or data-theme, then the OS), `light` or `dark`. Every `--tessera-*` variable a host sets still wins. New variables: `--tessera-bg`, `--tessera-padding`, `--tessera-accent`, `--tessera-shadow-dark`, `--tessera-shadow-light`, `--tessera-raised-shadow`, `--tessera-inset-shadow`, `--tessera-control-radius`. The dashboard now paints its own background and padding; set `--tessera-bg: transparent` and `--tessera-padding: 0` for the old flush look. The React wrapper takes a `theme` prop.

### Patch Changes

- Updated dependencies [93cfd7d]
- Updated dependencies [93cfd7d]
- Updated dependencies [e77a872]
  - @tesserajs/element@0.2.0

## 0.1.1

### Patch Changes

- Updated dependencies [7ecc1f7]
  - @tesserajs/element@0.1.1

## 0.1.0

### Minor Changes

- f37386a: First public release: server query router with Postgres, MySQL, Redis and Prometheus datasources; `<tessera-dashboard>` element with stat, gauge, table, time series, bar, pie and heatmap panels; React wrapper.

### Patch Changes

- Updated dependencies [f37386a]
  - @tesserajs/element@0.1.0
