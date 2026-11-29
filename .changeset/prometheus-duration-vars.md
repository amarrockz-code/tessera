---
"@tesserajs/datasource-prometheus": minor
---

A variable whose single value is a duration (`5m`, `1h30m`) can now stand outside quotes, e.g. `rate(x[$window])`, as Grafana's interval variables do. Anything else outside quotes is still refused.
