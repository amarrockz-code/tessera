---
"@tesserajs/server": minor
---

`fromGrafana(json)` converts a Grafana dashboard (as exported, or downloaded from grafana.com) into a Tessera dashboard: panels (time series, stat, gauge, bar gauge, bar chart, pie, table, heatmap), Prometheus and SQL queries, variables, units and thresholds, with rows flattened. It returns the datasources to map (use `mapDatasources`) and a list of what it could not carry over. Also `isGrafanaDashboard` and `datasourcesOf`.
