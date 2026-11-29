# @tesserajs/store-postgres

PostgreSQL storage for Tessera: versioned dashboards, datasources with encrypted secrets, and the `tessera migrate` CLI.

Part of [Tessera](https://github.com/amarrockz-code/tessera), an embeddable dashboard SDK: a server-side query router you mount in your app, plus a `<tessera-dashboard>` web component that renders saved dashboards. See the main README for setup and the security model.

```sh
npm install @tesserajs/store-postgres
TESSERA_STORE_URL=postgres://tessera_store:...@localhost/app npx tessera migrate
```

Early release (0.x): the API may change between minor versions.

MIT licensed.
