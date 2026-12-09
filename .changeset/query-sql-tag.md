---
'@expressive/orm': minor
'@expressive/sql': minor
---

Raw SQL in `Query` is a tagged template. `` where`...` `` adds a condition, groupable with `where(a, b)`; the callback's second argument as a tag is a value to select, compare against or assign, typed by `` sql<T>`...` `` and `any` otherwise. Columns render qualified and plain values as escaped literals. Breaking: `where("...")` and `fn("...")` with a string are removed - write them as tags. A comparison against a template naming another table's column joins on it, so a left join can follow a subquery. `where(limit, offset)` skips `offset` rows. Breaking: a selected column or expression reads NULL, or a missing left join, as `null` and is typed `| null` - it was `undefined`, its key absent. Entities and selected tables are unchanged.
