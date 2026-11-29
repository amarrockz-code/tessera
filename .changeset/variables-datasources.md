---
"@tesserajs/element": minor
"@tesserajs/server": minor
---

Editor: a variables editor (custom, query with an options preview, textbox, identifier; checked with the server's rules), a datasource admin (forms from `configSchema`, test connection, write-only secrets), and `createDashboard()` for a host's New dashboard button. The viewer bar shows textbox variables as inputs. Server: `GET /dashboards` returns `canCreate`, and a failing query variable no longer stops a dashboard from opening; its error comes back in `variableErrors`.
