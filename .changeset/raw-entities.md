---
'@expressive/sql': minor
---

`db.raw` splits running from building. `run` resolves the rows a statement changed - `db.raw` called as a tag is `run` too - and `get<T>` resolves its rows. `sql` now builds a fragment that doesn't run. `all`, `any` and `list` return fragments.
