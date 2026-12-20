# Lazy queries - a query as a value, a list field over it, and relations as lists

Status: steps 1-3 are on `main`, unreleased; the release PR (#135) is held as a draft until the relation steps land. Step 4 is up. Steps 5-8 are planned, not started. This file lives on `feat/scope` (#101), a plan-only branch that does not merge; the stack's PRs go to `main` without it.

## Stack

1. **Lazy object queries** (#131, merged). `Class.query(object)` returns a lazy `Type.Query` on the builder's protocol; `Type.Results` folds in; the filter type is `Type.Filter`. Offset batches. Breaking minor.
2. **Keyset paging** (#114, merged). Batches continue from the last row's order values; `more()` is the batch after the one last read; `from` as a row resumes. Numeric offset is gone. A `null` in an order column, or a composite key as order, throws. A limit of `0` is empty; `Infinity` is every match in one batch.
3. **Extend and insert** (#132, merged). Add the value's `query`, `load`, `one`, `count` and `insert` filling equalities, plus the order rule. `many()` returns one.
4. **List** (#134, on `main`, open). `list(factory)` and `Type.List` - a field holding a query's or a class's entities as an array that follows them. Merges as built.
5. **Relations as lists.** `many()` returns a `Many` - a `Type.List` of the related entities, loaded on first read, with the query's methods on it. Replaces "`many()` returns a query" from step 3 before it is released.
6. **Declared filter and order.** `many(Class, filter)` - needs sign-off.
7. **A source without a factory.** `list(Class, filter?)` - needs sign-off.
8. **App migration.** The consumer app drops its own `list` and every field that mirrors a relation.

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

### `list(() => query)` (#134)

A field on any Model, over mvc's `set(factory)`. Array-shaped, slot re-render, delete eviction, `insert` of values or an entity.

- New members go first. An entity given to `insert` is accepted as it is, whether or not it matches. Cross-list membership is deferred. `list` lives in orm.
- A falsy source leaves the field `null`, not `undefined` - mvc reads an `undefined` result as not yet available and would suspend for good.
- The factory is synchronous and may suspend. A `Type.Query` is a thenable, so one returned through a promise would resolve to its rows.
- `Class.load` reads a limit as `query` does: `0` nothing, `Infinity` or none every match.

### Relations as lists (step 5)

```ts
class Attorney extends Type {
  payments = many(CollectionPayment);
}

attorney.payments                      // Many<CollectionPayment> - no select yet
attorney.payments.length               // first read loads; suspends until then
attorney.payments.map(p => p.amount)   // entities, a plain array out
await attorney.payments.insert({ amount })   // attorney filled, joins the list

await attorney.payments.query({ date: desc() }, 20)   // rows, as any Type.Query
await attorney.payments.load()   // entities, selected now
await attorney.payments.one()
await attorney.payments.count()
```

- `Many<T, K>` extends `Type.List<T, K>` and adds `query`, `load`, `one` and `count`, each the scoped query's. It no longer extends `Type.Query`.
- One list per entity and field, for the entity's life. Reading the field returns it without a select.
- A read of `length` or an index loads it. Until loaded that read suspends, as a lazy `one()` does - an effect or component waits; outside one it throws the promise. Array methods and iteration read `length`, so they suspend too.
- `query`, `load`, `one`, `count` and `insert` never load the list. An `insert` before it is loaded adds nothing to hold - the load will select the row.
- Awaitable until loaded. `await attorney.payments` loads it and resolves the same list; once loaded it has no `then`, which is what lets it resolve to itself. Awaiting never gives rows - those come from `query()`.
- So `set(() => this.attorney.payments)` on a view waits for the load, and `set(..., true)` loads it when the view is created rather than on first read. The same field works on a `Type` and is not a column - eager there costs a select per entity loaded.
- Membership is as `list`: its own `insert` and its members' deletes. A row written elsewhere, or a member whose relation is reassigned, is not followed.
- `list(() => this.attorney.payments)` returns that same list once loaded, so pages migrate one field at a time.
- The held-array code moves out of `list.ts` to be shared; `list()` keeps its behaviour.

Checked against the built dist with a prototype: the field reads without a select, `one()` and `insert()` leave the list unloaded, an effect on the entity waits for the load and runs again on insert, `map` returns a plain array, `JSON.stringify(entity)` omits the field, awaiting resolves the loaded list with one select, and `set` over the field suspends then holds that list, lazy or eager, on a view or an entity.

### Declared filter and order (step 6) - needs sign-off

```ts
payments = many(CollectionPayment, { date: desc() });
drafts = many(Post, { draft: true });
authored = many(Post, "author", { id: asc() });
```

A `Type.Filter` after the class, or after the field name, narrows and orders the relation. It applies to the list and to every method on it. Plain values in it are filled by `insert`.

Open: where an inserted member goes. "First" matches the default newest-first order but is wrong under `{ date: desc() }` with an older date, or any `asc()`. Proposed: a new member goes where the list's order puts it when that order is one column; otherwise first.

### A source without a factory (step 7) - needs sign-off

```ts
users = list(User);
admins = list(User, { role: "admin", name: asc() });
```

For a source that reads nothing from the instance. The factory form stays for the rest.

### App migration (step 8)

Before - a page mirrors each relation to render it:

```ts
class AttorneyPage extends Route {
  attorney = set(() => Attorney.one({ arNumber: this.attorneyNumber }));
  cases = list(() => this.attorney.cases);
  files = list(() => this.attorney.files);
  events = list(() => this.attorney.events);
  payments = list(() => this.attorney.payments, { date: desc() });
  statuses = list(() => this.attorney.statuses);
  historyCases = list(() => this.attorney.cases);

  get totalPaid(){
    return this.payments.reduce((sum, item) => sum + Number(item.amount), 0);
  }
}

<HistoryCases cases={page.cases} />
await attorneyPage.payments.insert({ ...values, file: upload });
```

After - the entity is the source:

```ts
class Attorney extends Type {
  payments = many(CollectionPayment, { date: desc() });
}

class AttorneyPage extends Route {
  attorney = set(() => Attorney.one({ arNumber: this.attorneyNumber }));

  get totalPaid(){
    return this.attorney.payments.reduce((sum, item) => sum + Number(item.amount), 0);
  }
}

<HistoryCases cases={attorney.cases} />
await attorney.payments.insert({ ...values, file: upload });
```

- 17 of the app's 18 list fields mirror a relation and go; `users = list(() => User)` becomes `list(User)`.
- Server code is unchanged: `claim.claimants.one({ id: asc() })`, `.load(...)`, `.query(...)` and `.insert(...)` read as before.
- The app's own `Results` and `list` in `lib/orm.ts` are deleted.

## Later

- Relation membership: a row created elsewhere with the relation set joins a loaded list; a member reassigned leaves.
- A `Type.Query` as an mvc instruction, so a query can be a field directly.
- mvc making public the seam `def` uses to activate a field, so a value can define its own init.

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
6. `many()` holds entities, not a query. `Type.List` keeps its name; `Many` is its relation subtype.
7. `list()` stays; it is not folded into `query`.

## Public surface

| surface | kind | status |
|---|---|---|
| `Class.query(object)` returns a lazy `Type.Query<T>`; `Type.Results` folds in | breaking: lazy, not a `Promise` | #131 |
| keyset batches, `more()`, row `from`; no numeric offset | breaking: offset gone | #114 |
| `query`, `load`, `one`, `count` and `insert` on the value; `many()` returns one | new members | #132 |
| default newest-first order kept under a filter on an unlimited read | breaking: order of filtered reads without `asc()`/`desc()` | #132 |
| `list(factory)` | new export | #134 |
| `Many` extends `Type.List`, not `Type.Query` - awaiting loads and gives the list of entities, not rows; not async-iterable | changes #132 before release | step 5 |
| `many(Class, filter)` | new parameter | step 6, needs sign-off |
| `list(Class, filter?)` | new overload | step 7, needs sign-off |
