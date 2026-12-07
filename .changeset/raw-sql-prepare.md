---
'@expressive/sql': minor
'@expressive/postgres': minor
---

Connections take raw SQL as a template: `` db.sql`SELECT ... WHERE id = ${id}` `` binds each value in the dialect's placeholders, nests fragments, and runs in the current session and transaction - awaited for rows, `.run()` for the rows changed. `SQLiteConnection.prepare` also takes raw SQL text, as Postgres already does, binding a Date in the connection's `timestamps` storage.
