---
'@expressive/sql': minor
---

`db.raw` gains optional entity helpers. `table(Type, alias)` renders an entity's table, and its properties render qualified columns. `select({ ... })` renders a selection list whose table columns read back decoded through their fields and type the rows. A selection nests in `SELECT` or `RETURNING`, or starts a statement as a tag: `` query`FROM ...` ``. `all`, `any` and `list` now return plain fragments to nest, rather than statements.
