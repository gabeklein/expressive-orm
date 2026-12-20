---
"@expressive/orm": minor
"@expressive/sql": minor
"@expressive/postgres": minor
---

A `Type.Query` can be narrowed, read and inserted into. `query(more, limit?, from?)` returns a narrower query without selecting, `where`, `one` and `count` read it as the class's statics do, and `insert` is `Class.new` with the filter's plain values filled in - a value, an entity, an id or `equal(x)` - throwing when given a different value for one. A narrower query never reads outside the one it came from: a plain value in the outer query wins over a new one, and its other conditions apply beside it.

Breaking: a read without `asc()` / `desc()` is newest first even when it filters - before, an unlimited read with a condition came back in storage order. `Class.load(where, 0)` loads nothing, as `query` with a limit of `0` reads nothing - before, `0` meant every match; pass `Infinity` or omit the limit for that.
