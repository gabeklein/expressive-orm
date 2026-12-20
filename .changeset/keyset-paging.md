---
"@expressive/orm": minor
"@expressive/sql": minor
"@expressive/postgres": minor
---

`query(where?, limit?, from?)` pages by keyset: each batch continues after the last row's order values, so rows inserted or deleted ahead of the reader no longer shift the batches. `Type.Query` gains `more()`, the batch after the one it last read. `from` as a row this read returned resumes after it - one sent through JSON works. Numeric offset is gone. A `null` in an order column, or a composite key as order, throws rather than fall back to offset. A limit of `0` is an empty read; `Infinity` is every match in one batch.
