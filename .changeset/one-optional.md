---
"@expressive/orm": minor
"@expressive/sql": minor
"@expressive/postgres": minor
---

`one(false)` resolves the first entity or `undefined`, without a filter - on a class, a `where` list and a `many()` relation. It is `one(undefined, false)`: `await claim.claimants.one(false)`.
