---
"@expressive/orm": minor
---

`Class.on(handler)` takes rules for who may read and write a class through `Remote.handle`, beside its hooks and Model's lifecycle stages.

- `read` and `write` are functions called per request, returning `true`, a filter or nothing; `write` receives the operation. A filter joins reads, fills inserts with its equalities and checks them against the rest, and limits updates and deletes by id to rows inside it.
- A read or write a rule refuses rejects with a new `Remote.Error` code, `denied`.
- Breaking: `Remote.handle` serves a class only where a rule covers it. Register `Class.on({ read(){ return true }, write(){ return true } })` to keep serving a class whole.
- `Memory` no longer treats a missing or `null` conflict key as a match on upsert, as SQL doesn't.
- `Memory` rejects an insert whose id is already taken, as SQL does.
