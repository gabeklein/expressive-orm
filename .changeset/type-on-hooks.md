---
"@expressive/orm": minor
---

`Class.on(handler)` takes hooks around a class's writes, beside Model's lifecycle stages.

- `insert`, `update` and `delete` hooks run before a write by id and may cancel it; a function one returns runs after. They cover the class and every class extending it, on whichever connection binds it.
- Breaking: `connection.before` and `connection.after` are removed. `db.before(Upload, { delete(row){ ... } })` becomes `Upload.on({ delete(row){ ... } })`, and `db.after(Upload, { delete: row => bucket.delete(row.path) })` becomes `Upload.on({ delete(row){ return () => bucket.delete(row.path) } })`.
