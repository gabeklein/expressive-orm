---
"@expressive/orm": minor
"@expressive/sql": minor
"@expressive/postgres": minor
---

`list(() => source)` - a field, on any Model, holding the entities of a `Type.Query` or a class as an array. The value is a `Type.List`: a real array for the life of the field, where a change to a member updates readers of its slot and a deleted member leaves. `insert(values)` creates through the source, a query's plain values filled, and adds the entity first; `insert(entity)` adds one as it is. The factory runs once on first read, suspending until loaded; a falsy result leaves the field `null`.
