---
"@expressive/orm": minor
"@expressive/sql": minor
"@expressive/postgres": minor
---

A loaded `many()` relation selects again when an effect or component starts reading it and nothing else is. It shows the members it has, then updates in place - rows written elsewhere join and rows no longer matching leave. Re-renders, further readers, reads outside an effect and a reader within a second of the load select nothing.
