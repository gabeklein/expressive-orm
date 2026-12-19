---
"@expressive/orm": minor
"@expressive/sql": minor
"@expressive/postgres": minor
---

`Class.query(where?, limit?, offset?)` returns a lazy `Type.Scope` in place of a promise or `Type.Results`. Nothing is selected until it is awaited or iterated, and each await selects again, as a builder `Query` does. `String(query)` outlines the read.

Breaking: the value is a thenable, not a `Promise` - `instanceof Promise` no longer holds, and a call that is never awaited no longer runs. `Type.Results` is now `Type.Scope`. Iterating a query without a `limit` yields its rows as one batch.
