---
"@tesserajs/element": minor
"@tesserajs/server": minor
"@tesserajs/datasource-postgres": minor
"@tesserajs/datasource-mysql": minor
---

Dashboard editor in `<tessera-dashboard>`, loaded as a separate chunk on Edit: drag and resize panels (or use the keyboard), add, duplicate and remove them, a panel editor with a live preview through `/query/adhoc`, query forms built from the plugin's `querySchema` with SQL autocomplete, version history with restore, and conflict handling on save. Fires `tessera:saved`. Server: `GET /datasources/:id/schema` (optional plugin `schema()`; Postgres and MySQL implement it), `canSave` and `canPreview` on `GET /dashboards/:uid`, and `memoryStore(dashboards, { writable: true })` for demos and tests.
