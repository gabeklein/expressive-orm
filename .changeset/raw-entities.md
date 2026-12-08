---
'@expressive/sql': minor
---

`db.raw` splits running from building. `run` resolves the rows a statement changed - `db.raw` called as a tag is `run` too - and `get<T>` resolves its rows. `sql` now builds a fragment that doesn't run, and `sql<T>` types it. Optional entity helpers: `table(Type, alias?)` renders an entity's table, its properties qualified columns, aliased by the class's first letter unless given one - `table(Type, { optional: true })` types its columns nullable for an outer join; `select({ ... })` is a tag running `SELECT <list> ...`, and `returning({ ... })` one running `... RETURNING <list>`, each with table columns read as their entity reads them - NULL as `null` - and typing the rows with plain values. `all`, `any` and `list` return fragments.
