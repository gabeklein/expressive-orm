# Lazy queries - a query as a value, and a list field over it

Status: in progress. Steps 1–3 are built, each in its own PR. This file lives on `feat/scope` (#101), a plan-only branch that does not merge; the stack's PRs go to `main` without it. The list step's surface still needs sign-off.

## Stack

1. **Lazy object queries** (#131, on `main`). `Class.query(object)` returns a lazy `Type.Query` on the builder's protocol; `Type.Results` folds in; the filter type is `Type.Filter`. Offset batches. Breaking minor.
2. **Keyset paging** (#114, on #131). Batches continue from the last row's order values; `more()` is the batch after the one last read; `from` as a row resumes. Numeric offset is gone. A `null` in an order column, or a composite key as order, throws. A limit of `0` is empty; `Infinity` is every match in one batch.
3. **Extend and insert** (#132, on #114). Add the value's `query`, `load`, `one`, `count` and `insert` filling equalities, plus the order rule. `many()` returns one.
4. **List.** `list(factory)` and `Type.List` - needs sign-off. Not started.

## Shape still ahead

### Extend and insert (#132)

```ts
const files = FileUploaded.query({ claim, uploaderType: "claimant" });

await files;
const pdfs = files.query({ name: isLike("%.pdf") });
await files.load();
await files.one();
await files.count();
const file = await files.insert({ name: "a.pdf", url });
```

- The class is the unscoped query. A query's methods are the class's statics, scoped.
- `query(more, limit?, from?)` merges `more` in. On a key both set, the outer query's plain value wins; any other outer condition applies beside the new one. A limit or start carries into what it returns. `load` on a query resumed after a row needs an explicit offset.
- `insert(values)` is `Class.new({ ...values, ...equalities })`. Equality keys optional. A contradicting value loses silently.
- Order: a query with no order key takes newest-first even when it has filters.
- `many()` returns one: `user.posts` is `Post.query({ author: user })`.

### `list(() => query)` - later

An mvc `def` instruction. Array-shaped, slot re-render, delete eviction, `insert` of values or an entity. Open questions stay in the list step: insert position, an entity outside the query, cross-list membership, whether `list` lives in orm or mvc.

## Not in scope

- Live queries. A list changes only through its own `insert` and its members' deletes.
- Matching on anything but equalities for `insert`.
- Lists from builder queries.

## Decided

1. Awaiting gives columns; `load()` for entities.
2. The lazy value is `Type.Query<T>`; the filter object is `Type.Filter<T>`.
3. Keyset after lazy, on `Type.Query` - not `Type.Results` on `main`.
4. No numeric offset. Resume is a row, or `more()` on a held query.
5. Values contradicting an equality: the query wins silently.

## Public surface

| surface | kind | status |
|---|---|---|
| `Class.query(object)` returns a lazy `Type.Query<T>`; `Type.Results` folds in | breaking: lazy, not a `Promise` | #131 |
| keyset batches, `more()`, row `from`; no numeric offset | breaking: offset gone | #114 |
| `query`, `load`, `one`, `count` and `insert` on the value; `many()` returns one | new members | #132 |
| default newest-first order kept under a filter on an unlimited read | breaking: order of filtered reads without `asc()`/`desc()` | #132 |
| `list(factory)` | new export | later, needs sign-off |
