# @tesserajs/element

## 0.3.0

### Minor Changes

- 413e823: `loadEditor()` loads the editor chunk, and `<tessera-datasource-admin inline>` renders as a block in the page (no Close button, themed by itself) instead of a modal, so hosts can build a Datasources page.
- d067b12: `<tessera-dashboard>` fires `tessera:vars-change` with `{ vars }` when a viewer changes a variable, so hosts can keep variable values in the URL (pass them back in with the `vars` attribute).

## 0.2.0

### Minor Changes

- 93cfd7d: Dashboard editor in `<tessera-dashboard>`, loaded as a separate chunk on Edit: drag and resize panels (or use the keyboard), add, duplicate and remove them, a panel editor with a live preview through `/query/adhoc`, query forms built from the plugin's `querySchema` with SQL autocomplete, version history with restore, and conflict handling on save. Fires `tessera:saved`. Server: `GET /datasources/:id/schema` (optional plugin `schema()`; Postgres and MySQL implement it), `canSave` and `canPreview` on `GET /dashboards/:uid`, and `memoryStore(dashboards, { writable: true })` for demos and tests.
- 93cfd7d: Built-in neomorphic light and dark themes are now the default look (soft raised panels, no borders), picked by the new `theme` attribute: `auto` (default; follows the page's dark/light class or data-theme, then the OS), `light` or `dark`. Every `--tessera-*` variable a host sets still wins. New variables: `--tessera-bg`, `--tessera-padding`, `--tessera-accent`, `--tessera-shadow-dark`, `--tessera-shadow-light`, `--tessera-raised-shadow`, `--tessera-inset-shadow`, `--tessera-control-radius`. The dashboard now paints its own background and padding; set `--tessera-bg: transparent` and `--tessera-padding: 0` for the old flush look. The React wrapper takes a `theme` prop.
- e77a872: Editor: a variables editor (custom, query with an options preview, textbox, identifier; checked with the server's rules), a datasource admin (forms from `configSchema`, test connection, write-only secrets), and `createDashboard()` for a host's New dashboard button. The viewer bar shows textbox variables as inputs. Server: `GET /dashboards` returns `canCreate`, and a failing query variable no longer stops a dashboard from opening; its error comes back in `variableErrors`.

### Patch Changes

- Updated dependencies [34b82ea]
- Updated dependencies [93cfd7d]
  - @tesserajs/core@0.2.0
  - @tesserajs/viz@0.1.1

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
