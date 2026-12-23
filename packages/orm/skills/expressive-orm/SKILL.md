---
name: expressive-orm
description: Expressive ORM core (@expressive/orm) - entities as @expressive/mvc Models extending Type, field helpers, keys, relations, references and the identity map, Query, transactions and sessions, live rows, the Memory driver and the driver contract. Use when defining entities, reading or writing rows, building a Query, observing entities, testing on Memory, or writing a driver.
---

# Expressive ORM

An entity is a class extending `Type`, which extends `@expressive/mvc` `Model`. Model behaviour (observation, context, lifecycle) is in `expressive-mvc`.

`@expressive/orm` has no SQL. Apps install `@expressive/sql` (SQLite, skill `expressive-sql`) or `@expressive/postgres` (skill `expressive-postgres`); each re-exports this package. Import everything from the one package installed. Install `@expressive/orm` directly only to write a driver or run without SQL.

```bash
npm install @expressive/sql @expressive/mvc
```

## Entities

```ts
import { Type, bool, date, index, json, num, str, unique } from '@expressive/sql';

class User extends Type {
  name = str(index);
  email = str(unique);
  age = num(null);
  admin = bool({ fallback: false });
  joined = date.created();
  edited = date.updated();
  prefs = json<{ theme: string }>(null);
  token = str(null, { column: "api_token" });
}
```

Helpers: `str()` string, `num()` number, `bool()` boolean, `date()` Date. Options, any order:

- `null` - nullable, value `T | undefined`.
- `optional` - may be left out of an insert, for a column the database fills.
- `unique`, `index` - `sync` creates a missing index `<table>_<column>`, or `{ index: "name" }`.
- `{ column }` - column name; default is the property in snake case.
- `{ fallback }` - column default, also optional on insert. `now` (`sql.now` in `@expressive/sql`) is the database's current time.
- A datatype - portable, declared by orm: `str` takes `text`, `varchar`/`char` with `length`, `uuid`; `num` takes `integer` (default), `smallint`, `bigint`, `real`, `double`, `decimal`/`numeric` with `precision` and `scale`; `date` takes `timestamp` (default), `date`, `time`, with `timezone` on `timestamp` and `time`; `bool` takes `boolean`. Write it as an object - `str({ datatype: "varchar", length: 255 })` - or with `@expressive/sql`'s `sql.*` shorthand. Any other is a type error.

The field checks each write itself, on every connection: a string within `length`, an integer within its type's range, a decimal within precision and scale, a boolean, a Date (or date string, or epoch ms). `Connection.new` throws when it can't store a field's datatype.

Every helper has `.and(...presets)` - the same helper with those options first: `const money = num.and({ datatype: "decimal", precision: 10, scale: 2 })`, then `price = money(null)`. Types follow every option, preset or given; a preset helper chains `.and` again, and `.base` is the helper it presets.

`json<T>()` holds a JSON value and takes one option - `json<T>(null)` or `json<T>({ column })`. SQL stores it as text; unparseable text reads `undefined`. It types as `Field.Object<T>`.

`Insert`, `Columns` and `Compat` count a property as a column only when its value is a primitive, a `Date`, a related entity or a `Field.Object` - a child model, a form or other non-column member stays out, so `new`, `insert`, query rows and `Query` tables don't ask for or claim it. A custom helper storing an object returns `Field.Object<T>`.

`date.created()` and `date.updated()` are presets of `date`. `date.created()` is written on insert only - upserts leave it, an update giving it fails to compile and throws. It is also the class's recency order; two on one class throw. `date.updated()` is set to now on every update and upsert that doesn't give it. Any column takes `fixed` and `update`; `update` also takes a function, called once per write. A `Query` assignment still writes a fixed column.

Table is the class name in snake case; `static table` overrides. Bound as an object - `Connection.new({ User, Post })` - a class without `table` takes its key in snake case instead, which survives minification where a class name doesn't; prefer it for anything bundled. `static schema` qualifies it on `Memory` - SQLite and Postgres connections reject it. A subclass declaring no fields of its own is a view - it takes the parent's table (a parent holding only statics, such as a shared `connection`, doesn't count), `get(id)` builds it without a select from a row loaded or loading through the parent or a sibling view (never for a `subset` class), inherited `many()` resolve as on the parent, and every write or delete settles or destroys each loaded instance of the row, whichever class loaded it; a class listed in `Connection.new` is never a view, and listing one beside the class it views throws unless it sets `static table`. Unlisted (ambient binding), a fieldless subclass of a base with columns would be one - give it `static table`. `static subset = { role: "admin" }` scopes a subclass to part of a shared table: merged into inserts and every query filter. `get(id)` is scoped; `update(id)`, `delete(id)` and instance `set`/`delete` are not.

### Keys

Every entity has an incrementing integer `id`. `key` changes it:

```ts
class Account extends Type {
  id = key({ column: "account_id" });   // number, increments
}

class Image extends Type {
  id = key(sql.text, { column: "name" });   // string, required on insert
}

class Session extends Type {
  id = key(sql.uuid);   // UUIDv7 generated on insert when absent
}

class Membership extends Type {
  id = key(() => [this.account, this.role]);   // composite
  account = one(Account);
  role = str();
}
```

An integer `key` increments; another numeric type does not. `User.get(id)`, `User.update(id)` and relations follow the key's type. A composite key lists `this.<field>` reads only, runs lazily, has no column; `id` is the parts as a JSON string typed `Key<[number, string]>` (exported). `get`, `update`, `delete` take the key or the tuple. `id` matches or orders by its parts - other operators throw - and `one()` cannot relate to a composite-keyed class.

## Connect

`Connection.new(types, ...)` binds each class to a connection; awaiting it runs `sync` once when the driver has one. `await db.close()` releases it, unbinds its classes and destroys every entity loaded through it.

A class no connection binds joins the `Memory` created last, on first use, while it is open, and stays on it until it closes. Listing it in a later `new` then throws `Type User already has assigned connection.` A connection with `sync` - SQLite, Postgres - takes only the classes listed; an unlisted one rejects with `No database connection`.

`Memory` keeps rows in arrays. It runs the floor and `Query` (not raw SQL templates) and reports every write for live rows.

### Testing

One `Memory` for the suite, in a setup file; `clear()` between tests deletes every row, restarts ids and destroys loaded entities:

```ts
import { Memory } from '@expressive/orm';

export const db = Memory.new();   // every class used joins it

afterEach(() => db.clear());
```

Don't recreate it per test - classes stay on the connection they first joined.

### Persisted

`Memory.new(types, source)` loads tables on creation and saves each change - for small apps:

```ts
const db = Memory.new([User, Post], "data.json");
```

A string is a JSON file on Bun, Node 20.16+/22.3+ and Deno, an IndexedDB database in a browser; elsewhere pass a `Memory.Adapter`. Saves run a macrotask after the write - `await db.close()` before exit or the last write is lost; it throws if that save failed. One connection per store: two tabs or processes overwrite each other.

### Remote

`Remote.new(types, send)` forwards every read and write through `send` to `Remote.handle(connection, options)` on a server - over any transport:

```ts
const db = Remote.new({ User, Post }, request => api.database(request));                 // client
const host = await SQLiteConnection.new({ User, Post }, "app.db");                      // server
User.on({ read(){ return true } });
Post.on({
  read(){ return true },
  write(){ return { author: caller().user } }
});
const serve = Remote.handle(host, { expose: { User: ["name"], Post: ["author", "title"] } });
// serve(request)
```

Requests carry the class's key and field properties - `{ op, type: "Post", where: [["author", "=", 1]] }` - never table or column, so the server alone decides storage. Bind by object under the same keys on both sides; an array, or two classes sharing a table (subsets), throws. The server validates the request and runs it as the class's statics would - values checked, subset scoping every read and write (upserts included), fixed fields and keys refused on update, fields defaulting to `now` on its clock - and its hooks run. Values are plain: a relation travels as its id, objects only to `json`; at most 100 conditions and 1000 list values. Refusals are `Remote.Error` with `code` `version` (request `v` isn't 1), `malformed`, `unknown` (class or property not served), `invalid` (a value or write refused - message says which), `denied` (its rules refuse this caller) or `failed` (`Request failed.`, original as `cause` - storage details stay server-side, hook throws included); errors from `check` pass through as thrown. `expose` names the classes served and the properties each shares (read, filter, write; `id` and key parts always; a hidden field with a default is dropped quietly so the server fills it); `check(request, context)` refuses by throwing or narrows a select by pushing onto `where`. A class is served only where a rule covers it - `Class.on({ read, write })`, see Rules and hooks: none, and it is `unknown`; a read or write its rules refuse is `denied`. Reads, inserts, writes by id, relations and instance writes travel - not `count`, writes by filter, `Query`, `transaction` or live rows.

## Read and write

```ts
const gabe = await User.insert({ name: "Gabe", email: "gabe@example.com", age: 35 });

await User.where({ name: [isLike("G%"), asc()], age: [greaterThan(17), lessThan(65)] }, 10); // entities
await User.where(true);                        // every user

await User.one({ email: "gabe@example.com" }); // the entity; throws if not found
await User.one({ name: "Nobody" }, false);     // undefined if not found

await User.query({ admin: true }, 10);         // plain rows

for await (const batch of User.query({ admin: true }, 100)) batch.length; // every match, 100 per select
await User.query({ admin: true }, 100, last);                              // the 100 after a row

await User.count({ admin: true });                  // no query counts the table
await User.update(gabe.id, { age: 36 });
await User.update({ admin: false }, { age: 0 });    // resolves rows changed
await User.delete({ age: lessThan(18) });           // resolves rows deleted; empty query throws
```

Read entities with `where`, rows with `query` - the same filter, order and `limit`. `where(filter, limit?)` resolves entities in one select, as a `Type.List`; the filter is required, `true` for every row. A loaded entity settles the fetched row and is returned itself; others join the identity map. Not awaited it selects nothing - see Observe. `one(where?, expect?)` resolves one entity, as `where(where, 1)` - it takes a filter only; use `get(id)` for an id. `one(false)` is first-or-`undefined` with no filter - on a list or relation, `relation.one(false)`. Default to `where`; reach for `query` when the rows leave as data - a response, an export, a large scan. `Type.load` is deprecated for `where`.

`query` and `insert` return plain rows - frozen, decoded by property, a relation as its id. `insert` returns the stored row with `id` and defaults. `query(where?, limit?, from?)` needs only the driver's `select`, so it works on a forwarding connection; `query(callback)`, `count`, and `update` / `delete` by filter run as a `Query` and need `prepare`. For a row by id, `query({ id })`.

Operators: `equal`, `notEqual`, `greaterThan`, `greaterThanOrEqual`, `lessThan`, `lessThanOrEqual`, `isLike`, `isIn`, `notIn`, `isNull`, `notNull`, `asc` / `desc`. A plain value is `equal`, `null` is `isNull`, an array applies each. `isLike` also matches a `json()` column's text.

Unless the filter orders with `asc()` / `desc()`, `query()`, `where()` and `one()` take the newest first, filtered or not - by the class's `date.created()` column, else an incrementing `id`; with neither, reads are unordered and `one()` without a filter throws. A read with a `limit` is always totally ordered, ties broken by `id`. `undefined`, as a value or an operator's argument, drops its condition.

`query(where?, limit?, from?)` returns a `Type.Query<T>` - a lazy read, not a `Promise`; annotate a filter object as `Type.Filter<T>`. Nothing is selected until it is awaited or iterated, and each time selects again, so hold one and read it when needed; don't call it for a side effect. Awaited, up to `limit` rows; `for await`, every match in batches of `limit` (one batch without a limit, or with `Infinity`). Returned from an `async` function it resolves to its rows - return it from a plain function to keep it. Batches continue from the last row's order values, so deleting or inserting while iterating doesn't shift them. To page across requests, pass the last row back as `from` - it survives JSON. A `null` in an order column, or a composite key as order, throws rather than page. Entities don't batch; read ids by `query`, then `where({ id: isIn(ids) })`.

A `Type.Query` reads rows only: await it, iterate it, or narrow it with `q.query(more, limit?, from?)` (a new query, nothing selected; `limit` and `from` default to `q`'s). Narrowing never widens: on a property both set, `q`'s plain value wins and any other condition of `q` applies beside the new one. For entities, and for `one`, `count` and `insert` under a filter, hold a `Type.List` from `where` - see Observe.

On `Memory`, `isLike` is case-sensitive (SQLite's is ASCII case-insensitive) and `notIn([])` skips rows without a value (SQL matches every row).

```ts
await User.insert(row, { conflict: "update" });                      // upsert on the primary key
await User.insert(row, { conflict: "update", on: "email", keep: ["joined"] });
await User.insert(row, { conflict: "replace" });                     // every column; omitted ones reset
await User.insert(row, { conflict: "ignore" });                      // undefined if the row exists
```

`"update"` writes every column given minus the target, `keep` and `date.created` columns; columns with an `update` value take it. `on` takes a key or an array.

### Instances

```ts
const ann = await User.new({ name: "Ann", email: "ann@example.com" });

await ann.set({ age: 28 });   // resolves the keys that changed
await ann.delete();
```

- An instance is read-only - assigning a field throws. Write with `await entity.set(patch)`: it writes, then settles stored values in, notifying once. `null` clears a nullable column. A patch naming no column with a value - `{}`, unknown keys, only `undefined` - writes nothing, `update` columns included. Other `set` forms are Model's.
- `Type.new(values)` returns the instance at once; columns suspend until the row lands. A failed insert destroys it and rejects awaits.
- `User.update(id, ...)` / `User.delete(id)` and query writes settle into or destroy loaded instances.
- `entity.columns` is its row in the shape `insert` takes, never loading; `entity.get()` is the full snapshot.
- A protected `onDelete()` runs before `entity.delete()` removes the row; a throw cancels it. The static `delete` skips it.

## References

```ts
const user = User.get(1);   // loaded entity, or a placeholder loading it

user.get(({ name }) => console.log(name));   // runs once the row lands
await user;                                  // the entity
```

For several entities by id or filter use `where` - not `query` plus `get(id)` per row.

`Type.get(id)` is synchronous through the identity map. A placeholder's columns suspend (a read throws a promise; an effect or a React component waits). In a Model, `get(User, id)` or `this.get(User, id)` resolves the same way. `User.get()` with no id stays Model's context lookup.

## Relations

```ts
class Author extends Type {
  name = str();
  posts = many(Post, "author");
}

class Post extends Type {
  title = str();
  author = one(Author);
  editor = one(Author, null, lazy);
}

const post = await author.posts.insert({ title: "Hello", editor: author }); // the entity
const posts = await author.posts;           // the list of entities, loaded
await author.posts.query({ title: "Hello" }, 20); // rows
await author.posts.one({ title: "Hello" });
```

- `one(Other)` stores `<field>_id` and loads the related entity with its parent - with `lazy`, on first read, suspending. Related entities are shared references. A write takes an entity, an id, or an object - inserted as a new related row when it has no `id`. A filter takes the same; an object without `id` matches by its fields.
- `many(Other, key?)` - the `Type.List` of `Other` entities with the foreign key as its filter, one per entity for its life. Reading the field selects nothing; `await` it, or read it in an effect or component, to load it once. `where` / `query` / `one` / `count` narrow without loading; `insert` is `Other.new` with the key filled and adds the entity. `key` only when `Other` relates to this class more than once. Declare a relation's order or a fixed condition on it, not in each view: `many(Other, { date: desc() })` or `many(Other, key, { draft: true })` - the filter applies to the list and every read through it, and `insert` fills its plain values. Render `author.posts` directly - no view field mirroring it; `set(() => this.author.posts, true)` on a view loads it before first render. A loaded relation selects again when a reader arrives, it had none, and that reader reads `length` or a member - it shows what it has, then updates in place, so reopening a page picks up rows written elsewhere; re-renders, further readers, unobserved reads, a reader within a second of the load (a preload just before render) and one calling only `where` / `query` / `one` / `count` / `insert` select nothing, and a relation left on screen does not poll. A failed select unloads it, so readers suspend on a fresh load and get its error if that fails too. This refreshes the relation and its members only - not the entity's own fields or its `one()` targets, which a page reads again with `Type.one(filter)` (`get(id)` of a loaded entity selects nothing). A `where` list does not select again - make a new one. `load()` on a relation is deprecated. Server code that only needs a few rows uses `one`, `query` or `where(...)`, not the whole relation.

## Observe

Entities are Models - observe them as in `expressive-mvc`. Await a lazy relation through `get`:

```ts
const editor = await post.get(async ($) => $.editor);
```

For entities to show or keep, hold the `where` list - don't reload it:

```ts
const admins = await User.where({ admin: true });

class AuthorPage extends Model {
  author = set<Author>();
  drafts = set(() => Post.where({ author: this.author, draft: true }));
}
```

- `Class.where(filter, limit?)` returns a `Type.List<T>` - a real array of entities, unloaded. The filter is required: `true` is every row, a missing one throws.
- `await` loads it once and resolves the same list. Read synchronously before then, `length` or an index suspends - fine in an effect or component, a thrown promise elsewhere, so server code awaits.
- In a Model, hold it with `set(() => Class.where(...))`; the field suspends until loaded. A member's change updates readers of its slot; a deleted member leaves. `map` / `filter` return plain arrays.
- `list.one()`, `list.count()` and `list.query()` read without loading it; `list.where(more)` is a narrower list.
- `list.insert(values)` is `Class.new` with the filter's plain values filled (a value, an entity, an id, `equal(x)`; its type makes them optional when the filter is written inline) - a given value that differs rejects; operators, arrays, `null`, orders and a relation matched by an object fill nothing. It adds the entity by the list's order (one order property), else first; `list.insert(entity)` adds an existing one as it is. A failed insert changes nothing.
- It is not a live query - rows written elsewhere don't join, and filters aren't re-checked when a member changes.

## Errors

| Message | Cause |
|---|---|
| `User.name is read-only; use set().` | assigned a field |
| `User is not loaded yet.` | `set` or `delete` on a reference before its row lands |
| `User 1 was deleted.` | `set` or `delete` after the row went |
| `Missing required field: name` | insert without a required column |
| `created is fixed and can't be updated.` | an update gave a fixed column |
| `User needs a condition to write by query.` | `update({}, …)` or `delete({})` |
| `No database connection. …` | class not listed on a SQL connection, no `Memory` open when first used, or its connection closed |
| `Type User already has assigned connection.` | listed in `new` after it joined or was bound elsewhere |

## Query

`where(Class)` adds a table and returns its columns; `where(column)` a condition; the return value is the selection.

```ts
import { Query } from '@expressive/sql';

const titles = await Query(where => {
  const post = where(Post);

  where(post.author.name).equal("Gabe");
  where(post.title).asc();
  where(10);   // limit

  return { title: post.title, by: post.author.name };
});

await Query(where => {
  const user = where(User);
  where(user.age).over(30);
  where(user).update({ admin: true });   // or .delete()
});

await Query(where => { where(User, { name: "Cam", email: "cam@example.com" }) });   // insert

const byName = Query(where => (name: string) => {   // template, built once
  const user = where(User);
  where(user.name).equal(name);
  return user;
});

const admins = User.query((user, where) => { where(user.admin).equal(true) });
```

- Return a column for its values, an object for rows of that shape, a table for its rows - frozen.
- `where(a, b)` groups conditions with `or`; a group inside a group alternates to `and`.
- Comparisons - `equal`, `not`, `over`, `under` (`true` for or-equal), `in`. `where(table).match({ ... })` adds an `equal` per key.
- A `one()` relation joins on access - inner when required, left when nullable. `where(Other)` adds a table and needs a condition against another table's column - `where(other.email).equal(user.email)` - else on SQL the query throws `Table other has no joins.` `where(Other, true)` left joins.
- `where(Class, a, b)` inserts several rows. `where(rows)` uses an array of objects as a table, to join against or insert from - add it after the entity tables.
- A template's arguments are placeholders - compare with them, don't branch on them.
- `query.one()` resolves the first row, `query.one(true)` throws without one.
- A write resolves the rows affected. A query returning nothing and writing nothing resolves the count. A query runs when awaited, once per `then`.
- A second callback argument holds math (`add`, `sub`, `mul`, `div`, `mod`, `neg`, `pos`) and `bit`; a template string embeds raw SQL (not on `Memory`).
- `String(query)` is the SQL, or the query's intent without one.

## Transactions

```ts
const ann = await db.transaction(async () => {
  const ann = await User.insert({ name: "Ann", email: "ann@example.com" });
  await User.update(gabe.id, { admin: true });
  return ann;
});
```

Commits when `fn` resolves, rolls back and rethrows when it throws. Every statement inside - statics, `Query`, instance writes, effects they trigger - joins without a handle. A nested `transaction` joins the open one. Rollback restores what instances changed, destroys entities created inside, keeps entities deleted inside. Other statements on the connection wait until it ends, except on a pooled driver. Needs `AsyncLocalStorage` from `process.getBuiltinModule` (Bun, Node 20.16+/22.3+, Deno, edge runtimes with Node's `async_hooks`); throws without it - in a browser and on React Native.

## Sessions

```ts
export default { fetch: (request: Request) => db.session(() => handle(request)) };
```

The identity map is process-wide by default: `get(id)` returns an entity already loaded without selecting again, kept current only by live rows. A destroyed entity drops out, so the next `get(id)` selects again. Where other processes write the database - isolates, several servers - wrap each request in `db.session(fn, client?)`: a fresh identity map for that call tree, no live rows for entities loaded inside, and every statement (transactions too) on `client` when the driver takes one. Statements on one client, from any connection on it, join or wait out its transaction; other clients run alongside; a driver that takes no client runs transactions one at a time. The connection never closes `client`. Nested sessions get a fresh map and inherit the client - an entity the inner one deletes or changes stays stale in the outer map. Work that outlives `fn` (un-awaited promises, `waitUntil`) keeps the session's map and client, so end a client only after it settles. `close()` destroys only process-wide entities. A transaction belongs to the client it opened on; a nested session with another client runs outside it. Awaiting the connection inside a session on a client other than its own rejects - sync belongs outside sessions or in a deploy step; so does awaiting it unsynced inside a transaction on its handle, from any session, even while a sync from outside runs - that sync finishes once the transaction ends. Await the connection before opening a transaction on its handle: a sync promise taken outside (`const ready = Promise.resolve(db)`) and awaited inside hangs. A statement left running after its transaction ends runs on its own, waiting out any later transaction. Outside a session nothing changes. Needs `AsyncLocalStorage`, as transactions do.

## Rules and hooks

```ts
Upload.on({                                                   // returns a remover
  read(){ return caller().staff || { owner: caller().user } },   // what Remote.handle serves
  write(op){ return op != "delete" && { owner: caller().user } },
  insert(row){ if (!stored(row.path)) throw new Error("no file") },
  update(row, next){ if (row.path != next.path) throw new Error("fixed") },
  delete(row){                                                // every delete by id
    if (row.locked) throw new Error("locked");
    return () => bucket.delete(row.path);                     // after the delete, best effort
  }
});
```

`Class.on(handler)` covers the class and every class extending it, beside Model's lifecycle stages. Register in server code - a module the browser loads ships the handler.

Rules apply to `Remote.handle` requests, never to server code. A rule takes no argument - `caller()` is the app's own per-request lookup (a framework session, or an `AsyncLocalStorage` the handler runs `serve` inside). `read` / `write` are functions returning a rule, called synchronously per request (`write(op)` gets `"insert" | "update" | "delete"`; a promise fails the request; a throw reaches the caller as thrown): `true` every row, a filter as `query` takes (a plain object - anything else fails the request, as does a relation matched by an object without an id), falsy refused. A filter holding `undefined`, or no condition, refuses too - `{ owner: caller().user }` serves nothing without a user. A missing key refuses that side. A filter joins a read's conditions, refuses an insert unless the row it would write matches - it fills nothing, so a property it names comes from the client, a default or the `subset`, limits an update or delete by id to rows inside it, and lets an update write a property it names only with a matching value. A property a write rule names must be shared by `expose`, or the class takes no insert. An upsert updating on conflict needs `write` for `"update"` too (a property that rule names only with a matching value), and returns its row only where `read` covers it. Every registration on a class or one it extends must pass; filters combine.

Hooks run host-side around an insert and a write by id - `insert(row)` for `new`, `insert` and upserts (whatever the upsert ends up doing); `update(row, next)` for `set` and `update(id)`; `delete(row)` for instance `delete()` and `delete(id)`; the floor called directly (for a class the connection lists or has used) and a remote client's requests too - so prefer `delete` over `onDelete` for rules that must hold wherever a delete was called. A write by filter, a `Query` write or a cascade skips them. A `subset` class gets them for rows inside it before the write. A throw cancels the write; a returned function runs after it, and its throw only logs - in a `transaction`, after commit, never on rollback.

## Live rows

A connection with `subscribe` keeps loaded entities current with changes made elsewhere: an update settles in, a delete destroys, an insert changes nothing loaded. `Memory` reports every write; Postgres uses LISTEN/NOTIFY; SQLite has none.

## Drivers

`Connection` (an abstract Model) - the floor is `select`, `insert`, `update` and `remove`, keyed by table name and primary column; each is documented on `Connection`. It takes and returns plain values - Dates, booleans, JSON values, and a `date({ datatype: "date" })` calendar day as the text `YYYY-MM-DD` - so a client connection can forward the four calls to a server's as they are, whatever either side's time zone. A composite `id` arrives as its tuple, in `key` order.

A driver storing values its own way sets a protected `codecs` getter - a map from base helper (`str`, `num`, `bool`, `date`, `json`) to a `Connection.Codec`. A relation resolves by its referenced key. Without `codecs`, values pass through as they are, as on `Memory`. Optional: `prepare(builder)` runs `Query` (without it `Query` and `Type.query` throw); `subscribe(listener)` reports `{ table, op, id, row? }` and returns a stop function; `sync(fix?)` checks or creates the schema; protected `transact(fn)` enables `transaction(fn)`. `Connection` holds the lock and journal: call `idle()` before each statement; a pooled driver overrides `lock()` and `idle()`.

For a SQL database extend `@expressive/sql`'s `Connection` instead (see `expressive-sql`). Without a query language, `evaluate(store, builder, params)` runs `Query` in JS against an `evaluate.Store`, returning `{ rows, count }`.

Driver seams import from `@expressive/orm/driver` - `Builder`, `evaluate`, `Where`, and the values a SQL generator renders (`Computed`, `DataField`, `DataTable`, `Parameter`, `QueryTemplate`). App code never needs them.

```ts
class Logged extends Connection {
  inner = Memory.new();

  select(...args: Parameters<Connection["select"]>) {
    console.log("select", args[0]);
    return this.inner.select(...args);
  }
  // insert, update and remove forward the same way
}
```
