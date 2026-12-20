---
"@expressive/orm": minor
"@expressive/sql": minor
"@expressive/postgres": minor
---

`Class.load` is deprecated - `await Class.where(filter, limit)` resolves the same entities, as a list. It still works and resolves a plain array.
