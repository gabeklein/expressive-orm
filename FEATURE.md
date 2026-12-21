# Lazy reads - `where` for entities, `query` for rows, relations as lists

Status: steps 1 to 8 are on `main`, unreleased; the release PR (#135) is held as a draft. What is left is the app migration, in the app's repo, and the release. This file lives on `feat/scope` (#101), a plan-only branch that does not merge - closed now that the library steps have landed.

## The shape

```ts
const admins = User.where({ role: "admin" });   // lazy - nothing selected

await admins                             // entities; the same list, now loaded
await admins.count()                     // one COUNT, the list stays unloaded
await admins.one()
admins.where({ name: isLike("A%") })     // a narrower list
await admins.insert({ name: "Ann" })     // role filled; joins the list if loaded

User.where(true)                         // every row, on purpose
attorney.payments                        // the list of Payment.where({ attorney }), kept per entity

await User.query({ role: "admin" }, 50)  // rows and keyset paging - as on main
```

Two lazy reads, one per kind of result: `where` gives entities, `query` gives rows. A row query only reads and narrows rows; `one`, `count` and `insert` under a filter live on the list, which reaches its rows through `query()`.

## On `main`, unreleased

1. **Lazy object queries** (#131). `Class.query(object)` returns a lazy `Type.Query`; `Type.Results` folds in; the filter type is `Type.Filter`.
2. **Keyset paging** (#114). A row as `from`, no numeric offset; limit `0` empty, `Infinity` every match.
3. **Extend and insert** (#132). `query`, `load`, `one`, `count`, `insert` on the value; the order rule; `many()` returns a query. Steps 5 and 6 revise the last two before release.

`list(factory)` (#134, closed) does not ship. Its held-array code is the internals of step 4.

## Steps

Each is its own PR into `main`.

4. **`where`** (#136, merged). `Class.where(filter, limit?)` returns a `Type.List` - the lazy entity list.
5. **Relations are lists** (#137, merged). `many()` returns that list, kept per entity.
6. **Rows only** (#138, merged). `Type.Query` loses its unreleased `load`, `one`, `count`, `insert`, `more()` and outline; a contradicting `insert` rejects. `Class.load` is marked deprecated.
7. **Declared filter and order** (#139, merged). `many(Class, filter)`.
8. **Docs** (#140, merged). README and skill lead with `where`; `query` is the row read.
9. **App migration.** Not started - in the app's repo, after the release.

### `where` (step 4)

- `where(filter, limit?)`. The filter is required: `true` is every row, `{}` is accepted, `undefined` throws - a filter that failed to arrive never reads a whole table.
- The value is a real array of entities, unloaded. `await` loads it and resolves the same list; once loaded it has no `then`, which is what lets it resolve to itself. A held list awaited twice selects once; each `where()` call is a new list.
- A synchronous read of `length` or an index loads it and suspends until then, as a lazy `one()` does - an effect or component waits; elsewhere it throws the promise. Server code awaits.
- `where(more)` narrows to a new list; `query(more?, limit?, from?)` gives the scope's rows; `one` and `count` read without loading the list.
- `insert(values)` creates through the scope, plain values filled, and joins the list if it is loaded. `insert(entity)` adds one as it is. A value contradicting a filled key throws. Conditions that are not equalities are neither filled nor checked.
- It follows its members: a change updates readers of the slot, a deleted member leaves. A row written elsewhere does not join.
- No order key takes the class's newest-first default. No paging - pages are rows, on `query`.
- Methods returning an array return a plain `Array`.

Following is weak. Each member's listener holds a `WeakRef` to the list and removes itself once the list is gone, with a `FinalizationRegistry` to do so without waiting for the member's next event. The listener must not close over the list - in the prototype one shared scope was enough to pin every list.

### Relations are lists (step 5)

- `attorney.payments` is `Payment.where({ attorney })`, built once per entity. Reading the field selects nothing.
- `Many<T, K>` extends `Type.List<T, K>` and `PromiseLike` of it - an interface, since an alias resolved circularly for a class with two relations to another. It keeps `load` as a deprecated member, since relations released with it.
- `set(() => this.attorney.payments)` on a view waits for the load; `set(..., true)` loads when the view is created. On a `Type` the same field is not a column, and eager there costs a select per entity.

### Rows only (step 6)

- `Type.Query` keeps await, iteration and `query(more)`. `more()` goes - a loop pages with `for await`, anything else passes the last row as `from`. Its `load`, `one`, `count`, `insert` and `String()` outline go - unreleased, and duplicates of the list's. There is no call from a row query to a list.
- `Type.Fills` is not exported.
- A list's `insert` rejects a value contradicting a filled key. Replaces "the query wins silently".
- `Class.load` stays as released, a plain array, marked `@deprecated` towards `await Class.where(filter, limit)`.

### Declared filter and order (step 7)

```ts
payments = many(CollectionPayment, { date: desc() });
authored = many(Post, "author", { id: asc() });
```

A `Type.Filter` after the class, or after the field name, narrows and orders the relation - the list and every read through it, the deprecated `load` included. `insert` fills its plain values beside the foreign key and rejects a contradicting one. `Many`'s second parameter widens to any key, to carry the filled properties.

## Prototype

Run against the built dist, with `where` as a free function over the public API:

- Unloaded until read: `count()` and `one()` select without loading; `await` resolves the same list, and a second await resolves at once.
- Narrowing, `where(true)`, the throw without a filter, and `insert` filling a plain value all behave as above.
- A view's `set(() => where(...))` suspends, then re-renders on a member's delete and a member's change.
- Server memory: the same 500 entities read 300 times, each list discarded.

| read | listeners left on an entity | time |
|---|---|---|
| `load()` | 2 | 151 ms |
| `where`, following strongly | 302 | 224 ms |
| `where`, following weakly | 2 | 207 ms |

Strong following leaked a listener per read and 83 MB; weak following returned to the baseline after collection. Following costs about a third more time per read than `load`, near 0.4 µs per entity.

## The DX change

A page mirrored each relation to render it:

```ts
class AttorneyPage extends Route {
  attorney = set(() => Attorney.one({ arNumber: this.attorneyNumber }));
  cases = list(() => this.attorney.cases);
  payments = list(() => this.attorney.payments, { date: desc() });
  historyCases = list(() => this.attorney.cases);
  // ... files, events, statuses

  get totalPaid(){
    return this.payments.reduce((sum, item) => sum + Number(item.amount), 0);
  }
}

class ClaimPage extends Route {
  files = list(() => this.claim.files, () => ({ uploaderType: this.uploaderType }));
}

class Settings extends Route {
  users = list(() => User);
}

const [claimant] = await claim.claimants.load({ id: asc() }, 1);
```

The entity is the source:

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

class ClaimPage extends Route {
  files = set(() => this.claim.files.where({ uploaderType: this.uploaderType }));
}

class Settings extends Route {
  users = set(() => User.where(true));
}

const claimant = await claim.claimants.one({ id: asc() });
```

- 16 of the app's 18 list fields mirror a relation and go, four of them moving their order into the `many()` declaration; the other two become `set` over a `where`.
- The app's own `Results` and `list` in `lib/orm.ts` are deleted.
- Server code using `one`, `query` and `insert` on a relation is unchanged; `load` keeps working, deprecated.

## Open

- `where` needs `WeakRef` and `FinalizationRegistry` in the runtime - confirm the app's targets have both.

## Later

- Relation membership: a row created elsewhere with the relation set joins a loaded list; a member reassigned leaves.
- `where(() => filter)`, read when the list loads, and re-read when what it reads changes.
- `update` and `delete` by filter on a list and a row query, completing the contract.
- mvc making public the seam `def` uses to activate a field.

## Not in scope

- Live queries.
- Checking an inserted entity against conditions that are not equalities.
- Entity paging.

## Decided

1. `where` gives entities, `query` gives rows. `where` does not replace `query`.
2. Awaiting a list loads it and resolves the list; there is no `all()`.
3. The filter is required; `true` reads every row.
4. A contradicting `insert` throws.
5. No `list` export and no `list()` method. No `for`, `are`, `has` or `all`.
6. `count` and `one` are members of the list, and stay as statics. The row query has neither.
7. The row value is `Type.Query<T>`; the filter object is `Type.Filter<T>`.
8. No numeric offset on `query`. Resume is a row.
9. The type is `Type.List<T, K>`; `Many` is an interface extending it. `many(Class, filter)` is approved.
10. An inserted member goes where the list's order puts it when that order is one property, first otherwise.

## Public surface

| surface | kind | status |
|---|---|---|
| `Class.query(object)` returns a lazy `Type.Query<T>`; `Type.Results` folds in | breaking: lazy, not a `Promise` | #131 |
| keyset batches, row `from`; no numeric offset | breaking: offset gone | #114 |
| `query(more)` on a `Type.Query` | new member | #132 |
| default newest-first order kept under a filter | breaking: order of filtered reads | #132 |
| `Class.where(filter, limit?)` and `Type.List<T, K>` | new static, new type | #136 |
| `many()` holds a `Type.List`; `Many` extends it | breaking: a relation is an array, not an object of methods | #137 |
| `Type.Query` is rows only - no `load`, `one`, `count`, `insert`, outline; `Type.Fills` unexported | unreleased surface revised | #138 |
| a list's `insert` rejects a contradiction | unreleased behaviour revised | #138 |
| `Class.load` deprecated | deprecation | #138 |
| `many(Class, filter)` and `many(Class, key, filter)` | new overloads | #139 |
