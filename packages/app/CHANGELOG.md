# @tesserajs/app

## 0.1.1

### Patch Changes

- Updated dependencies [0ad8996]
- Updated dependencies [0ad8996]
  - @tesserajs/server@0.3.0
  - @tesserajs/datasource-prometheus@0.2.0
  - @tesserajs/datasource-mysql@0.2.1
  - @tesserajs/datasource-postgres@0.2.1
  - @tesserajs/datasource-redis@0.1.2
  - @tesserajs/store-postgres@0.1.2

## 0.1.0

### Minor Changes

- First release of the standalone app: first-run setup and sign-in, users and roles (viewer, editor, admin), dashboards with folders, stars, search and settings, the drag-and-drop editor, a Datasources page, and the `tessera-app` command (serve, migrate, gen-key, rotate-keys, user). Runs as a Node service (systemd files in `deploy/`) or from the Docker image `ghcr.io/amarrockz-code/tessera-app`.
