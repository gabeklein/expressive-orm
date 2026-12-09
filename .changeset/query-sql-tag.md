---
'@expressive/orm': minor
'@expressive/sql': minor
---

Raw SQL in `Query` is a tagged template. `` where`...` `` adds a condition, groupable with `where(a, b)`; the callback's second argument as a tag is a value to select, compare against or assign, typed by `` sql<T>`...` `` and `any` otherwise. Columns render qualified and plain values as escaped literals. Breaking: `where("...")` and `fn("...")` with a string are removed - write them as tags.
