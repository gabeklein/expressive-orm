<br/>

<p align="center">
  <img height="90" src=".github/logo.svg" alt="Expressive Logo"/>
  <h1 align="center">
    Expressive ORM
  </h1>
</p>

<h4 align="center">
  Entities as reactive Models, stored in SQL.
</h4>

<p align="center">
  <a href="https://www.npmjs.com/package/@expressive/sql"><img alt="NPM" src="https://badge.fury.io/js/%40expressive%2Fsql.svg"></a>
</p>

<br/>

An entity is a class extending `Type`, which extends [`@expressive/mvc`](https://github.com/gabeklein/expressive-mvc) `Model`: one class is the schema, the domain model and an observable object. Everything comes from one import. `@expressive/sql` runs on embedded SQLite with nothing else installed; `@expressive/postgres` is the upgrade, and keeps loaded entities live as their rows change.

## Install

```sh
npm install @expressive/sql @expressive/mvc
```

SQLite is built into Bun and Node 24. Elsewhere add `better-sqlite3` or `sqlite3`; the first found is used. Any other SQLite is an [`Engine`](#sqlite-hosts) the app writes.

For Postgres:

```sh
npm install @expressive/postgres @expressive/mvc pg
# or embedded, in WASM
npm install @expressive/postgres @expressive/mvc @electric-sql/pglite
```

`@expressive/postgres` re-exports `@expressive/sql`, which re-exports `@expressive/orm`. Import from the one package you installed.

### Agent skills

Each package ships a skill for coding agents, versioned with the package - `expressive-orm`, `expressive-sql` and `expressive-postgres`, at `node_modules/@expressive/<pkg>/skills/`. Point your agent at them with a line in `AGENTS.md` (or `CLAUDE.md`):

```md
Before working with an `@expressive/*` package, read its skill at
`node_modules/@expressive/<pkg>/skills/expressive-<pkg>/SKILL.md`.
```

Or install the same instruction as a skill - `npx skills add gabeklein/expressive`. The docs an agent reads then match the installed version, with nothing to re-run after an upgrade.

## Entities

```ts
import { Type, bool, date, index, json, num, sql, str, unique } from '@expressive/sql';

class User extends Type {
  name = str(index);
  email = str(sql.varchar(255), unique);
  age = num(null);
  admin = bool({ fallback: false });
  joined = date.created();
  edited = date.updated();
  seen = date(null);
  prefs = json<{ theme: string }>(null);
  token = str(sql.uuid, null, { column: "api_token" });
}
```

| Helper | Value |
|---|---|
| `str()` | `string` |
| `num()` | `number` |
| `bool()` | `boolean` |
| `date()` | `Date` |
| `json<T>()` | `Field.Object<T>` - `T` marked as stored; text in SQL, unparseable text reads `undefined` |

Options, in any order:

- `null` - nullable; the value is `T | undefined`.
- `optional` - may be left out of an insert, for a column the database fills; on Postgres a missing column is tolerated and reads `undefined`.
- `unique`, `index` - `sync` creates a missing index as `<table>_<column>`, or `{ index: "name" }`; on SQLite an existing single-column index on it counts.
- A datatype - `sql.*` or an object like `{ datatype: "varchar", length: 255 }`, see [Datatypes](#datatypes).
- `{ column }` - column name; default is the property in snake case.
- `{ fallback }` - column default, also optional on insert. `sql.now` is the database's current time in the column's storage; `"NOW"` is a deprecated alias.

Every helper has `.and(...presets)`: a helper with the same signature and those options applied first, so `const email = str.and(sql.varchar(255), unique)` declares `email = email()` the way the line above does. Types follow every option, preset or given. `date.created()` and `date.updated()` are presets of `date()` and default to `sql.now`. `created` is written on insert only - upserts leave it, and an update giving it fails to compile and throws. It is also the class's [recency](#read-and-write): unfiltered reads take the newest first by it, and a second `created()` on one class throws. `updated` is set to now on every update and upsert that doesn't give it. Underneath they are `{ fixed: true }` and `{ update: sql.now }`, which any column takes; `update` also takes a function, called once per write. A `Query` assignment still writes a fixed column.

`orNull` and `uuid()` are deprecated for `null` and `str(sql.uuid)`.

Other members of an entity - methods, child models, a form - are behaviour, not columns. The types count a property as a column when its value is a primitive, a `Date`, a related entity, or a `Field.Object` such as `json` returns, so `insert`, `new`, query rows and `Query` tables leave the rest out. A custom helper storing an object declares its value as `Field.Object<T>` to be counted.

The table is the class name in snake case; `static table` overrides it. Bind classes as an object - `SQLiteConnection.new({ User, Post })` - and a class without `table` takes its key instead, in snake case. Keys survive minification where class names don't, so a bundled app keeps its tables.

A subclass that declares no fields of its own is a view on its parent's table - it adds behaviour, not columns. Its instances read and write the parent's rows, `get(id)` builds one without a query when the row is loaded or loading through the parent or another of its views, and a write or delete through either reaches both.

```ts
class EditUser extends User {
  get label() {
    return `Editing ${this.name}`;
  }
}

const user = await User.get(1);
const edit = await EditUser.get(1); // no query - same row as `user`

await edit.set({ name: "Ann" });    // user.name is "Ann" too
```

Leave views out of the connection - listing one beside the class it views throws. A listed class keeps its own table, so give a subclass `static table` for a table of its own with the same columns. Inherited `many()` relations work on a view as on its parent.

Every entity has an incrementing integer `id`. Declare it with `key` to rename the column or change its type:

```ts
import { Type, key, sql, str } from '@expressive/sql';

class Account extends Type {
  id = key({ column: "account_id" }); // number, increments
  name = str();
}

class Image extends Type {
  id = key(sql.text, { column: "name" }); // string, required on insert
}

class Session extends Type {
  id = key(sql.uuid); // string, a UUIDv7 generated on insert when absent
}
```

An integer `key` increments; another numeric type does not. `Account["id"]` is a `number`, `Session["id"]` a `string`; `get(id)`, `update(id)` and relations follow it. The property stays `id`.

`key` with an arrow declares a composite primary key - the fields it lists, in order, with no column of its own:

```ts
import { Type, key, one, str } from '@expressive/sql';

class Membership extends Type {
  id = key(() => [this.account, this.role]);
  account = one(Account);
  role = str();
}

await Membership.insert({ account: 1, role: "owner" }); // { id: '[1,"owner"]', account: 1, role: "owner" }

const owner = await Membership.get([1, "owner"]);
```

The arrow lists `this.<field>` reads and nothing else; it runs lazily, so `id` stays on top. `id` is a string - the parts as JSON - typed `Key<[number, string]>`, so it compares by value; read the parts from their fields. `Key` is exported to name it. `get`, `one`, `update` and `delete` take the key or the tuple; `sync` declares `PRIMARY KEY (account_id, role)`. `id` matches or orders by its parts - other operators throw - and `one()` cannot relate to a composite-keyed class.

## Connect

```ts
import { SQLiteConnection } from '@expressive/sql';

const db = await SQLiteConnection.new([User, Account, Session], "app.db");
```

`new(types, ...)` binds each class to the connection. Awaiting it runs `sync`: missing tables are created, missing columns and indexes added, existing ones checked against the classes. A column added to a class appears on reopen, reading `undefined` or its `fallback` on old rows; one that cannot fill existing rows - primary, or `NOT NULL` without a `fallback` - is reported and nothing changes. A nullable column defaulting to now is added without the default; inserts fill it. Column type and nullability drift is reported; `sync(true, true)` rebuilds it - Postgres alters the column, SQLite rebuilds the table - and refuses while a row would not fit, like a NULL under `NOT NULL`; SQLite also checks each value converts. A SQLite rebuild keeps columns not on the class, indexes and triggers, but not UNIQUE or REFERENCES on columns the class doesn't declare, and refuses while any row references a missing one. SQLite connections enforce foreign keys. `sync(false)` only verifies. `plan(force?)` returns what `sync` would do - `{ steps, problems }`, each step with its `action`, `reason` and `sql` - without doing it. A sync applies in one transaction. Omit the filename for an in-memory database. `await db.close()` releases it and destroys every entity loaded through it.

A class no connection binds joins the `Memory` created last, on first use, while it is open - so a test needs only one `Memory.new()`. A connection with `sync` - SQLite, Postgres - takes only the classes listed in `new`. Closing the `Memory` unbinds them; with none open, statements reject with `No database connection`.

```ts
import { PGConnection, PGLiteConnection } from '@expressive/postgres';

const pg = await PGConnection.new([User], "postgres://localhost/app");
const lite = await PGLiteConnection.new([Account], "./data");
```

`PGConnection` takes a connection string, a `pg` `PoolConfig` or a `Pool`. `PGLiteConnection` takes a data directory (in memory when omitted) or a `PGlite` instance, then `PGliteOptions`. `close()` leaves a passed `Pool` or `PGlite` open. Both take `{ live: false }` last - in `PGLiteConnection`'s options - to turn off [live rows](#live-rows).

`SQLiteConnection` takes a filename, or `{ source, timestamps }`. A `source` may be an `Engine` for a SQLite the built-in loader can't open, such as on React Native: any object with `all(sql, params)`, `get(sql, params)`, `run(sql, params)` returning `{ changes }`, `exec(sql)` and `close()`, each async. A given engine is used as is - turn on foreign keys yourself where the host doesn't - and `close()` leaves it open.

Two optional members cover hosts without `BEGIN` and `COMMIT` on one connection. `transaction()` returns a session - the same four statements plus `commit()` and `rollback()` - and every statement inside `transaction(fn)` runs on it. `batch(sql)` runs statements atomically, and `sync` applies through it. A rebuild in a batch needs foreign keys off, or dropping the old table would cascade; on an engine that keeps them on, it is refused.

### Migrations

`sqlite(file, { migrations, seed })` opens a SQLite file as an `Engine` - the built-in loader, foreign keys on - after applying each `.sql` file in `migrations` not yet applied, in name order and tracked by name in `_migrations`, then `seed` if the file had no tables, all in one transaction. A failure rolls back and rejects. Hand the engine to a [session](#sessions) or a connection's `source`; it is the caller's to `close()`. Omit `file` for in memory.

```ts
import { sqlite } from "@expressive/sql";

const engine = await sqlite("local.db", { migrations: "migrations", seed: "seed.sql" });

await db.session(() => handle(request), engine);
```

### SQLite hosts

Any SQLite the built-in loader can't open - a hosted or edge database, a driver of your own - plugs in as an `Engine`: `all`, `get`, `run` and `exec` over positional parameters, and `close`, plus `batch` and `transaction` where the host has them. Pass it as `{ source }`, or per call as a [session](#sessions)'s client. It is used as given - foreign keys are not switched on, and `close()` leaves it open. Any other object in its place throws.

The library ships no adapter for any particular service; the app writes its own, usually in a few lines. For example, an app on Cloudflare D1, whose binding runs batches atomically but has no interactive transactions, might carry:

```ts
import type { Engine } from '@expressive/sql';

export function d1(db: D1Database): Engine {
  const statement = (sql: string, params: any[] = []) => db.prepare(sql).bind(...params);

  return {
    async all(sql, params) {
      return (await statement(sql, params).all()).results;
    },
    async get(sql, params) {
      return await statement(sql, params).first() ?? undefined;
    },
    async run(sql, params) {
      return { changes: (await statement(sql, params).run()).meta.changes };
    },
    async exec(sql) {
      await db.prepare(sql).run();
    },
    async batch(sql) {
      await db.batch(sql.map(sql => db.prepare(sql)));
    },
    async transaction(): Promise<never> {
      throw new Error("No interactive transactions on this host.");
    },
    async close() {}
  };
}
```

- `transaction` opens a transaction on its own handle, with `commit` and `rollback`. Without it the connection issues `BEGIN`, `COMMIT` and `ROLLBACK` through `exec`, which suits a host on a single connection. A host without interactive transactions rejects from `transaction`: `db.transaction` then rejects with that error before `fn` runs.
- `batch` runs statements atomically. When present, `sync` applies through it in one call. A table rebuild needs foreign keys off - where `PRAGMA foreign_keys = OFF` doesn't take, `sync(true, true)` refuses the rebuild rather than cascade.

To run each request on that request's host, with its own identity map so `get` never returns a row another process has since changed, wrap it in a [session](#sessions): `db.session(() => handle(request), d1(env.DB))`. A session takes any `Engine`, used as is and left open, and swaps nothing outside it. Transactions lock on the engine, so statements outside a session wait out one on the engine the connection was built with.

```ts
const db = SQLiteConnection.new([User], { timestamps: "iso" });   // no source - never awaited

export default {
  async fetch(request: Request, env: Env) {
    return db.session(() => handle(request), d1(env.DB));
  }
};
```

A connection built without a source opens SQLite through the built-in loader the first time something runs outside a session - in a runtime without SQLite that rejects with `SQLiteConnection has no source, and no SQLite loads in this runtime`, so there run everything in a session and never await the connection itself. `session` checks its client before `fn` runs - something that isn't an `Engine`, such as `env` for `env.DB`, rejects at once. Sync the schema from a deploy step, not the request: `sync`, or awaiting the connection, inside a session on an engine other than the connection's own rejects rather than check one request's database against the classes.

Without SQL, `Memory` keeps rows in arrays - for tests, prototypes and small apps. It binds classes like any connection:

```ts
import { Memory, Type, str } from '@expressive/sql';

class Note extends Type {
  text = str();
}

const db = Memory.new([Note]);
```

For tests, make one `Memory` for the suite in a setup file and `clear()` it between tests - it deletes every row and restarts ids, destroying loaded entities. Don't recreate it per test:

```ts
export const db = Memory.new();

afterEach(() => db.clear());
```

### Persisted memory

A second argument keeps the same arrays and query engine, and saves them - for casual and local-first apps:

```ts
const db = Memory.new([Note], "notes.json");
```

On Bun, Node 20.16+ or 22.3+, and Deno, the string is a JSON file, written as `path.tmp` and renamed over, so a crashed process never leaves a half-written file; the directory must exist. It keeps `Date`; other values round-trip as JSON, and a `BigInt` fails the save. In a browser it names an IndexedDB database, one record per table, given up when another connection deletes or upgrades it. The connection loads on creation and every statement waits for it. Writes mark their table; changed tables save together a macrotask later, one save at a time, ids continuing where they left off - a write just before the page or process exits is lost unless `close()` is awaited. Where `transaction` runs, it saves once it commits, and a rollback saves nothing. A failed save logs to `console.error` and retries with the next write; `close()` waits for an open transaction and the last save, and throws if that save failed. If loading fails, every statement rejects with its error, and `close()` still closes.

In place of the string, pass a `Memory.Adapter` - `{ load, save }`: `load()` returns `{ [table]: { rows, next } }` or nothing, `save(changes)` receives the changed tables as copies.

Each connection holds its own copy. Two tabs or processes on the same store don't see each other's writes, and the last to save a table wins it - inserts from both can share an id. Open one connection per store. Each save rewrites every changed table whole - a file is rewritten - so keep stores small.

### Remote

`Remote` runs entities in a client against a connection on a server - every read and write forwarded through a function you give it, over any transport:

```ts
import { Remote, SQLiteConnection } from '@expressive/sql';
import { types } from './entities';   // { User, Post }, shared by both sides

// client
const db = Remote.new(types, request => api.database(request));

// server
const host = await SQLiteConnection.new(types, "app.db");

User.on({
  read(){
    return true;
  }
});

Post.on({
  read(){
    return true;
  },

  write(){
    return { author: caller().user };
  }
});

const serve = Remote.handle(host, {
  expose: { User: ["name", "email"], Post: ["author", "title"] }
});

export const database = (request: unknown) => serve(request);
```

The packages declare no side effects, so a client bundle importing only `Type`, fields and `Remote` from `@expressive/sql` or `@expressive/postgres` leaves out the drivers and `sql-formatter` - it is the same size as importing them from `@expressive/orm`.

Requests name each class by the key it is bound under and each field by its property - `{ op: "select", type: "Post", where: [["author", "=", 1]] }` - never a table or column, so the server alone decides where they are stored. Bind classes as an object, under the same keys on both sides. `Remote.new` throws when given an array, or two classes sharing a table - a subset can't travel.

The server validates each request and runs it as the class's own statics would: fields check values, a subset scopes every read and write - an upsert can't take over a row outside it - a fixed field rejects updates and a key can't change, and fields defaulting to `now`, like `created` and `updated`, take the server's clock. Its [hooks](#rules-and-hooks) run. Values must be plain - a relation travels as its id, and an object reaches only a `json` field. A request may carry up to 100 conditions and 1000 values in a list.

A refusal is a `Remote.Error` with a `code`:

| `code` | Means | Suggested status |
|---|---|---|
| `version` | the request's `v` isn't one this server speaks, or is missing - the client is out of date | 426 |
| `malformed` | the request isn't of the documented shape | 400 |
| `unknown` | a class not served, or a property not shared | 400 |
| `invalid` | a value its field refuses, or a write the class forbids - the message says which | 400 |
| `denied` | a read or write the class's [rules](#rules-and-hooks) refuse this caller | 403 |
| `failed` | anything after validation - a constraint, a hook, the database - as `Request failed.`, with the original as `cause`, so table and column names never reach the client. Log `cause` yourself | 500 |

Errors thrown by `check` or by a rule function pass through untouched, so your own status codes reach the client. Every request carries `v: 1`, the format's version; a server refuses any other, so a client bundle and server that disagree fail loudly rather than misread each other. Whether `code` reaches the browser depends on your transport.

`Remote.handle` serves a class only where a rule covers it - one no `read` or `write` covers isn't served. `Class.on({ read, write })` registers them, in server code: see [Rules and hooks](#rules-and-hooks). `expose` narrows further, naming the classes served and the properties each shares - read, filtered and written; a class it leaves out isn't served, and properties it leaves out never leave the server and can't be filtered on. `id` and key parts are always shared. A hidden field the client fills on its own - a default, `created`, `updated` - is dropped quietly so the server sets it, and the recency field can still order reads. `check` runs for each valid request with the context you pass the handler - throw to refuse it, or push onto a select's `where` to narrow its rows.

Reads, inserts and writes by id travel, with relations and instance writes. `count`, writes by filter, `Query`, `transaction` and live rows don't. Values must survive your transport: send `Date` with a codec that keeps it.

### Command line

```sh
expressive sql check src/db.ts        # list what sync would change; exit 1 if anything would
expressive sql sync src/db.ts         # create missing tables, columns and indexes
expressive sql sync --force src/db.ts # also rebuild drifted columns (-f)
expressive sql sync --help            # inputs for any command
```

The entry is the module that creates your connections; it is imported with `sync` held back, so `await Connection.new()` resolves without touching the database, and the command plans and syncs each connection awaited while it loads. The entry must not query at load - the tables may not exist yet. A TypeScript entry needs Bun (`bunx --bun expressive ...`) or Node 22.18+. `expressive` is shared by `@expressive/*` packages: `expressive <package> ...` runs the command an installed package declares.

## Read and write

```ts
import { asc, greaterThan, isLike, lessThan } from '@expressive/sql';

const gabe = await User.insert({ name: "Gabe", email: "gabe@example.com", age: 35 });

const users = await User.where({
  name: [isLike("G%"), asc()],
  age: [greaterThan(17), lessThan(65)]
});

await users[0].set({ admin: true });           // entities, each one live

await User.where({ admin: true }, 20);         // the newest 20
await User.where(true);                        // every user

await User.one({ email: "gabe@example.com" }); // the entity; throws if not found
await User.one({ name: "Nobody" }, false);     // undefined if not found
await User.one();                              // the newest
await User.one(false);                         // the newest, or undefined in an empty table

await User.count({ admin: true });             // matching rows; no filter counts the table
```

`where(filter, limit?)` resolves entities in one select - each the [reference](#references) `get(id)` would give. An entity already in the identity map settles the fetched row and is returned as is; the rest join the map loaded. Omit `limit`, or pass `Infinity`, for every match; a `limit` of `0` loads nothing. The filter is required - `true` matches every row. Not awaited, it is a [list](#lists): nothing selected until it is used, and narrowed, counted or inserted into from there. `one(where?, expect?)` resolves one entity by the same filter and order; it takes a filter, never an id. `one(false)` is `one(undefined, false)` - the first, or `undefined` - for a list or relation that already holds its filter. The filter object's type is `Type.Filter`.

`insert` returns the stored row, with its `id` and database defaults - a plain row, as [`query`](#rows) gives. `Type.new` gives the entity instead.

Operators: `equal`, `notEqual`, `greaterThan`, `greaterThanOrEqual`, `lessThan`, `lessThanOrEqual`, `isLike`, `isIn`, `notIn`, `isNull`, `notNull`, and `asc` / `desc` for order. A plain value is `equal`, `null` is `isNull`; an array applies each. `isLike` matches stored text, also on a `json()` column. `sql.now` stands for the current time in a statics write or comparison; statics read it from the app's clock, so a settled instance holds the exact value written.

Unless the filter orders with `asc()` / `desc()`, `where`, `one` and `query` take the newest first: by the class's `date.created()` column, then by `id` among rows created the same millisecond, else by an incrementing `id` descending. With a uuid or text `id`, newest holds to the millisecond - rows created within one come back by `id`, not insertion order. A class with neither reads unordered, and `one()` without a filter throws - `{}` or only `undefined` values count as no filter. A class declares at most one `date.created()`.

A read with a `limit` - `one` included - also breaks ties by `id`. So the same call returns the same rows, and batches line up.

### Rows

```ts
const rows = await User.query({ age: greaterThan(17) }, 20); // plain rows

for await (const batch of User.query({ age: greaterThan(17) }, 100))
  console.log(batch.length);

const page = User.query({ admin: true }, 20);  // nothing selected yet
const first = await page;                     // selected now
await User.query({ admin: true }, 20, first[19]); // the 20 after that row
```

`query` takes `where`'s filter and order and gives plain rows: decoded values by property, a relation as its id, frozen. Nothing joins the identity map - it is the read for a response, an export, or more rows than are worth holding as entities. With a filter it needs only the driver's `select`, so it runs on any connection, a forwarding one included.

`query(where?, limit?, from?)` is a read held as a value - a `Type.Query`. Nothing is selected until it is awaited or iterated, and each time selects again, so one can be kept and read later. Awaited, it resolves up to `limit` rows. Iterated with `for await`, it yields every match a batch of `limit` at a time - each the rows after the last's, until a batch comes back short.

A query can be narrowed, without selecting:

```ts
const drafts = Post.query({ author, draft: true });  // nothing selected

const recent = drafts.query({ title: isLike("%orm%") }, 20); // narrower, still nothing selected
```

`query(more, limit?, from?)` merges `more` into the filter and returns a new query; `limit` and `from` default to the outer query's. On a property both set, a plain value in the outer query wins; any other outer condition applies beside the new one - so a narrower query never reads outside the one it came from. A query reads rows only - for entities, and for `one`, `count` and `insert` under a filter, hold a [list](#lists) from `where`.

Each batch continues from the last row's order values rather than an offset, so rows inserted or deleted ahead of the reader don't shift it - a loop may delete what it reads. That takes one select per order column at most: one for an incrementing `id`, up to two for a `date.created()` order. `from` as a row this read returned resumes after it - one sent through JSON works, so a client can hand back the last row it got. Resuming after a row with no value in an order column, or whose order is a composite key, throws. Without a `limit`, or with `Infinity`, every match is one batch. It is a thenable, not a `Promise`, so an `async` function returning one hands back its rows - return it from a plain function to keep it lazy and iterable. For live entities in batches, read ids with `query` and `where({ id: isIn(ids) })`.

### Writes

```ts
await User.insert(row, { conflict: "update" });                     // upsert on the primary key
await User.insert(row, { conflict: "replace" });                    // every column from row; omitted ones reset
await User.insert(row, { conflict: "update", keep: ["createdAt"] }); // leave columns alone on conflict
await User.insert(row, { conflict: "update", on: "email" });        // target a unique column
await User.insert(row, { conflict: "ignore" });                     // undefined if the row exists
```

A `conflict` updates the existing row with every column given, minus the target, `keep` and `date.created` columns, and returns it, settling into a loaded instance; `"replace"` sets every column but the primary key, an omitted one to its default or NULL; `"ignore"` leaves it and resolves `undefined`. Columns with an `update` value take it on conflict; a new row gets its `fallback`. `on` takes a key or an array of keys; the default is the primary key.

```ts
await Asset.delete({ file });                                    // resolves the rows deleted
await Session.delete({ expires: lessThan(sql.now) });
await Image.update({ model: from }, { model: to });              // resolves the rows changed
```

A query object in place of an id writes every matching row, settling into or destroying loaded instances; an empty one throws.

```ts
const ann = await User.new({ name: "Ann", email: "ann@example.com" });

await ann.set({ age: 28, admin: true });
await ann.delete();

await User.update(gabe.id, { age: 36 });
await User.delete(gabe.id);
```

An instance is read-only: assigning a field throws. `Type.new(values)` inserts a row and returns its instance at once, like a [reference](#references) - columns suspend until the row lands, and awaiting resolves to the instance with its `id` and defaults, in the identity map. A failed insert destroys it and rejects awaits and pending reads; awaited, it stops there, otherwise mvc reports it to `catch` as `setup`. `await entity.set(patch)` writes the patch, then settles the stored values into the instance, notifying observers once, and resolves to the keys that changed; `null` clears a nullable column. Other `set` forms are Model's. `delete()` removes the row and destroys the instance. `User.update(id, data)` and `User.delete(id)` write by id, settling into or destroying a loaded instance. `entity.columns` is its row - decoded values by property, a relation as its id, never loading - in the shape `insert` takes; `entity.get()` is the full snapshot.

## References

```ts
const user = User.get(1); // the loaded entity, or a placeholder loading it

user.get(({ name }) => console.log(name)); // runs once the row lands

await user; // the entity
```

`Type.get(id)` is synchronous: the entity from the identity map, or a placeholder registered there at once, so concurrent gets share it. A placeholder's columns suspend until the row lands - a read throws a promise, which an effect or a React component waits for. Awaiting a reference resolves to the entity; `get(id)` and `Type.new` return `Type.Async<User>` - the entity, typed awaitable. A missing row rejects awaits and pending reads with `No User found with id 1` and leaves the identity map. `get(User, id)` in a Model, or `this.get(User, id)`, resolves through the same path, typed as the entity; `User.get()` with no id stays Model's context lookup.

[`where` and `one`](#read-and-write) resolve the same entities by filter.

## Relations

```ts
import { Type, lazy, one, many, str } from '@expressive/sql';

class Author extends Type {
  name = str();
  posts = many(Post, "author");
}

class Post extends Type {
  title = str();
  author = one(Author);
  editor = one(Author, null, lazy);
}
```

`author = one(Other)` stores `author_id` - `{ column }` names another, and two fields on one column throw - and loads the related entity with its parent; with `lazy`, on first read. A related entity is a reference: shared by every parent pointing at its row, never owned or destroyed by them. `set`, an insert or a filter takes an entity, an id or a row.

`many(Other, key?)` is the [list](#lists) of the entities pointing back - `Other.where({ [key]: this })`, kept for the entity's life. Reading the field selects nothing; awaiting it, or reading `length` or an index, loads it once. `where`, `query`, `one` and `count` narrow it without loading it; `insert` creates the entity as `Type.new` does, foreign key filled, and adds it. `key` is needed only when `Other` has more than one relation to this class.

A relation lives as long as its entity, so it selects again when opened. When an effect or component starts reading the members of a loaded relation nothing else is reading, it shows the members it has and selects again, then updates in place - rows written elsewhere join, rows no longer matching leave, an entity added by `insert(entity)` that does not match among them, and readers update only if something changed. That is one select each time a page showing the relation opens. A re-render, a second reader, a read outside an effect, a reader arriving within a second of the load, and one that only narrows it or inserts select nothing. A write through the ORM during the select makes it select again. A relation left on screen does not poll. A failed select unloads the relation - its readers load it again, and see the error as on a first load if it fails again. Only the relation and its members are read again - the entity's own fields and its `one()` targets are as they were last loaded, so read the entity itself with `Type.one(filter)` or `where` when a page opens.

A filter after the class, or after the key, narrows and orders the relation - the list and everything read through it. `insert` fills its plain values beside the foreign key.

```ts
class Author extends Type {
  name = str();
  posts = many(Post, "author", { title: asc() });
  drafts = many(Post, "author", { draft: true });
}
```

```ts
const author = await Author.new({ name: "Gabe" });
const post = await author.posts.insert({ title: "Hello", editor: author }); // the entity

const posts = await author.posts;            // the list, loaded - [post] itself
console.log(posts === author.posts);         // true
await author.posts.where({ title: "Hello" }); // a narrower list
await author.posts.query({ title: "Hello" }); // rows, equal to [post.columns]
await author.posts.one({ title: "Hello" });  // post
await author.posts.one(false);               // the first, or undefined when there are none
console.log(post.author === author);         // true
```

Render a relation straight from its entity - a component or effect reading `author.posts` suspends until it loads, then follows its inserts, its deletes and its members. To load one before first render, hold it in a view: `posts = set(() => this.author.posts, true)`. `load()` on a relation is deprecated - await the relation, or a `where` on it.

## Entities are Models

Observe entities, render them, nest them - see [expressive-mvc](https://github.com/gabeklein/expressive-mvc).

```ts
const user = await User.get(1);

user.get(({ name, age }) => {
  console.log(name, age);
});

user.set(key => {
  console.log("changed", key);
});

await user.set({ age: 36 });
```

`get(effect)` runs now and again when a property it read changes. `set(callback)` is called for every change. Both return a function to stop.

A lazy relation suspends: its first read throws a promise, which an effect or a React component waits for. Await an async effect to read one once it loads.

```ts
const first = await Post.get(1);

first.get(({ editor }) => {
  console.log(editor?.name);
});

const editor = await first.get(async ($) => $.editor);
```

### Lists

`where(filter, limit?)` is the entities matching a filter, as an array that loads on first use and follows its members.

```ts
const drafts = Post.where({ author, title: isLike("Draft%") }); // nothing selected

await drafts.count();                          // one count; the list stays unloaded
const loaded = await drafts;                   // loads once, resolves the same list
loaded.map(post => post.title);

await drafts.insert({ title: "Draft two" });   // author filled; joins the list
await drafts[0].delete();                      // leaves it

const everyone = await Author.where(true);
```

The filter is required - `true` matches every row, and a missing one throws rather than read a whole table. The value is a `Type.List`: a real array - `length`, indexes, `map`, `reduce`, `Array.isArray` - whose methods that return an array return a plain one. Awaited, it loads and resolves itself, and after that it is no longer a thenable; awaiting a held list again selects nothing. Read before then, `length` or an index loads it and suspends, as a lazy relation does. `one` and `count` read without loading it; `where(more, limit?)` narrows to a new list and `query(more?, limit?, from?)` gives its rows, each merging filters as a `Type.Query` does - a narrower one never reads outside the list it came from.

Hold one in a Model with `set` - the field suspends until the list loads, and effects and components reading it follow its members:

```ts
import { Model, set } from '@expressive/mvc';

class AuthorPage extends Model {
  author = set<Author>();
  drafts = set(() => Post.where({ author: this.author, title: isLike("Draft%") }));
}

const page = AuthorPage.new({ author });

page.get(({ drafts }) => {
  console.log(drafts.length, drafts[0]?.title);
});
```

A change to a member updates whatever read its slot, and a deleted member leaves. `insert(values)` creates the entity as `Type.new` does, with each property the filter sets to a plain value filled - a value, an entity, an id or `equal(x)` - and adds it where the list's order puts it when that order is one property, first otherwise; `insert(entity)` adds one as it is, whether or not it matches. Given a different value for a filled property, it rejects; operators, arrays, `null`, orders and a relation matched by an object of its fields fill nothing. A rejected insert leaves the list as it was, and a list not yet loaded holds nothing to add to. Nothing else joins: a row written elsewhere shows only in a new list, or in a relation when it is [opened again](#relations). A list nothing holds is let go - following does not keep it. A `many()` [relation](#relations) is a list its entity keeps.

## Query

`Query` builds a statement from a callback. `where(Class)` adds a table and returns its columns, `where(column)` a condition; the return value is the selection.

```ts
import { Query } from '@expressive/sql';

const names = await Query(where => {
  const user = where(User);

  where(user.age).over(17);
  where(user.name).asc();
  where(10);

  return user.name;
});

const titles = await Query(where => {
  const post = where(Post);

  where(post.author.name).equal("Gabe");

  return { title: post.title, by: post.author.name };
});
```

- Return a column for its values, an object for rows of that shape, a table for its rows - frozen, a table as from `query` at any depth (`undefined` for a missing left join).
- `where(...conditions)` groups them with `or`; a group inside a group alternates to `and`.
- Comparisons: `equal`, `not`, `over`, `under` (`true` for or-equal), `in`.
- A `one()` relation joins on access: inner when required, left when nullable. `where(Other)` joins another table, `where(Other, true)` left joins it.
- `query.one()` resolves the first row, `query.one(true)` throws without one.
- `where(table).match({ kind, file })` adds an `equal` per key.
- `sql.now` renders as the database's current time, matching the column it meets.
- A query is a `Promise` and runs when awaited, once per `then`.

```ts
const promoted = await Query(where => {
  const user = where(User);

  where(user.age).over(30);
  where(user).update({ admin: true });
});

await Query(where => {
  const user = where(User);

  where(user.name).equal("Nobody");
  where(user).delete();
});

await Query(where => {
  where(User, { name: "Cam", email: "cam@example.com" });
});
```

A write resolves the rows affected. A function returned from the callback makes a template, built once:

```ts
const byName = Query(where => (name: string) => {
  const user = where(User);

  where(user.name).equal(name);

  return user;
});

const [found] = await byName("Gabe");
```

`Type.query` starts from the class:

```ts
const admins = User.query((user, where) => {
  where(user.admin).equal(true);
});

console.log(String(admins));
```

`String(query)` is the SQL the connection runs; without a connection, or on `Memory`, it lists the query's intent. A second callback argument holds math (`add`, `sub`, `mul`, `div`, `mod`, `neg`, `pos`) and `bit` operators; a template string, from `where` or that helper, embeds raw SQL. `Memory` runs everything but raw SQL.

A statement `Query` can't express runs as raw SQL through the connection's `raw` builders - in the current session and transaction, like any other. Each value binds as a parameter in the dialect's placeholders. `run` resolves the rows changed, and `get` the rows as the engine returns them; `sql` builds a fragment to nest, `all` and `any` join optional conditions, and `list` renders an `IN` list.

```ts
const { get, sql, all, list } = db.raw;

const posts = await get`
  SELECT * FROM post
  WHERE ${all(
    sql`deleted IS NULL`,
    statuses.length && sql`status IN ${list(statuses)}`
  )}`;
```

## Transactions

```ts
const ann = await db.transaction(async () => {
  const ann = await User.insert({ name: "Ann", email: "ann@example.com" });

  await User.update(gabe.id, { admin: true });

  return ann;
});
```

`transaction(fn)` runs `fn` in one database transaction: it commits when `fn` resolves, to its result, and rolls back when it throws, rethrowing. Statements inside - statics, `Query`, instance writes, and effects they trigger - join it without a handle. A nested `transaction` joins the open one, so a nested failure is undone only if it reaches the outer `fn`; caught, its writes commit with the rest. Instances change as writes land; a rollback restores what they changed, destroys entities created inside, and keeps entities deleted inside, which a commit then destroys. Values read into an instance inside a rolled-back transaction stay.

On SQLite, PGlite and `Memory`, other statements on the connection wait until it ends, and transactions run one at a time. `pg` runs each on its own client from the pool, side by side. On `Memory` a rollback restores every table and the next id, and subscribers hear of changes once it commits. It needs `AsyncLocalStorage` from `process.getBuiltinModule` - Bun, Node 20.16+ or 22.3+, Deno, and edge runtimes with Node's `async_hooks` - and throws where that is missing, such as React Native, or PGlite or `Memory` in a browser. An [`Engine`](#sqlite-hosts) without interactive transactions refuses `transaction`.

## Sessions

```ts
export default {
  fetch: (request: Request) => db.session(() => handle(request))
};
```

A connection keeps one identity map for the process: `get(id)` returns an entity already loaded without reading its row again, and only [live rows](#live-rows) keep it current. When other processes write to the same database - isolates or several servers on one database - wrap each request in `db.session(fn)`. Inside it the connection keeps a fresh identity map, so `get` and relations read their rows afresh and the same row loads into one entity per session; entities loaded inside follow no live rows and stay usable after `fn` settles. Code outside a session keeps the process-wide map.

`db.session(fn, client)` also runs every statement inside on `client`, the driver's own handle, a transaction included: statements on one client - from any connection on it - join or wait out its open transaction, while other clients run alongside, and the handle a connection was built on counts as one. A driver that takes no client, like `Memory`, ignores it and runs transactions one at a time. The connection never closes a session's client. Like transactions, sessions need `AsyncLocalStorage` from `process.getBuiltinModule`.

- A nested session starts a fresh identity map and keeps the outer client unless given one. Its writes don't reach the outer map: an entity it deletes or changes stays as the outer session loaded it, until the outer one reads it again with `where` or `query`.
- Work started inside that outlives `fn` - a promise not awaited, `ctx.waitUntil` - still runs in the session, on its map and client. End the client only once that work settles.
- A transaction belongs to the client it opened on. A nested session with another client, inside it, runs on that client and outside the transaction.
- Awaiting the connection inside a session on a client other than its own rejects rather than run `sync`, which belongs to the connection's own handle - await it outside any session, or sync the schema from a deploy step. Awaiting it unsynced inside a transaction on its handle rejects too, from any session - a rollback would undo the schema, and a sync already running waits for that transaction. A promise of the connection taken outside the transaction and awaited inside it can't be caught, and hangs: await the connection before opening a transaction on its handle.
- `close()` destroys the entities of the process-wide map only; those loaded in a session stay, unbound.

On Postgres the client is a `pg` `Client` or `Pool` for `PGConnection`, a `PGlite` for `PGLiteConnection`. A `Client` runs transactions one at a time, as it must; a `Pool` lends each transaction its own client. Where each request needs its own connection, as in a serverless runtime, open a client per request:

```ts
import pg from 'pg';

const db = PGConnection.new(types, "postgres://localhost/app");

async function respond(request: Request, defer: (task: Promise<unknown>) => void){
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  const background: Promise<unknown>[] = [];

  await client.connect();

  const response = db.session(() => handle(request, task => background.push(task)), client);

  defer(
    response
      .catch(() => {})
      .then(() => Promise.allSettled(background))
      .then(() => client.end())
  );

  return response;
}
```

Work the request starts in the background still runs in the session, on its client - so end the client only once that work settles. Here `handle` hands it over, and `defer` is however the runtime keeps work alive past the response; anything started after the response, and not handed over, may find the client ended. Statements on one `Client` queue, one at a time, as `pg` requires; a `Pool` - `pg`'s or any with its `totalCount` and `idleCount` - runs them side by side.

Statements outside a session use the connection's own pool, which opens a socket only when one runs - awaiting the connection runs `sync` there, so where each request brings its own client, leave it unawaited and sync the schema from a deploy step. Inside a session with a client, `sync` and awaiting the connection reject. A `PGlite` given to `PGLiteConnection` counts as a client, so statements outside a session wait out a session's transaction on it.

## Rules and hooks

```ts
Upload.on({
  read(){
    return caller().staff || { owner: caller().user };
  },

  write(op){
    return op != "delete" && { owner: caller().user };
  },

  insert(upload){
    if (!stored(upload.path))
      throw new Error("Upload its file first.");
  },

  delete(upload){
    if (upload.locked)
      throw new Error("Upload is locked.");

    return () => bucket.delete(upload.path);
  }
});
```

`Class.on(handler)` registers rules and hooks for a class and every class extending it, beside the lifecycle stages a `Model` takes there, and returns a function that removes them. Register in server code: a module the browser also loads would ship the handler and run its hooks there too.

`read` and `write` decide what [`Remote.handle`](#remote) serves; your own server code never passes through them. Each is a function, called per request and returning a rule - `write` receives `"insert"`, `"update"` or `"delete"`:

| Returns | Means |
|---|---|
| `true` | every row |
| a filter, as `query` takes | the rows matching it |
| `false`, nothing, an empty filter | refused |

Anything else - a promise, an array, an entity - fails the request. So does a filter matching a relation by an object without an id - give an entity or an id.

- A class no `read` covers can't be read, and one no `write` covers can't be written - neither implies the other.
- A filter joins a read's conditions. An insert is refused unless the row it would write matches the filter - a rule checks a row and never fills it, so a property it names comes from the client, the field's default or the class's `subset`. An update or delete reaches only rows inside it, and an update may write a property it names only with a value matching it. A property a `write` rule names must be one `expose` shares, or the class takes no insert.
- A filter holding an `undefined` value refuses, where a query would drop the condition - so `{ owner: caller().user }` serves nothing to a caller with no user.
- An upsert that updates on conflict must pass `write` for `"update"` as well as `"insert"` - it may write a property that rule names only with a value matching it - and returns the row only where `read` covers it. A plain insert returns the row it wrote either way.
- Every registration on a class, or a class it extends, must pass, and their filters combine - so one handler is reused across classes, a base class carries a rule for all its subclasses, and a later registration only narrows.
- A rule runs synchronously - resolve who is calling before the request reaches the handler. What it throws reaches the caller as thrown, so it can refuse with your own error.

A rule takes no argument: it reads who is calling from wherever your server keeps that for the request. `caller()` above is yours to supply - a framework's session lookup, or `AsyncLocalStorage` where nothing provides one:

```ts
import { AsyncLocalStorage } from "node:async_hooks";

const callers = new AsyncLocalStorage<{ user?: number, staff?: boolean }>();
const caller = () => callers.getStore() || {};
const serve = Remote.handle(db);

async function handle(request: Remote.Request, user?: number){
  return callers.run({ user }, () => serve(request));
}
```

Hooks run around an insert and around an update or delete by id, whoever makes them, on whichever connection binds the class. A class with a `subset` gets them for its own rows only - the row as it is before the write, so an update moving a row into the subset doesn't run them:

| Hook | Runs before | Receives |
|---|---|---|
| `insert(row)` | `new`, `insert`, an upsert | the values, less any the database fills |
| `update(row, next)` | `entity.set`, `Type.update(id)` | the row as it is, and as it will be |
| `delete(row)` | `entity.delete()`, `Type.delete(id)` | the row |

The connection's `insert`, `update` and `remove` called directly run them too, as a remote client's requests do - for a class the connection lists or has already used. An upsert runs `insert` hooks whether it inserts, updates or leaves the row, and never `update` hooks. A write by filter, a `Query` write or a database cascade skips them. With `update` or `delete` registered, the write selects its row first; a missing row skips the hook.

A hook is a gate: handlers run in order before the write, inside the `transaction` when there is one. A throw or rejection cancels it and reaches the caller.

A function it returns is best effort: it runs after the write and is awaited before the write resolves. A throw or rejection is logged with `console.error` and never fails the write. Inside a `transaction` it runs after the commit, once the connection is released, and before `transaction` resolves; never on rollback.

## Live rows

A connection with `subscribe` keeps loaded entities current with changes made elsewhere - another process, another client, a `Query` update. Observers see them as any other change.

```ts
import { PGlite } from '@electric-sql/pglite';
import { PGLiteConnection, Type, str } from '@expressive/postgres';

class Task extends Type {
  title = str();
}

const client = new PGlite();
const tasks = await PGLiteConnection.new([Task], client);
const task = await Task.new({ title: "Draft" });

task.get(({ title }) => console.log(title));

await client.query(`UPDATE task SET title = 'Final' WHERE id = $1`, [task.id]);
```

- An update settles into the entity.
- A delete destroys the entity.
- An insert changes nothing loaded.

`Memory` reports every write, floor or `Query`. Postgres uses LISTEN/NOTIFY: `sync` installs a trigger per table (Postgres 14+) - see [`@expressive/postgres`](packages/postgres). Listening holds a client from the first load until `close()`; where that can't be - a serverless runtime, a transaction-mode pooler - pass `{ live: false }`. Loaded entities then change only through `entity.set`, `Type.update` and deletes by id on that connection - a `Query` write, or another client's, leaves them as they were; read them again with `where`, `query` or in a fresh [session](#sessions). `sync` still installs the triggers - replacing their function and each table's trigger every time it runs - and every write still sends its full row through `pg_notify`, harmless with nobody listening. SQLite has no live rows: neither `node:sqlite` nor `bun:sqlite` exposes an update hook.

## Datatypes

A field declares a portable datatype; each connection decides how to store it. The same schema module - importing only `@expressive/orm` - binds to SQLite, Postgres, `Memory` or a connection forwarding to a server, unchanged. `sql.*` is shorthand for the declaration; an object says the same: `str(sql.varchar(40))` is `str({ datatype: "varchar", length: 40 })`.

| Helper | Datatype | SQLite | Postgres |
|---|---|---|---|
| `str` | `text` (default), `varchar(n)`, `char(n)`, `uuid` | TEXT | TEXT, VARCHAR(n), CHAR(n), UUID |
| `num` | `integer` (default), `smallint`, `bigint`, `real`, `double`, `numeric(p, s)`, `decimal(p, s)` | INTEGER, REAL, NUMERIC | the type, `(precision, scale)` where set |
| `bool` | `boolean` | INTEGER | BOOLEAN |
| `date` | `timestamp` (default), `date`, `time`; `timezone` on `timestamp` and `time` | INTEGER epoch ms (see `timestamps`); TEXT for `date`, `time` | TIMESTAMP(p), DATE, TIME(p), with TZ |
| `json` | - | TEXT | TEXT |
| `one` | the related key's | the key's | the key's |

SQLite's `timestamp` storage belongs to the connection: `SQLiteConnection.new(types, { source, timestamps })` takes `"ms"` (default, INTEGER epoch milliseconds), `"seconds"` (INTEGER epoch seconds, milliseconds dropped) or `"iso"` (ISO 8601 UTC text, readable in a DB browser). `sql.now` and `fallback: sql.now` render in the same storage, so `lessThan(sql.now)` compares like with like. `sync` refuses a timestamp column declared the other way - INTEGER under `"iso"`, TEXT under `"ms"` - and names the option that keeps it; a database written by 0.6 through 0.11 holds ISO text and needs `{ timestamps: "iso" }`.

A datatype of another helper, like `num(sql.text)`, is a type error, whatever the module imports. Options a factory doesn't take, like `precision` on `timestamp`, go in an object: `date({ datatype: "timestamp", precision: 3 })`. `@expressive/postgres` adds `sql.timestamptz` and `sql.timetz`.

The field checks every value before it is written, the same on every side: a `str` is a string within `length`, a `num` an integer within its range unless `real`, `double` or decimal, a decimal within its precision and scale, a `bool` a boolean, a `date` a Date, date string or epoch milliseconds. A connection takes and returns plain values - Dates, booleans, numbers, JSON values - and stores them its own way: SQLite keeps a `timestamp` as INTEGER epoch milliseconds and booleans as 1 or 0; Postgres keeps a `timestamp` without time zone as UTC. A `date({ datatype: "date" })` is a calendar day, not an instant: a Date gives its local day, a `"YYYY-MM-DD"` string is that day, and it reads back as local midnight - build one with `new Date(y, m - 1, d)`. It crosses every connection as the text `YYYY-MM-DD` and is stored that way, so a client and a server in different time zones agree on the day. `sql.now` on such a column is the database's UTC day. A `time` is a UTC time of day: stored `HH:MM:SS`, it crosses as a Date on 1970-01-01 UTC, an instant every zone reads alike. A SQL connection checks each value with its field again before storing it, so a row forwarded from a client meets the server's rules. `Connection.new` throws when a bound class has a field it can't store, like `SQLiteConnection can't store date type 'interval' (Event.length).`

```ts
import { Type, num, sql, str } from '@expressive/sql';

class Product extends Type {
  code = str(sql.char(3));
  price = num(sql.numeric(10, 2));
}
```

## Drivers

A connection is a `Connection`, itself a Model. The floor every driver implements, keyed by table name and the class's primary column:

| Method | Does |
|---|---|
| `select(table, constraints, limit?, offset?)` | rows matching `[column, op, value]` tuples |
| `insert(table, data, returns?, conflict?)` | inserts a row, returning it when asked; `conflict` is `{ on, update?, set? }` by column - `update` absent does nothing, otherwise those columns are overwritten from the row and `set`'s columns with its values |
| `update(table, id, data)` | updates one row |
| `remove(table, id)` | deletes one row |

The floor takes and returns plain values by column - what the fields check and read, Dates and JSON values included, a calendar day as `YYYY-MM-DD` - so a driver can forward it as is. A composite `id` reaches the driver as its tuple, in the order `key` lists the parts; `fields.get("id").parts` lists them.

A driver storing values its own way sets a protected `codecs` getter: a map from each base helper - `str`, `num`, `bool`, `date`, `json` - to a `Connection.Codec` with the `datatypes` it stores, a schema `storage(field)`, and `encode` and `decode` between plain and stored values. A field resolves its codec by `field.helper`, a relation by the key it references. `Connection.new` throws for a field none of them can store. `_encode`, `_decode` and `_storage` apply them; `Builder.encode` and `Builder.decode` do so for a `Query`, after the field's own check. `@expressive/sql` exports its `codecs` for a dialect to extend.

Optional capabilities: `prepare(builder)` runs a `Query` - without it `Query` and `Type.query` throw; `subscribe(listener)` reports changes for live rows; `sync(fix?)` checks or creates the schema, and runs when the connection is awaited; a protected `transact(fn)` runs `fn` in one transaction - `BEGIN`, `fn`, `COMMIT` or `ROLLBACK` on SQL - and enables `transaction(fn)`. `Connection` implements `transaction` over it: it takes the connection's lock, scopes the transaction with `AsyncLocalStorage` so statements inside join it, and keeps the journal that restores instances on rollback; `_journal()` returns it, and a driver may keep its own handle on its `session`. A driver calls `idle()` before each statement so it waits out another's transaction; a pooled driver overrides `lock()` and `idle()` to run transactions side by side.

To write a driver, extend `Connection` from `@expressive/orm` and implement the floor - entities, relations, writes and the identity map work on that alone. For a SQL database extend `Connection` from `@expressive/sql`: it implements the floor over `Query`, leaving `prepare` (with a `Generator` subclass for the dialect) and `sync`.

Driver seams - `Builder`, `evaluate`, `Where` and a SQL generator's values - import from `@expressive/orm/driver`.

A driver without a query language can run `Query` in JS, the way `Memory` does: `evaluate(store, builder, params)` returns `{ rows, count }`, so `prepare` is `all` resolving `rows` and `run` resolving `count`. The store reads and writes one table at a time:

| Method | Does |
|---|---|
| `rows(table, where)` | the table's rows; `where` holds the `[column, op, value]` tuples the query puts on that table alone, for a store that can filter - returning more is fine |
| `insert(table, row)` | adds a row, returning it as stored, key included |
| `update(table, row, assign)` | writes `assign` to one row, once per row |
| `delete(table, rows)` | removes rows |

`table` is the query's table, with `name` and the class as `type`. The rows `rows` and `insert` return are the ones handed back to `update` and `delete`, so a store can find its record by identity. Joins, filters, ordering and computed values run over them.

```ts
import { Connection, Memory, Type, str } from '@expressive/orm';

class Logged extends Connection {
  inner = Memory.new();

  select(...args: Parameters<Connection["select"]>){
    console.log("select", args[0]);
    return this.inner.select(...args);
  }

  insert(...args: Parameters<Connection["insert"]>){
    console.log("insert", args[0]);
    return this.inner.insert(...args);
  }

  update(...args: Parameters<Connection["update"]>){
    return this.inner.update(...args);
  }

  remove(...args: Parameters<Connection["remove"]>){
    return this.inner.remove(...args);
  }
}

class Item extends Type {
  label = str();
}

Logged.new([Item]);

await Item.insert({ label: "one" });
await Item.query();
```

## Deprecated

`Type.load(where?, limit?, offset?)`, and `load` on a `many()` relation, are deprecated: `await Type.where(filter, limit)` resolves the same entities, and awaiting a relation loads it. They still work and resolve a plain array.

`@expressive/sqlite` is deprecated: `@expressive/sql` includes the SQLite connection. Install `@expressive/sql` and change the import:

```diff
- import { SQLiteConnection } from '@expressive/sqlite';
+ import { SQLiteConnection } from '@expressive/sql';
```

## License

ISC
