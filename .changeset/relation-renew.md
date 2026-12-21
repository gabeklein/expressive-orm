---
"@expressive/orm": minor
"@expressive/sql": minor
"@expressive/postgres": minor
---

A loaded `many()` relation selects again when an effect or component starts reading it and nothing else is. It shows the members it has, then updates in place - rows written elsewhere join and rows no longer matching leave. Re-renders, further readers and reads outside an effect select nothing.
