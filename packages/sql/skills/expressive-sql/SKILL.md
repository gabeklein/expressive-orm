---
name: expressive-sql
description: Expressive ORM on SQL (@expressive/sql) - SQLiteConnection with a built-in or custom Engine, sync and plan, the expressive sql CLI, the sql.* datatype shorthand and codecs, and the SQL Connection and Generator base for dialects. Use when connecting entities to SQLite, choosing column datatypes, syncing or checking a schema, plugging in a SQLite host, or writing a SQL driver.
---

# @expressive/sql

Expressive ORM on SQL, with embedded SQLite. Re-exports `@expressive/orm` - entities, fields, relations, `Query`, transactions and `Memory` are in `expressive-orm`. Apps import everything from `@expressive/sql`. The package has no side effects - a browser bundle importing only entities and `Remote` from it carries no SQLite code or `sql-formatter`.

```bash
npm install @expressive/sql @expressive/mvc
```

SQLite is built into Bun (`bun:sqlite`) and Node 24 (`node:sqlite`). Elsewhere add `better-sqlite3` or `sqlite3`; the first found is used. Any other SQLite is an `Engine` the app writes - see [Hosts](#hosts). For Postgres and live rows install `@expressive/postgres` (skill `expressive-postgres`).

## Connect

```ts
import { SQLiteConnection, Type, str } from '@expressive/sql';

class User extends Type {
  name = str();
}

const db = await SQLiteConnection.new([User], "app.db");   // omit the filename for in-memory

await db.close();
```

A filename or in-memory connection enforces foreign keys. `sync` covers the classes passed to `new` - list every class; an unlisted one has no connection. `db.schema` is the DDL. A failed statement throws `Error running SQL: <message>` followed by the SQL.

### Engine

As `{ source }`, pass an `Engine` for a SQLite the built-in loader can't open - any object with these, each async:

```ts
import type { Engine } from '@expressive/sql';

const engine: Engine = {
  all: (sql, params) => ...,    // rows
  get: (sql, params) => ...,    // first row
  run: (sql, params) => ...,    // { changes }
  exec: (sql) => ...,
  close: () => ...,
};

const db = await SQLiteConnection.new([User], { source: engine });
```

A given engine is used as is - turn on foreign keys yourself where the host doesn't - and `close()` leaves it open.

On React Native (Metro, iOS and Android) the built-in loader is swapped out: a filename rejects with `... does not load under React Native. Pass an Engine instead.` Expo web does not bundle `@expressive/sql`. `transaction` throws there - no `AsyncLocalStorage`.

Two optional members, for hosts without `BEGIN` and `COMMIT` on one connection:

- `transaction()` - resolves a session, the four statements plus `commit()` and `rollback()`. Every statement inside `db.transaction(fn)` runs on it.
- `batch(sql: string[])` - runs statements atomically; `sync` applies through it. A table rebuild in a batch needs foreign keys off, or dropping the old table cascades; an engine that keeps them on refuses it.

### Migrations

`sqlite(file?, { migrations?, seed? })` resolves an `Engine` on a SQLite file - built-in loader, foreign keys on. It first applies each unapplied `.sql` in `migrations` in name order (tracked by name in `_migrations`), then `seed` if the file had no tables - one transaction; a failure rolls back and rejects. Pass the engine to `db.session(fn, engine)` or as `{ source }`; `close()` is the caller's. Omit `file` for in memory.

### Hosts

The package ships no adapter for any particular service - a hosted or edge SQLite is an `Engine` the app writes and passes as `{ source }` or a session's client. The second argument to `new` is a filename string or `{ source, timestamps }` - any other object there throws, so an engine always goes in `{ source }`.

A host whose binding runs batches atomically but has no interactive transactions - app code, not an export:

```ts
function hosted(db: Binding): Engine {
  const statement = (sql: string, params: any[] = []) => db.prepare(sql).bind(...params);

  return {
    all: async (sql, params) => (await statement(sql, params).all()).results,
    get: async (sql, params) => await statement(sql, params).first() ?? undefined,
    run: async (sql, params) => ({ changes: (await statement(sql, params).run()).meta.changes }),
    exec: async sql => { await db.prepare(sql).run() },
    batch: async sql => { await db.batch(sql.map(sql => db.prepare(sql))) },
    transaction: () => Promise.reject(new Error("No interactive transactions on this host.")),
    close: async () => {}
  };
}
```

- Refusing transactions - `transaction()` rejects; `db.transaction(fn)` then rejects with that error before `fn` runs. Omitting `transaction` instead means `BEGIN`/`COMMIT` through `exec`, right only for a host on one connection.
- Per request - `db.session(() => handle(request), hosted(env.DB))` runs the request on that engine with its own identity map (`expressive-orm/SKILL.md#sessions`), so `get` never serves a row another process changed. A session takes any `Engine`, used as given and left open. Where SQLite can't load, build the connection with no source (`SQLiteConnection.new(types)`) and never await it or run anything outside a session - a statement outside one rejects with `SQLiteConnection has no source, and no SQLite loads in this runtime`. `session` rejects a non-engine (say `env` for `env.DB`) before `fn` runs. `sync`, or awaiting the connection, inside a session on an engine other than the connection's own rejects - sync from a deploy step.

### Raw SQL

`db.raw` runs a statement `Query` can't express, like a report over window functions. Destructure what you use once; each works on its own. `run` and `get` run a statement; `sql`, `all`, `any` and `list` build fragments to nest in one; `table`, `select` and `returning` are optional helpers for entity tables. Every value binds as a parameter in the dialect's placeholders - `?` on SQLite, `$1` on Postgres - so the same query runs on either, and a value never splices into the text. A statement runs where the connection's own statements run: inside `db.session(fn, engine)` on that engine, inside `db.transaction(fn)` in that transaction.

```ts
const { run, get, sql, all, any, list } = db.raw;

const posts = await get<{ id: number, title: string }>`
  SELECT id, title
  FROM post
  WHERE ${all(
    sql`deleted IS NULL`,
    statuses.length && sql`status IN ${list(statuses)}`,
    since && sql`created >= ${since}`,
    term && any(sql`title LIKE ${`%${term}%`}`, sql`body LIKE ${`%${term}%`}`)
  )}
  ORDER BY created DESC
  ${limit ? sql`LIMIT ${limit}` : sql``}`;

const removed = await run`
  DELETE FROM post
  WHERE created < ${cutoff}`;
```

- `run` - runs the statement and resolves the rows it changed. `db.raw` called as a tag itself is `run`.
- `get<T>` - runs the statement and resolves its rows as the engine returns them - column names as written, values not converted. `T` types them without checking; it defaults to `Record<string, unknown>`.
- `sql` - a fragment; it doesn't run. A value is one parameter, an array or object included - JSON text on SQLite, the driver's own encoding on Postgres. A nested fragment renders in place, its values bound in order; `` sql`` `` is an empty one. A fragment from another connection throws. `sql<T>` types it as an entry of `select` or `returning` - the value still isn't converted.
- `all(...)` / `any(...)` - fragments joined with AND / OR, in parentheses. `false`, `null`, `undefined`, `0` and `''` are skipped, so `` cond && sql`...` `` reads as optional. None left renders `TRUE` for `all`, `FALSE` for `any`. Anything else - a plain string included - throws; write fixed conditions as fragments.
- `list(values)` - an `IN` operand list, `(?, ?, ?)`. An empty list renders an empty subquery, so `IN` matches nothing and `NOT IN` everything. Use it only for `IN` - a bare array stays one value. One parameter per value counts against the host's limit.
- On SQLite, a Date binds in the connection's `timestamps` storage, a boolean as 0 or 1.
- A failure rejects with `Error running SQL: <message>` and the statement; `String(statement)` is the statement, formatted, and `String(fragment)` its text.
- `db.prepare(text)` takes rendered SQL in the dialect's own placeholders, as `run` and `get` do underneath - `.all(params)` and `.run(params)`.

#### Entity tables in raw SQL

Optional - plain SQL with table and column names written out is complete on its own. `table`, `select` and `returning` save the aliases and conversions when a raw query reads entities.

```ts
const { sql, all, table, select, returning } = db.raw;
const post = table(Post);
const user = table(User);

const query = select({
  title: post.title,
  created: post.created,
  author: sql<string>`upper(${user.name})`
});

const rows = await query`
  FROM ${post}
  JOIN ${user} ON ${post.author} = ${user.id}
  WHERE ${all(since && sql`${post.created} > ${since}`)}`;
// rows: { title: string, created: Date, author: string }[]
```

```ts
const query = returning({ id: post.id, title: post.title });

const rows = await query`
  UPDATE ${post}
  SET draft = ${false}
  WHERE ${post.id} = ${id}`;
// rows: { id: number, title: string }[]
```

- `table(Type, alias?)` or `table(Type, { alias?, optional? })` - interpolated, `"post" AS "p"`; each stored property is its qualified column, `"p"."title"`, and a relation its key column. Without an alias, each statement names the table by its class's first letter, lowercased, numbered from 2 where that's taken - `"p"`, then `"p2"`. The reference is frozen and not a statement - it only means something inside a template. `optional: true` types every column `| null`, for the far side of an outer join - the fields alone would say a `LEFT JOIN` miss can't be NULL. A composite `id` throws when read - use its parts' columns. Two tables aliased alike in one statement, or a class the connection doesn't use, throw.
- `select({ key: fragment })` - a tag that runs `SELECT <list>` and then the template: `expression AS "key"` per entry. A `table` column reads back as its entity reads it - Dates, booleans, JSON, a relation as its key - and types the row as plain values, without the orm's `Optional` and `Fixed` brands - an `id` is `string | number`, as on the entity - but NULL reads as `null`, as SQL and JSON keep it, where an entity has `undefined`; `sql<T>` types its entry as `T`, unconverted; anything else is `unknown`.
- `returning({ key: fragment })` - the same list, as a tag that runs the template and then `RETURNING <list>`. A column entry renders as the dialect's `RETURNING` takes it, so an alias works on SQLite too. A column nested inside an entry, like one in a subquery, renders by its alias - SQLite rejects the target table's alias there, so on SQLite keep the target's columns as direct entries.
- Assign the selection, then call its tag - neither a selection nor a statement from `run` or `get` nests in another, and interpolating one throws. For a subquery, nest a `sql` fragment.

## Sync

Awaiting a connection runs `sync`:

- Missing tables are created, missing columns and indexes added, existing ones checked against the classes.
- A new column reads `undefined` or its `fallback` on old rows. One that cannot fill existing rows - primary, `UNIQUE`, `NOT NULL` without a `fallback` or defaulting to now - is reported and nothing changes. A nullable column defaulting to now is added without the default; inserts fill it.
- Column type and nullability drift is reported. `sync(true, true)` rebuilds the table, refusing while a row would not fit or a value would not convert. A rebuild keeps columns not on the class, indexes and triggers, but not UNIQUE or REFERENCES on columns the class doesn't declare, and refuses while any row references a missing one.
- A timestamp column declared INTEGER under `"iso"`, or TEXT under `"ms"` or `"seconds"`, is reported with the `timestamps` option that keeps it. `sync(true, true)` does not convert it - converting would guess the unit.
- `static schema` is reported - SQLite has none.
- A relation column missing while `<table>_id` exists is reported, not added - set `{ column: "<table>_id" }` to keep the old one.
- `sync(false)` only verifies. `plan(force?)` returns `{ steps, problems }` - each step with `action`, `reason` and `sql` - without doing it. A sync applies in one transaction.
- `sync` runs once - after the await it throws `Connection is already active.` To force a rebuild, call `sync(true, true)` on the connection instead of awaiting it, or run `expressive sql sync --force`.

### Command line

```sh
expressive sql check src/db.ts        # list what sync would change; exit 1 if anything would
expressive sql sync src/db.ts         # create missing tables, columns and indexes
expressive sql sync --force src/db.ts # also rebuild drifted columns (-f)
expressive sql sync --help            # inputs for any command
expressive                            # list commands - sql, dev (@expressive/dev) if installed
```

The entry is the module that creates the connections - imported with `sync` held back, so `await Connection.new()` resolves without touching the database; the command plans and syncs each connection awaited while it loads. The entry must not query at load - the tables may not exist yet. A TypeScript entry needs Bun (`bunx --bun expressive ...`) or Node 22.18+.

## Datatypes

Datatypes are orm's (`expressive-orm/SKILL.md#entities`); `sql.*` is shorthand for the declaration: `str(sql.varchar(40))` is `str({ datatype: "varchar", length: 40 })`. SQLite stores:

| Helper | SQLite |
|---|---|
| `str` | TEXT |
| `num` | INTEGER; `real`, `double` REAL; `numeric`, `decimal` NUMERIC |
| `bool` | INTEGER, 1 or 0 |
| `date` | INTEGER epoch ms by default - see `timestamps` below; `date` the local day `YYYY-MM-DD`; `time` UTC `HH:MM:SS` |
| `json` | TEXT |
| `one` | the related key's |

```ts
import { Type, date, key, num, sql, str } from '@expressive/sql';

class Product extends Type {
  id = key(sql.uuid);   // UUIDv7 on insert
  code = str(sql.char(3));
  price = num(sql.numeric(10, 2));
  seen = date(null);
  edited = date.updated();
}
```

- `num()` is a 32-bit integer - a fraction or a value outside 32-bit range throws on write. `sql.bigint` for large integers, `sql.real` or `sql.numeric(p, s)` for fractions.
- A `timestamp`'s storage is the connection's: `SQLiteConnection.new(types, { source: "app.db", timestamps: "seconds" })`. `"ms"` (default) and `"seconds"` are INTEGER epoch values; `"iso"` is ISO 8601 UTC text, for reading in a DB browser. Every connection to one file must agree. A database written by 0.6-0.11 holds ISO text - open it with `{ timestamps: "iso" }`.
- Options a factory doesn't take go in an object - `date({ datatype: "timestamp", precision: 3 })`.
- `sql.now` is the database's current time in the column's storage - as a `fallback`, in a statics write or comparison (`lessThan(sql.now)`), or in a `Query`. Statics read it from the app's clock.
- The SQL floor checks values again before storing, so rows forwarded from a client meet the same rules.
- A `date` type is a calendar day, read back as local midnight and stored `YYYY-MM-DD`, so zones never shift it; `sql.now` on it is the UTC day.

`codecs` maps each base helper to how SQL stores it (`Connection.Codec`). A dialect extends it - `new Map([...codecs, [date, myDateCodec]])` - and returns it from a protected `codecs` getter.

## SQL drivers

`Connection` from `@expressive/sql` implements orm's floor over `Query`. A dialect extends it and supplies `schema`, `prepare(from)` (a builder rendered with a `Generator` subclass, or raw SQL text as given), `sync(fix?, force?)` and `plan(force?)`; a protected `transact(fn)` enables `transaction(fn)`, a protected `param(index)` - `?` unless overridden - gives raw SQL its placeholders, and a protected `column(column, alias, table, returning)` renders a `table` column - `alias.column` unless overridden.

`Generator` renders a `Query` builder as SQL; `String(generator)` is the statement. A dialect overrides its protected hooks - `literal`, `insertWith`, `table`, `now` and `param` among them, each documented on `Generator`.

The builder and its values - `Builder`, `DataTable`, `DataField`, `Parameter`, `Computed`, `QueryTemplate`, `Where` - import from `@expressive/orm/driver`, not `@expressive/sql`. A dialect package therefore lists `@expressive/orm` as a direct dependency, at the range `@expressive/sql` depends on.
