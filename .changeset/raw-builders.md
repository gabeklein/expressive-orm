---
'@expressive/sql': minor
---

Raw SQL builders move to `db.raw`: `const { sql, all, any, list } = db.raw`. `all` and `any` join optional conditions with AND / OR, skipping empty values and rendering `TRUE` / `FALSE` when none remain; `list` renders an `IN` operand list that stays correct when empty. A fragment from another connection now throws when nested. Breaking: `db.sql` is removed - destructure `sql` from `db.raw` instead.
