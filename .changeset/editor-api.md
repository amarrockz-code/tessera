---
"@tesserajs/core": minor
"@tesserajs/server": minor
---

Editor API: save, delete and version dashboards (`PUT`/`DELETE /dashboards/:uid`, `/versions`), ad-hoc preview queries (`POST /query/adhoc`, `query.adhoc` only), and datasource management (`GET`/`PUT`/`DELETE /datasources`, `POST /datasources/test`) backed by a `DatasourceStore` with encrypted secrets. `TesseraConfig.datasources` is now optional; new `datasourceStore` and `plugins` options. Core adds `validateDashboard`.
