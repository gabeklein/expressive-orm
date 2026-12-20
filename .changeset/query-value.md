---
"@expressive/orm": minor
"@expressive/sql": minor
"@expressive/postgres": minor
---

A `Type.Query` can be narrowed: `query(more, limit?, from?)` returns a narrower query without selecting. It never reads outside the one it came from - a plain value in the outer query wins over a new one, and its other conditions apply beside it.

Breaking: a read without `asc()` / `desc()` is newest first even when it filters - before, an unlimited read with a condition came back in storage order. `Class.load(where, 0)` loads nothing, as `query` with a limit of `0` reads nothing - before, `0` meant every match; pass `Infinity` or omit the limit for that.
