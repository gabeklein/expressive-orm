import { Context, Model } from '@expressive/mvc';
import { event, listener, observer, touch } from '@expressive/mvc/observable';

import { ambient, Connection, forget, LISTED, NAMED, REGISTERED, VIEW } from './Connection';
import { FIELDS, Key, num, PEEK, peek, placeholder, RECENT, write } from './fields';
import { columns, Field, Fixes, fixes, match, Omits, Optional, present, row, underscore, updates } from './Field';
import { thenable } from './query/Builder';
import { Query } from './query/Query';
import { type Moment } from './query/Value';
import type { Many } from './many';
import { desc, equal, Where } from './where';

export type Stored<V> =
  unknown extends V ? true :
  V extends Type.Class | Many<any, any> | ((...args: any[]) => any) ? false :
  NonNullable<V> extends string | number | bigint | boolean | Date | Type ? true :
  "~object" extends keyof NonNullable<V> ? true : false;

type Own<T extends Type> = {
  [K in Exclude<keyof T, keyof Type>]-?: Stored<T[K]> extends true ? K : never
}[Exclude<keyof T, keyof Type>];

type Compat<T extends Type> = {
  [K in Exclude<keyof T, keyof Type> as Stored<T[K]> extends true ? K : never]?: T[K];
}

type Update<T extends Type> = {
  [K in Exclude<keyof T, keyof Type>]?: Fixes<T[K]> extends true ? never : Inserts<T[K]> | Clears<T[K]>
}

type Fields<T extends Type> = Own<T> | "id";

type Column<T> = T extends Type ? T["id"] : T;

/** A row as statics resolve it - frozen, decoded by property, a relation as its id. */
type Columns<T extends Type> = Pick<T, "id"> & {
  [K in Exclude<keyof T, keyof Type> as Stored<T[K]> extends true ? K : never]: Column<T[K]>;
}

type Clears<T> = undefined extends T ? null : never;

type Inserts<T> = T extends Type ? T | T["id"] | Type.Insert<T> : T | Moment<T>;

/**
 * Values for `insert` and `Type.new`.
 *
 * Nullable, defaulted and generated columns are optional. A relation takes an entity, an id, or values to insert as a new related row.
 */
type Insert<T extends Type> = {
  [K in Fields<T> as (Omits<T[K]> extends true ? never : K)]: Inserts<T[K]> | Clears<T[K]>;
} & {
  [K in Fields<T> as (Omits<T[K]> extends true ? K : never)]?: Inserts<T[K]> | Clears<T[K]>;
};

type Matches<T> = (T extends Type ? T | T["id"] | Type.Compat<T> : T | Moment<T>) | Clears<T>;

/** A primary key - the `id`, or for a composite key the tuple of its parts. */
type Id<T extends Type> = T["id"] | (T["id"] extends Key<infer P> ? Readonly<P> : never);

/** What an `insert` does when the row exists. */
interface Conflict<T extends Type> {
  /**
   * What happens to the existing row.
   *
   * `"update"` writes the columns given; `"replace"` every column, omitted ones reset; `"ignore"` leaves the row.
   */
  conflict: "update" | "replace" | "ignore";
  /** Properties identifying the existing row. Defaults to the primary key. */
  on?: Fields<T> | Fields<T>[];
  /** Properties an update or replace leaves as stored. */
  keep?: Fields<T>[];
}

type Fills<F> = {
  [P in keyof F]-?: [Extract<F[P], Where | readonly unknown[] | null | undefined>] extends [never] ? P : never
}[keyof F];

declare namespace Type {
  /** An entity class - a `Type` subclass with its statics. */
  type Class<T extends Type = Type> = (abstract new (...args: any[]) => T) & typeof Type;

  /**
   * An entity still loading - await it for the entity once its row lands.
   *
   * Returned by `Type.get(id)` and `Type.new(values)`. Rejects when the row is missing or the insert fails. Awaiting it removes `then`, so the entity does not resolve again.
   */
  type Async<T> = T & {
    then<A = T, B = never>(
      onfulfilled?: ((value: T) => A | PromiseLike<A>) | null,
      onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null
    ): Promise<A | B>;
  };

  /** The entity of a class; any other type passes through. */
  type Instance<T> = T extends Class<infer U> ? U : T;

  /**
   * A read by filter, held as a value - await it for its rows, iterate it for every batch.
   *
   * From `query(where?, limit?, from?)`. Nothing is selected until it is awaited or iterated, and each time selects again.
   * Awaited, it resolves up to `limit` rows as frozen columns. Iterated, it reads `limit` more after each batch's last row until one comes back short.
   * Each batch continues from the last row's order values, so rows written ahead of the reader do not shift it - one select per order column at most.
   * Resuming after a row with no value in an order column, or whose order is a composite key, throws.
   * Without a `limit`, or with `Infinity`, every match is one batch.
   * It is a thenable, not a `Promise` - an `async` function returning one resolves its rows.
   *
   * @example
   * const admins = User.query({ admin: true }, 100);
   *
   * for await (const batch of admins)
   *   batch.forEach(send);
   */
  interface Query<T extends Type> extends Promise<Columns<T>[]>, AsyncIterable<Columns<T>[]> {
    /**
     * A narrower query - this one's filter with `where` merged in. Nothing is selected.
     *
     * On a property both set, a plain value here wins; any other condition here applies beside the new one.
     * `limit` and `from` default to this query's.
     *
     * @example
     * const admins = User.query({ admin: true });
     * const adults = admins.query({ age: greaterThan(17) }, 20);
     */
    query(where?: Filter<T>, limit?: number, from?: Columns<T>): Query<T>;
  }

  /**
   * The entities matching a filter, as an array - from `Class.where`. It loads on first use and follows its members.
   *
   * Nothing is selected until it is awaited or read. Awaited, it loads once and resolves this same list, which then has no `then`.
   * Reading `length` or an index before then loads it and suspends - an effect or component waits; elsewhere it throws the promise.
   * A change to a member updates what read its slot. A deleted member leaves. A row written elsewhere does not join.
   * Methods returning an array return a plain `Array`.
   *
   * @example
   * const admins = await User.where({ admin: true });
   * const names = admins.map(user => user.name);
   */
  interface List<T extends Type, K extends PropertyKey = never> extends Array<T> {
    /**
     * A narrower list - this one's filter with `where` merged in. Nothing is selected.
     *
     * On a property both set, a plain value here wins; any other condition here applies beside the new one.
     * `true` keeps this filter. Throws without a filter. `limit` defaults to this list's.
     *
     * @example
     * const admins = User.where({ admin: true });
     * const adults = await admins.where({ age: greaterThan(17) });
     */
    where<F extends Filter<T> = {}>(where: (F & Filter<T>) | true, limit?: number): Lazy<List<T, K | Fills<F>>>;

    /** The rows this list's filter matches, as `Class.query` - narrowed by `where`. `limit` defaults to this list's. */
    query(where?: Filter<T>, limit?: number, from?: Columns<T>): Query<T>;

    /** The live entity this list's filter matches, as `Class.one` - `undefined` when `expect` is false and none matches. */
    one(where: Filter<T> | undefined, expect: boolean): Promise<T | undefined>;
    /** The first entity this list's filter matches, or `undefined` when none does. */
    one(expect: false): Promise<T | undefined>;
    /** The live entity this list's filter matches, as `Class.one` - narrowed by `where`. The list stays unloaded. */
    one(where?: Filter<T>, expect?: true): Promise<T>;

    /** Count the rows this list's filter matches, as `Class.count` - narrowed by `where`. The list stays unloaded, and its limit does not apply. */
    count(where?: Filter<T>): Promise<number>;

    /**
     * Insert a row this list's filter matches and add its entity to the list - or add an entity as it is.
     *
     * Values fill each property the filter sets to a plain value, an entity, an id or `equal(x)`, and reject when they give a different value for one.
     * Operators, arrays, `null`, orders and a relation matched by an object of its fields fill nothing.
     * The entity goes where the list's order puts it when that order is one property, first otherwise. An unloaded list holds nothing to add to.
     * An entity is added whether or not it matches; one already in the list stays where it is. A rejected insert leaves the list as it was.
     *
     * @example
     * const drafts = await Post.where({ author: user, draft: true });
     * const post = await drafts.insert({ title: "Hello" });
     */
    insert(entry: T | (Omit<Insert<T>, K> & Partial<Insert<T>>)): Promise<T>;
  }

  type Lazy<L> = L & PromiseLike<L>;

  /** A filter value - a plain value (equal), an operator, or an array applying each. */
  type Conds<T> = Where | T | Conds<T>[]

  /**
   * A filter by property - for `query`, `load`, `one`, `count` and writes by query.
   *
   * `null` matches a missing value. `undefined` drops the condition.
   * A relation takes an entity, an id, or an object of the related fields to match.
   */
  type Filter<T extends {}> = {
    [K in keyof T]?: Conds<Matches<T[K]>>;
  };

  /**
   * A condition or ordering at the driver - `[column, op, value?]`.
   *
   * `op` is a comparison, `IS NULL`, `IS NOT NULL`, `asc` or `desc`.
   */
  type Constraint = [
    field: string,
    op: string,
    value?: any
  ]

  /** A connection once awaited - `Connection` without `then`. */
  type Connection = import('./Connection').Connection.Ready;

  /**
   * What a rule resolves to - `true` for every row, a filter for the rows matching it, falsy for none.
   *
   * A filter with no condition, or holding an `undefined` value, is for none. A relation matched by an object without an id fails the request.
   */
  type Rule<T extends Type = Type> = boolean | Filter<T> | null | undefined;

  /** Model's lifecycle stages, with rules and hooks for a class's rows - registered with `on`. */
  interface On<T extends Type = Type> extends Model.On<T> {
    /**
     * Rows a `Remote.handle` request may read - called per request, returning a rule.
     *
     * Absent from every registration covering a class, its reads are refused.
     * Runs synchronously; a returned promise fails the request, and what it throws reaches the caller as thrown.
     */
    read?: () => Rule<T>;

    /**
     * Rows a `Remote.handle` request may insert, update or delete - called per request with the operation, returning a rule.
     *
     * Absent from every registration covering a class, its writes are refused.
     * An insert is refused unless the row it would write matches the filter - nothing is filled.
     * An update may write a property the filter names only with a value matching it. Runs synchronously; a returned promise fails the request, and what it throws reaches the caller as thrown.
     * An upsert that updates on conflict is asked for `"update"` as well.
     */
    write?: (op: "insert" | "update" | "delete") => Rule<T>;

    /**
     * Runs before a row is inserted, receiving its values as `query` would resolve them - a throw cancels the insert.
     *
     * Covers `new`, `insert` and an upsert, which may leave or update an existing row. Values the database fills, such as an incrementing id, are absent.
     * A function it returns runs after the insert - see `delete`.
     */
    insert?: (row: Omit<Columns<T>, "id"> & Partial<Pick<T, "id">>) => unknown;

    /**
     * Runs before a row is updated by id, receiving it as it is and as it will be - a throw cancels the update.
     *
     * Covers instance `set` and static `update(id)`; an update by filter skips it. A missing row skips it.
     * A function it returns runs after the update - see `delete`.
     */
    update?: (row: Columns<T>, next: Columns<T>) => unknown;

    /**
     * Runs before a row is deleted by id, receiving it as `query` resolves it - a throw cancels the delete.
     *
     * Covers instance `delete()`, static `delete(id)` and `remove` called directly; a delete by filter skips it.
     * Runs inside the transaction when there is one. A missing row skips it.
     * A throw or rejection propagates to the caller and the row stays. Through `Remote.handle` the client gets `Request failed.`, the throw as its `cause`.
     * A function it returns runs after the delete, awaited before the delete resolves - inside a transaction, after commit and never after a rollback.
     * A throw or rejection from that function is logged with `console.error`, never rejecting the delete.
     * A promise is awaited; any other return value is ignored.
     */
    delete?: (row: Columns<T>) => unknown;
  }

  export {
    Async,
    Class,
    Columns,
    Compat,
    Conflict,
    Connection,
    Id,
    Constraint,
    Insert,
    Instance,
    Filter,
    List,
    On,
    Query,
    Rule,
    Update
  }
}

async function reject(): Promise<never> {
  throw new Error("No database connection. Please set Type.connection to a valid Connection instance.");
}

class NotReady extends Connection {
  select(){
    return reject();
  }

  insert(){
    return reject();
  }

  update(){
    return reject();
  }

  remove(){
    return reject();
  }
}

let DETACHED: Connection | undefined;

const HANDLED = new WeakSet<object>();
const AWAITED = new WeakSet<Type>();
const PENDING = new WeakSet<Type>();
const FRESH = 1000;

let written = 0;

async function decode(type: typeof Type, row: Record<string, any>, partial?: boolean) {
  const values: Record<string, unknown> = {};

  for (const field of type.fields.values())
    if (!partial || field.column in row)
      values[field.key] = await field.get(row[field.column] ?? undefined, row);

  return values;
}

function journal(entity: Type) {
  return (entity.constructor as typeof Type).connection._journal();
}

function track(entity: Type, values: Record<string, unknown>) {
  const record = journal(entity);

  if (!record || PENDING.has(entity))
    return;

  const before: Record<string, unknown> = {};

  PEEK.add(entity.is);

  try {
    for (const key in values)
      before[key] = (entity as any)[key];
  }
  finally {
    PEEK.delete(entity.is);
  }

  record.undo.push(() => {
    const key = slot(entity.id);

    settle(entity, before);
    rekey(entity, key);
  });
}

function settle(entity: Type, values: Record<string, unknown>) {
  const changed = Object.fromEntries(Object.entries(values).filter(([key, next]) => (
    !(next instanceof Date && +next === +(peek(entity, key) as Date))
  )));

  return write(() => (Model.prototype.set as Function).call(entity, changed) as Model.Updated<Type>);
}

async function receive(connection: Type.Connection, { table, op, id, row }: Connection.Change) {
  for (const [type, loaded] of connection._loaded) {
    if (type.ref !== table)
      continue;

    const primary = type.fields.get("id")!;
    const key = slot(await primary.get(id));
    const entity = loaded.get(key);

    if (!entity || op == "insert")
      continue;

    if (op == "delete") {
      evict(loaded, key, entity);
      continue;
    }

    const [current = {}] = row ? [row] : await connection.select(table, match(primary, id), 1);
    settle(entity, await decode(type, current, true));
  }
}

class Identity extends Map<unknown, Type> {
  get(key: unknown) {
    const entity = super.get(key);

    if (entity && entity.get(null)) {
      this.delete(key);
      return;
    }

    return entity;
  }
}

function register(type: typeof Type){
  const { connection } = type;
  const types = connection._identity();
  let map = types.get(type);

  if (!map) {
    if (!types.size && types === connection._loaded && connection.subscribe && !connection.get(null))
      connection.set(null, connection.subscribe(change => receive(connection, change)));

    types.set(type, map = new Identity());
  }

  return map;
}

const VIEWS = new WeakMap<typeof Type, boolean>();

function adds(type: typeof Type, parent: typeof Type) {
  const base = parent === Type ? ["id"] : [...parent.fields.keys()];

  return [...type.fields.keys()].some(key => !base.includes(key));
}

function view(type: typeof Type): boolean {
  let is = VIEWS.get(type);

  if (is === undefined) {
    const parent = Object.getPrototypeOf(type) as typeof Type;

    VIEWS.set(type, false);

    try {
      is = parent !== Type && !adds(type, parent) && (view(parent) || adds(parent, Object.getPrototypeOf(parent)));
    }
    catch (error) {
      VIEWS.delete(type);
      throw error;
    }

    VIEWS.set(type, is);
  }

  return is;
}

VIEW.of = type => view(type as typeof Type);

const RULED = ["read", "write", "insert", "update", "delete"];

function root(type: typeof Type): typeof Type {
  return !LISTED.has(type) && view(type) ? root(Object.getPrototypeOf(type)) : type;
}

function shared(type: typeof Type) {
  for (const [other, loaded] of type.connection._identity())
    if (loaded.size && other.ref === type.ref)
      return true;

  return false;
}

function drop(type: typeof Type, key: unknown) {
  written++;

  for (const [, entity] of siblings(type, key))
    retire(entity, key);
}

function siblings(type: typeof Type, key: unknown) {
  const found: [typeof Type, Type][] = [];

  for (const [other, loaded] of type.connection._identity()) {
    const entity = other.ref === type.ref && loaded.get(key);

    if (entity)
      found.push([other, entity]);
  }

  return found;
}

function slot(id: unknown) {
  return Array.isArray(id) ? JSON.stringify(id) : id;
}

function locate(type: typeof Type, id: unknown): Connection.Key {
  return type.fields.get("id")!.parts && typeof id == "string" ? JSON.parse(id) : id as Connection.Key;
}

function rekey(entity: Type, before: unknown) {
  const { loaded } = entity.constructor as typeof Type;
  const after = slot(entity.id);

  if (after !== before) {
    loaded.delete(before);
    loaded.set(after, entity);
  }
}

function retire(entity: Type, key: unknown) {
  const { loaded } = entity.constructor as typeof Type;
  const record = journal(entity);

  if (record)
    record.done.push(() => evict(loaded, key, entity));
  else
    evict(loaded, key, entity);
}

function evict(loaded: Map<unknown, Type>, key: unknown, entity: Type) {
  loaded.delete(key);
  entity.set(null);
}

function exists(entity: Type) {
  const { name } = entity.constructor;

  if (entity.get(null))
    throw new Error(`${name} ${entity.id} was deleted.`);

  if (PENDING.has(entity))
    throw new Error(`${name} is not loaded yet.`);
}

function awaitable<T extends Type>(entity: T): Type.Async<T> {
  function then(this: T, resolve?: (value: T) => unknown, reject?: (reason: unknown) => unknown){
    AWAITED.add(entity);

    return entity.get(() => {}).then(() => {
      delete (entity as any).then;
      return this;
    }).then(resolve, reject);
  }

  Object.defineProperty(entity, "then", { configurable: true, value: then });
  const loaded = () => PENDING.delete(entity);

  PENDING.add(entity);
  entity.get(() => {}).then(loaded, loaded);

  return entity as Type.Async<T>;
}

/**
 * Base class of an entity - a Model whose fields are columns and whose statics query its table.
 *
 * Statics resolve plain frozen rows. Instances are read-only references from `get(id)`, `new(values)` or a relation; write with `await entity.set(patch)`.
 * The table is the class name in snake case unless `static table` is set, or the class is bound under a key.
 * A subclass adding no fields shares its parent's table - see `table`.
 *
 * @example
 * class User extends Type {
 *   name = str();
 *   email = str(unique);
 * }
 */
abstract class Type extends Model {
  /** Primary key - an incrementing integer unless redeclared with `key()`. */
  id: Optional<string | number> = num({ primary: true, increment: true });

  static get loaded(){
    return register(this);
  }

  /**
   * This entity's row - frozen, by property, a relation as its id.
   *
   * Reads a relation's id without loading it. Assigning throws.
   */
  get columns(): Type.Columns<this> {
    const columns: Record<string, unknown> = {};
    const { fields } = this.constructor as typeof Type;

    PEEK.add(this.is);

    try {
      for (const key of fields.keys())
        columns[key] = (this as any)[key];
    }
    finally {
      PEEK.delete(this.is);
    }

    return Object.freeze(columns) as Type.Columns<this>;
  }

  set columns(_: unknown) {
    throw new Error(`${this}.columns is read-only.`);
  }

  /** Runs before `delete()` removes the row - a throw cancels it. Not called by the static `delete`. */
  protected async onDelete?(): Promise<void>;

  set(): Model.Updated<this>;
  /**
   * Write a patch to the row, then settle it into this entity.
   *
   * Resolves the keys that changed. `null` clears a nullable column. Columns with an `update` option are written too.
   * A patch naming no column with a value writes nothing and resolves no keys.
   * Rejects for a fixed column, a deleted entity, or one still loading. Inside a transaction a rollback restores the entity.
   *
   * @example
   * await user.set({ age: 28 });
   */
  set(patch: Type.Update<this>): Model.Updated<this>;
  set(callback: Model.OnEvent<this>): () => boolean;
  set(key: Model.Event<this>): Model.Updated<this>;
  set(status: null): void;
  set<K extends Model.Event<this>>(event: K | null, callback: Model.OnEvent<this>): () => boolean;
  set(arg1?: unknown, arg2?: unknown): unknown {
    if (!arg1 || typeof arg1 != "object")
      return (super.set as Function)(arg1, arg2);

    const updated: Model.Event<this>[] = [];
    const done = persist(this.is, arg1 as Type.Update<Type>);

    return Object.assign(updated, {
      then: done.then.bind(done)
    }) as unknown as Model.Updated<this>;
  }

  /**
   * Delete this entity's row, then destroy the entity.
   *
   * Calls `onDelete` first. Inside a transaction the entity is destroyed on commit. Rejects when already deleted or still loading.
   */
  async delete() {
    exists(this);

    const type = this.constructor as typeof Type;
    const { connection, ref } = type;

    if (typeof this.onDelete === "function")
      await this.onDelete();

    await connection.remove(ref, locate(type, this.id));
    drop(type, slot(this.id));
  }

  /** Schema qualifying the table, as `schema.table`. */
  static schema?: string;
  /**
   * Values every row of this class holds - merged into inserts and into every query filter.
   *
   * Scopes a subclass to part of a shared table - a subclass without fields of its own takes its parent's `table`.
   * Reads by id (`get(id)`) are scoped; writes by id (`update(id)`, `delete(id)`) and instance writes (`set`, `delete`) are not.
   * `Insert` still types the fields as required.
   *
   * @example
   * static table = "user";
   * static subset = { role: "admin" };
   */
  static subset?: Record<string, unknown>;
  /**
   * The connection this class reads and writes through.
   *
   * Set by `Connection.new([...])`, or assigned: `static connection = Memory.new()`.
   * A class binds to one connection - listing it in a second `new`, or after it joined one, throws.
   * Unset, the class joins the connection created last on first use, while it is open and has no `sync` - a `Memory`.
   * Otherwise every statement rejects with `No database connection`.
   */
  static get connection(): Type.Connection {
    const found = this !== Type && ambient(this);

    if (found)
      return found;

    if (!DETACHED)
      forget(DETACHED = NotReady.new());

    return DETACHED;
  }

  static set connection(value: Type.Connection) {
    Object.defineProperty(this, 'connection', { value, writable: true, configurable: true });
  }

  /**
   * Table name - unless assigned, the key the class is bound under in snake case, else the class name.
   *
   * A key survives minification where a class name does not - bind with `Connection.new({ User })` to keep the default.
   * A subclass that declares no fields of its own is a view - it takes its parent's table, and `get(id)` reuses a row loaded or loading through the parent or another of its views.
   * The parent must declare fields - a base holding only statics is not a table.
   * A class listed in `Connection.new` is never a view - listing one beside a class it would view throws, unless it sets `table`.
   * Under ambient binding, give a fieldless subclass of a base with columns its own `table`.
   */
  static get table(): string {
    if (!LISTED.has(this) && view(this))
      return (Object.getPrototypeOf(this) as typeof Type).table;

    return underscore(NAMED.get(this) ?? this.name);
  }

  static set table(value: string) {
    Object.defineProperty(this, 'table', { value, writable: true });
  }

  /** Model's `on` - register a setup handler for every instance of this class and its subclasses. */
  static on<T extends Type>(this: Type.Class<T>, setup: NonNullable<Model.On<T>["setup"]>): () => boolean;

  /**
   * Register rules and hooks for this class and its subclasses, beside Model's lifecycle stages - returns a remover.
   *
   * `read` and `write` say what `Remote.handle` serves: every registration on a class or one it extends must pass, and their filters combine.
   * `insert` runs around an insert, `update` and `delete` around a write by id, on whichever connection binds the class, each registration in order;
   * with `update` or `delete` registered, the write selects its row first.
   *
   * @example
   * User.on({
   *   read(){
   *     return true;
   *   },
   *
   *   delete(row){
   *     if (row.id == 1)
   *       throw new Error("The first user stays.");
   *
   *     return () => console.log("deleted", row.id);
   *   }
   * });
   */
  static on<T extends Type>(this: Type.Class<T>, handler: Type.On<T>): () => boolean;

  static on<T extends Type>(this: Type.Class<T>, handler: Type.On<T> | NonNullable<Model.On<T>["setup"]>){
    for (const key of ["read", "write"] as const)
      if (typeof handler != "function" && handler[key] !== undefined && typeof handler[key] != "function")
        throw new Error(`${this.name}.on takes ${key} as a function returning a rule.`);

    const stop = (Model.on as Function).call(this, handler) as () => boolean;

    if (typeof handler == "function" || !RULED.some(key => key in handler))
      return stop;

    const entry = { type: this, handler };

    REGISTERED.add(entry);

    return () => [stop(), REGISTERED.delete(entry)].includes(true);
  }

  static get ref() {
    const { schema, table } = this;
    return schema ? `${schema}.${table}` : table;
  }

  static get fields(): Map<string, Field> {
    let fields = FIELDS.get(this);

    if (!fields) {
      (Model.new as Function).call(this).set(null);
      fields = FIELDS.get(this)!;
    }

    return fields;
  }

  /** Model's context lookup - the instance of this class in context; throws when there is none. */
  static get<T extends Type>(this: Model.Extends<T>): T;
  /** Model's context lookup - `undefined` when there is none. */
  static get<T extends Type>(this: Model.Extends<T>, required: false): T | undefined;
  /**
   * Reference an entity by id - synchronous, through the identity map.
   *
   * Returns the loaded entity, or a placeholder whose columns suspend until its row lands. Concurrent calls share one instance.
   * Await it for the loaded entity. A missing row rejects with `No <Class> found with id <id>`.
   * A composite key takes its tuple or its `id` string.
   *
   * @example
   * const user = User.get(1);
   * user.get(({ name }) => console.log(name));
   * await user;
   */
  static get<T extends Type>(this: Model.Extends<T>, id: Type.Id<T>): Type.Async<T>;
  static get<T extends Type>(this: Model.Extends<T>, id?: Type.Id<T> | false): T | undefined {
    if (typeof id != "number" && typeof id != "string" && !Array.isArray(id))
      return super.get(id as false) as T | undefined;

    return Context.get(this, () => reference(this as unknown as Type.Class<T>, id));
  }

  /**
   * Encode property values as a row keyed by column.
   *
   * Validates and fills fallbacks. `partial` encodes only the keys given plus `update` values, for an update.
   */
  protected static async prepare<T extends Type>(
    this: Type.Class<T>,
    data: Update<T>,
    partial?: boolean
  ){
    const row: Record<string, any> = {};

    for (const field of this.fields.values())
      await field.apply(row, data, partial);

    return row;
  }

  /**
   * Insert a row and return its entity at once.
   *
   * Columns suspend until the row lands; await it for the entity with `id` and defaults. A failed insert destroys it and rejects.
   * Inside a transaction a rollback destroys it. For the row alone use `insert`.
   *
   * @example
   * const ann = await User.new({ name: "Ann" });
   * await ann.set({ age: 28 });
   */
  static new<T extends Model>(this: Model.Type<T>, values: T extends Type ? Type.Insert<T> : never): Type.Async<T> {
    const type = this as unknown as typeof Type;

    return awaitable(placeholder(() => (Model.new as Function).call(type, async (entity: Type) => {
      const { loaded } = type;

      try {
        const row = await type.prepare({ ...values, ...type.subset } as Type.Update<Type>);
        const inserted = await type.connection.insert(type.ref, row, true);

        settle(entity, await decode(type, inserted));
        loaded.set(slot(entity.id), entity);
        journal(entity)?.undo.push(() => evict(loaded, slot(entity.id), entity));
      }
      catch (error) {
        if (AWAITED.has(entity))
          HANDLED.add(error as object);

        throw error;
      }
    }) as T & Type));
  }

  /**
   * Update one row by id.
   *
   * Settles the change into every loaded entity of the row, views included. Columns with an `update` option are written too. Throws for a fixed column.
   * A missing row is not an error.
   */
  static async update<T extends Type>(this: Type.Class<T>, id: Type.Id<T>, data: Type.Update<T>): Promise<void>;
  /**
   * Update every row matching a filter, resolving how many changed.
   *
   * Throws on an empty filter or a fixed column. Loaded entities among them settle the change.
   */
  static async update<T extends Type>(this: Type.Class<T>, where: Type.Filter<T>, data: Type.Update<T>): Promise<number>;
  static async update<T extends Type>(this: Type.Class<T>, id: Type.Id<T> | Type.Filter<T>, data: Type.Update<T>): Promise<void | number> {
    if (isQuery(id))
      return updateWhere(this, id, data);

    const { connection, ref } = this;
    const row = await this.prepare(data, true);

    register(this);
    await connection.update(ref, locate(this, id), row);
    written++;
    await spread(this, slot(id), row);
  }

  /** Insert a row unless one exists - resolves the stored row, `undefined` when the existing one is left. */
  static async insert<T extends Type>(this: Type.Class<T>, data: Type.Insert<T>, options: Type.Conflict<T> & { conflict: "ignore" }): Promise<Type.Columns<T> | undefined>;
  /**
   * Insert a row, resolving it as stored - `id`, defaults and generated values included.
   *
   * With `conflict: "update"` an existing row takes the columns given; with `"replace"` every column, omitted ones reset.
   * Fixed and `keep` columns stay; columns with an `update` option take that value. `on` names the properties identifying the row.
   * The change settles into a loaded entity.
   *
   * @example
   * await User.insert({ name: "Ann", email: "ann@example.com" });
   * await User.insert(row, { conflict: "update", on: "email" });
   */
  static async insert<T extends Type>(this: Type.Class<T>, data: Type.Insert<T>, options?: Type.Conflict<T> & { conflict: "update" | "replace" }): Promise<Type.Columns<T>>;
  /** Insert with a conflict mode chosen at runtime - `undefined` when `"ignore"` leaves an existing row. */
  static async insert<T extends Type>(this: Type.Class<T>, data: Type.Insert<T>, options: Type.Conflict<T>): Promise<Type.Columns<T> | undefined>;
  static async insert<T extends Type>(this: Type.Class<T>, data: Type.Insert<T>, options?: Type.Conflict<T>){
    const { connection, fields, ref, subset } = this;
    const given = { ...data, ...subset } as Type.Update<T>;
    const input = await this.prepare(given);
    const set = options && options.conflict != "ignore" ? await this.prepare({}, true) : {};

    register(this);

    const inserted = await connection.insert(ref, input, true, options && conflict(this, given, set, options));

    written++;

    if (!inserted)
      return;

    const columns = await row(fields, inserted) as Type.Columns<T>;

    await spread(this, slot(columns.id), inserted);

    return columns;
  }

  /**
   * Delete one row by id, destroying its loaded entity.
   *
   * A missing row is not an error; `onDelete` does not run.
   */
  static async delete<T extends Type>(this: Type.Class<T>, id: Type.Id<T>): Promise<void>;
  /**
   * Delete every row matching a filter, resolving how many.
   *
   * Throws on an empty filter. Loaded entities among them are destroyed; `onDelete` does not run.
   */
  static async delete<T extends Type>(this: Type.Class<T>, where: Type.Filter<T>): Promise<number>;
  static async delete<T extends Type>(this: Type.Class<T>, id: Type.Id<T> | Type.Filter<T>): Promise<void | number> {
    if (isQuery(id))
      return deleteWhere(this, id);

    const { connection, ref } = this;

    register(this);
    await connection.remove(ref, locate(this, id));
    drop(this, slot(id));
  }

  /**
   * The live entities matching a filter, as a list that loads on first use - nothing is selected here.
   *
   * Await it for the loaded list, or read it in an effect or component, where it suspends.
   * `true` matches every row. Throws without a filter. Filters and orders as `query` does.
   * `limit` caps what it loads - `0` loads nothing, `Infinity` every match.
   *
   * @example
   * const admins = await User.where({ admin: true });
   * const everyone = await User.where(true);
   * const count = await User.where({ admin: true }).count();
   */
  static where<T extends Type, F extends Type.Filter<T> = {}>(
    this: Type.Class<T>,
    where: (F & Type.Filter<T>) | true,
    limit?: number
  ): Type.List<T, Fills<F>> & PromiseLike<Type.List<T, Fills<F>>> {
    return held(this, given(this, where), limit);
  }

  /** Count rows matching a filter - the whole table when omitted. */
  static async count<T extends Type>(this: Type.Class<T>, where: Type.Filter<T> = {}): Promise<number> {
    const constraints = await conditions(this, where, true);

    return await matching(this, constraints);
  }

  /** The live entity matching a filter - `undefined` when `expect` is false and none matches. */
  static async one<T extends Type>(this: Type.Class<T>, where: Type.Filter<T> | undefined, expect: boolean): Promise<T | undefined>;
  /** The newest entity by the class's default order, or `undefined` when the table is empty. */
  static async one<T extends Type>(this: Type.Class<T>, expect: false): Promise<T | undefined>;
  /**
   * The live entity matching a filter; rejects when none matches.
   *
   * Loads as `load(where, 1)` does - a loaded entity settles the fetched row and is returned as is.
   * Without a filter, the newest by the class's default order; a class without one throws. Use `get(id)` for an id.
   *
   * @example
   * const admin = await User.one({ role: "admin" });
   */
  static async one<T extends Type>(this: Type.Class<T>, where?: Type.Filter<T>, expect?: true): Promise<T>;
  static async one<T extends Type>(this: Type.Class<T>, where?: Type.Filter<T> | false, expect?: boolean){
    if (where === false) {
      where = undefined;
      expect = false;
    }

    if (where !== undefined && !isQuery(where))
      throw new Error(`${this.name}.one() takes a filter - use get(id) for an id.`);

    if (!(where = newest(this, where)))
      throw new Error(`${this.name}.one() needs a filter - it has no created() column or incrementing id to order by.`);

    const [entity] = await this.load(where, 1);

    if (!entity && expect !== false)
      throw new Error(`No ${this.name} found with: \n${JSON.stringify(where, null, 2)}\n`);

    return entity;
  }

  /**
   * A `Query` over this table selecting what the callback returns.
   *
   * `self` is the table's columns; `where` is the `Query` function. Needs a connection with `prepare`.
   *
   * @example
   * const names = await User.query((user, where) => {
   *   where(user.admin).equal(true);
   *   return user.name;
   * });
   */
  static query<T extends Type, R extends {}>(
    this: Type.Class<T>,
    where: (self: Query.From<T>, where: Query.Where) => R
  ): Query.Selects<R>;
  /** A `Query` over this table selecting its rows - the callback only adds conditions. */
  static query<T extends Type>(
    this: Type.Class<T>,
    where: (self: Query.From<T>, where: Query.Where) => void
  ): Query.Selects<Query.From<T>>;
  /**
   * A read of rows matching a filter, as frozen columns - no entities. Selects when awaited or iterated.
   *
   * Newest first unless the filter orders with `asc()` / `desc()`: by a `created()` column then id - by id within a millisecond when ids are not incrementing - else an incrementing id, else unordered.
   * With a `limit`, ties break by id.
   * `from` as a row of this read resumes after it - a row passed through JSON works. Resuming rejects when that row has no value in an order column, or the order is a composite key.
   * Runs on any connection - it needs only `select`.
   *
   * @example
   * await User.query({ name: [isLike("G%"), asc()], age: greaterThan(17) });
   * const latest = await User.query({ admin: true }, 20);
   * for await (const batch of User.query({ admin: true }, 100))
   *   batch.forEach(send);
   */
  static query<T extends Type>(
    this: Type.Class<T>,
    where?: Type.Filter<T>,
    limit?: number,
    from?: Type.Columns<T>
  ): Type.Query<T>;
  static query(this: Type.Class, where?: Type.Filter<any> | ((self: any, where: Query.Where) => unknown), limit?: number, from?: Type.Columns<any>){
    if (typeof where != "function")
      return scope(this, where, limit, from ? { after: from } : {});

    return Query(from => {
      const self = from(this);
      return where(self, from) || self;
    });
  }

  /** Select and decode rows - the path under `query`. */
  protected static async fetch<T extends Type>(
    this: Type.Class<T>,
    from?: Type.Constraint[] | Type.Filter<T>,
    limit?: number,
    offset?: number
  ){
    const rows = await select(this, from, limit, offset);
    return Promise.all(rows.map(raw => row(this.fields, raw) as Promise<Type.Columns<T>>));
  }

  /**
   * Find live entities matching a filter - one select for the whole call.
   *
   * Filters and orders as `query` does. A loaded entity settles its fetched row and is returned as is; others are created and loaded.
   * Omit `limit`, or pass `Infinity`, for every match. A `limit` of `0` loads nothing, without a select.
   *
   * @deprecated Use `where` - `await Class.where(filter, limit)` resolves the same entities, as a list.
   *
   * @example
   * const posts = await Post.load({ author: user }, 20);
   * await posts[0].set({ title: "Hello" });
   */
  static async load<T extends Type>(
    this: Type.Class<T>,
    where?: Type.Filter<T>,
    limit?: number,
    offset?: number
  ): Promise<T[]> {
    if (limit === 0)
      return [];

    const rows = await select(this, where, limit === Infinity ? undefined : limit, offset);

    return Promise.all(rows.map(async raw => {
      const values = await decode(this, raw);
      const { loaded } = this;
      const key = slot(values.id);
      let entity = loaded.get(key) as T | undefined;

      if (entity) {
        track(entity, values);
        settle(entity, values);
      }
      else
        loaded.set(key, entity = write(() => (Model.new as Function).call(this, values) as T));

      await spread(this, key, raw, entity);

      return entity;
    }));
  }
}

async function select(
  type: typeof Type,
  from?: Type.Constraint[] | Type.Filter<any>,
  limit?: number,
  offset: number = 0
){
  const { connection, subset, ref } = type;
  const constraints = Array.isArray(from) ? [...from] : buildConstraints({ ...from, ...subset });
  const query = [] as Type.Constraint[];

  if (limit)
    constraints.push(...settled(type, constraints));
  else if (!Array.isArray(from))
    constraints.push(...ordering(type, constraints));

  for (let [key, op, value] of constraints) {
    const field = type.fields.get(key);

    if (field?.parts) {
      if (op != "=" && op != "asc" && op != "desc")
        throw new Error(`${type.name}.${key} is a composite key and can only be matched or ordered.`);

      const parts = locate(type, value) as unknown[];

      for (const [i, part] of field.parts.entries())
        query.push([part.column, op, op == "=" ? await part.set(parts[i], true) : undefined]);
    }
    else if (field) {
      const computed = BARE.has(op) ? undefined : op.includes("LIKE") ? value : Array.isArray(value)
        ? Promise.all(value.map(v => field.set(present(v), true)))
        : field.set(present(value), true);

      query.push([field.column, op, await computed]);
    }
  }

  register(type);

  return connection.select(ref, query, limit, offset);
}

const BARE = new Set(["asc", "desc", "IS NULL", "IS NOT NULL"]);

const ordered = ([, op]: Type.Constraint) => op == "asc" || op == "desc";

function ordering(type: typeof Type, constraints: Type.Constraint[]): Type.Constraint[] {
  return constraints.some(ordered) ? [] : buildConstraints(newest(type) || {});
}

function settled(type: typeof Type, constraints: Type.Constraint[]): Type.Constraint[] {
  const added = ordering(type, constraints);
  const order = [...constraints, ...added].filter(ordered);

  if (!order.some(([key]) => key == "id"))
    added.push(["id", order.length ? order[0][1] : "desc", undefined]);

  return added;
}

interface Cursor {
  after?: Record<string, any>;
  done?: boolean;
}

interface Batch<T extends Type> {
  rows: Type.Columns<T>[];
  next: Cursor;
}

const plain = (value: unknown) =>
  value !== null && !Array.isArray(value) && !(value instanceof Where && (value.op != "=" || value.skip));

function narrow(own: Type.Filter<any> = {}, more?: Type.Filter<any>){
  const merged: Record<string, any> = { ...more };

  for (const key in own) {
    const value = own[key];
    const extra = merged[key];

    if (value !== undefined)
      merged[key] = extra === undefined || plain(value) ? value : [value, extra].flat();
  }

  return merged;
}

function equalities(type: typeof Type, where: Type.Filter<any>){
  const filled: Record<string, unknown> = {};

  for (const key in where) {
    let value = where[key] as unknown;

    if (value === undefined || !plain(value))
      continue;

    if (value instanceof Where)
      value = value.value;

    if (value instanceof Type || typeof value != "object" || (value as { id?: unknown }).id != null || !("entity" in type.fields.get(key)!))
      filled[key] = value;
  }

  return filled;
}

const identity = (value: unknown) =>
  value instanceof Date ? value.getTime() :
  value instanceof Object && "id" in value ? value.id :
  value;

function filled(type: typeof Type, where: Type.Filter<any>, data: Record<string, any>){
  const fixed = equalities(type, where);

  for (const key in fixed)
    if (data[key] !== undefined && identity(data[key]) !== identity(fixed[key]))
      throw new Error(`${type.name}.insert() was given ${key}, which its filter sets to another value.`);

  return { ...data, ...fixed };
}

function scope<T extends Type>(type: Type.Class<T>, where: Type.Filter<T> | undefined, limit: number | undefined, from: Cursor): Type.Query<T> {
  if (limit === Infinity)
    limit = undefined;

  const step = async (cursor: Cursor): Promise<Batch<T>> => {
    const rows = cursor.done || limit === 0 ? [] : await page(type, where, limit, cursor);

    return {
      rows,
      next: {
        after: rows[rows.length - 1],
        done: !limit || rows.length < limit
      }
    };
  };

  const members = {
    query: (more?: Type.Filter<T>, max = limit, start?: Type.Columns<T>): Type.Query<T> =>
      scope(type, narrow(where, more) as Type.Filter<T>, max, start === undefined ? from : { after: start }),
    async *[Symbol.asyncIterator](){
      for (let batch = await step(from); batch.rows.length; batch = await step(batch.next))
        yield batch.rows;
    }
  };

  return thenable(() => step(from).then(batch => batch.rows), members);
}

class Entities<T> extends Array<T> {
  static get [Symbol.species](){
    return Array;
  }
}

const FOLLOWED = new FinalizationRegistry<Map<Type, () => unknown>>(stops => stops.forEach(stop => stop()));

function given(type: typeof Type, where: unknown): Type.Filter<any> {
  if (where === true)
    return {};

  if (!where)
    throw new Error(`${type.name}.where() needs a filter - pass true for every row.`);

  return where;
}

function shifted(list: unknown[], from: number){
  for (let index = from; index <= list.length; index++)
    event(list, String(index));

  event(list, "length");
}

function follow(held: WeakRef<Type[]>, item: Type){
  return listener(item, key => {
    const list = held.deref();

    if (!list)
      return null;

    const index = list.indexOf(item);

    if (key === null) {
      list.splice(index, 1);
      shifted(list, index);
    }
    else if (typeof key == "string")
      event(list, String(index));
  });
}

function position(type: typeof Type, where: Type.Filter<any>, list: Record<string, any>[], item: Record<string, any>){
  const constraints = buildConstraints(where);
  const order = [...constraints, ...ordering(type, constraints)].filter(ordered);

  if (order.length != 1)
    return 0;

  const [key, op] = order[0];
  const value = item[key];
  const index = list.findIndex(other => op == "asc" ? other[key] > value : other[key] <= value);

  return index < 0 ? list.length : index;
}

function held<T extends Type>(type: Type.Class<T>, where: Type.Filter<T>, limit?: number, renews?: boolean): Type.List<T, any> & PromiseLike<Type.List<T, any>> {
  const list = new Entities<T>();
  const weak = new WeakRef<Type[]>(list);
  const stops = new Map<Type, () => unknown>();
  let ready = false;
  let loaded = 0;
  let due = false;
  let renewing = false;
  let pending: Promise<unknown> | undefined;

  const add = (item: T, index: number) => {
    list.splice(index, 0, item);
    stops.set(item, follow(weak, item));
  };

  const signal = (key: string) => {
    try {
      event(list, key);
    }
    catch (error) {
      console.error(error);
    }
  };

  const renew = () => {
    renewing = true;
    pending = (async () => {
      let items: T[];
      let mark: number;

      do {
        mark = written;
        items = await type.load(where, limit);
      }
      while (mark != written);

      const before = [...list];
      const found = new Set(items);

      for (const item of before)
        if (!found.has(item)) {
          stops.get(item)!();
          stops.delete(item);
        }

      list.length = 0;

      for (const item of items)
        if (stops.has(item))
          list.push(item);
        else
          add(item, list.length);

      if (before.length != items.length || items.some((item, index) => before[index] !== item)) {
        for (let index = Math.max(before.length, items.length); index--;)
          signal(String(index));

        signal("length");
      }
    })().catch(() => {
      const size = list.length;

      stops.forEach(stop => stop());
      stops.clear();
      list.length = 0;
      ready = false;
      pending = undefined;

      for (let index = size; index--;)
        signal(String(index));

      signal("length");
    }).finally(() => {
      renewing = false;
    });
  };

  const load = () => {
    if (!pending) {
      pending = type.load(where, limit).then(items => {
        items.forEach(add);
        ready = true;
        loaded = Date.now();
        return proxy;
      }, error => {
        pending = undefined;
        throw error;
      });
      pending.catch(() => {});
    }

    return pending;
  };

  Object.defineProperties(list, {
    where: {
      value: (more: unknown, max = limit) => held(type, narrow(where, given(type, more)) as Type.Filter<T>, max)
    },
    query: {
      value: (more?: Type.Filter<T>, max = limit, from?: Type.Columns<T>) =>
        scope(type, narrow(where, more) as Type.Filter<T>, max, from ? { after: from } : {})
    },
    one: {
      value: (more?: Type.Filter<T> | false, expect?: boolean) =>
        type.one(narrow(where, more || undefined) as Type.Filter<T>, (more !== false && expect) as true)
    },
    count: {
      value: (more?: Type.Filter<T>) => type.count(narrow(where, more) as Type.Filter<T>)
    },
    insert: {
      value: async (entry: T | object) => {
        const item: T = entry instanceof Type ? entry : await (type.new as Function).call(type, filled(type, where, entry));

        await Promise.allSettled([pending]);

        if (ready && !list.includes(item)) {
          const index = position(type, where, list, item);

          add(item, index);
          shifted(list, index);
        }

        return item;
      }
    }
  });

  const { listeners } = observer(list, true);

  if (renews)
    listeners.set = function(key, value){
      due ||= !this.size;
      return Map.prototype.set.call(this, key, value);
    };

  FOLLOWED.register(list, stops);

  const proxy: any = new Proxy(list, {
    get(target, key, receiver){
      if (key == "then")
        return ready ? undefined : (done: any, failed: any) => load().then(done, failed);

      if (key == "length" || typeof key == "string" && /^\d+$/.test(key)) {
        if (!ready)
          throw load();

        if (due && listeners.size) {
          due = false;

          if (!renewing && Date.now() - loaded >= FRESH)
            renew();
        }
      }

      const value = Reflect.get(target, key, receiver);

      return typeof key == "symbol" ? value : touch(receiver, key, value);
    }
  });

  return proxy;
}

async function page<T extends Type>(type: Type.Class<T>, where: Type.Filter<T> | undefined, limit: number | undefined, { after }: Cursor){
  if (!after)
    return type["fetch"](where, limit);

  const filter = buildConstraints({ ...where, ...type.subset });
  const base = [...filter, ...settled(type, filter)];
  const order = base.filter(([, op]) => op == "asc" || op == "desc");

  if (order.some(([key]) => after[key] == null || type.fields.get(key)?.parts))
    throw new Error(`${type.name}.query() cannot resume after a row without ${order.map(([key]) => key).join(", ")}.`);

  const rows: Type.Columns<T>[] = [];

  for (let level = order.length; level-- && (!limit || rows.length < limit);) {
    const [key, op] = order[level];
    const pivot: Type.Constraint[] = order.slice(0, level).map(([key]) => [key, "=", after[key]]);

    pivot.push([key, op == "asc" ? ">" : "<", after[key]]);
    rows.push(...await type["fetch"]([...base, ...pivot], limit && limit - rows.length));
  }

  return rows;
}

function newest(type: typeof Type, where?: Type.Filter<any>): Type.Filter<any> | undefined {
  if (where && Object.values(where).some(value => value !== undefined))
    return where;

  for (const field of type.fields.values())
    if (RECENT in field)
      return { [field.key]: desc(), id: desc() };

  if (type.fields.get("id")!.increment)
    return { id: desc() };
}

function reference<T extends Type>(type: Type.Class<T>, id: Type.Id<T>): T {
  const { loaded } = type;
  const key = slot(id);
  const cached = loaded.get(key);

  if (cached)
    return cached as T;

  let kin: Type | undefined;

  for (const [other, sibling] of type.subset ? [] : siblings(type, key))
    if (root(other) === root(type) && !sibling.get(null)) {
      if (PENDING.has(sibling)) {
        kin ??= sibling;
        continue;
      }

      const entity = write(() => (Model.new as Function).call(type, sibling.columns) as T);

      loaded.set(key, entity);
      return entity;
    }

  const { parts } = type.fields.get("id")!;
  const values = parts ? Object.fromEntries(parts.map((part, i) => [part.key, (locate(type, id) as unknown[])[i]])) : { id };
  const entity = placeholder(() => (Model.new as Function).call(type, values, load) as T);

  async function load(){
    try {
      if (kin && await kin.get(() => {}).then(() => !kin!.get(null), () => false)) {
        settle(entity, kin.columns);
        return;
      }

      const [row] = await select(type, { id: equal(id) }, 1);

      if (!row) {
        const error = new Error(`No ${type.name} found with id ${id}`);

        HANDLED.add(error);
        throw error;
      }

      settle(entity, await decode(type, row));
    }
    catch (error) {
      if (loaded.get(key) === entity)
        loaded.delete(key);

      throw error;
    }
  }

  loaded.set(key, entity);

  return awaitable(entity);
}

async function persist(entity: Type, patch: Type.Update<Type>) {
  exists(entity);

  const type = entity.constructor as typeof Type;

  if (!Object.entries(patch).some(([key, value]) => value !== undefined && type.fields.has(key)))
    return settle(entity, {});

  const row = await type["prepare"](patch, true);
  const key = slot(entity.id);

  await type.connection.update(type.ref, locate(type, entity.id), row);
  written++;

  const values = await decode(type, row, true);

  track(entity, values);

  const updated = settle(entity, values);

  rekey(entity, key);
  await spread(type, key, row, entity);

  return updated;
}

async function spread(type: typeof Type, key: unknown, row: Record<string, unknown>, except?: Type) {
  for (const [other, entity] of siblings(type, key))
    if (entity !== except) {
      const values = await decode(other, row, true);

      track(entity, values);
      settle(entity, values);
      rekey(entity, key);
    }
}

function conflict<T extends Type>(type: typeof Type, given: Record<string, unknown>, set: Record<string, unknown>, options: Type.Conflict<T>) {
  const { fields } = type;
  const column = (key: unknown) => fields.get(key as string)!.column;
  const on = options.on ? [options.on].flat().map(column) : columns(fields.get("id")!);
  const keep = (options.keep || []).map(column);

  if (options.conflict == "ignore")
    return { on };

  const writable = Array.from(fields.values()).filter(field => (
    !field.absent && !field.parts && !field.fixed && !on.includes(field.column) && !keep.includes(field.column)
  ));

  const named = (field: Field) => given[field.key] !== undefined;
  const touched = (field: Field) => !named(field) && field.column in set;
  const replaced = (field: Field) => options.conflict == "replace" && !field.primary;

  return {
    on,
    update: writable.filter(field => !touched(field) && (named(field) || replaced(field))).map(field => field.column),
    set: Object.fromEntries(writable.filter(touched).map(field => [field.column, set[field.column]]))
  };
}

async function adopt<T extends Type>(type: Type.Class<T>, id: T["id"]): Promise<T | undefined> {
  const { loaded } = type;
  let entity = loaded.get(id) as T | undefined;

  if (entity)
    return entity;

  const [raw] = await select(type, { id: equal(id) }, 1);

  if (!raw)
    return;

  const values = await decode(type, raw);

  entity = loaded.get(values.id) as T | undefined;

  if (!entity)
    loaded.set(values.id, entity = write(() => (Model.new as Function).call(type, values) as T));

  settle(entity, values);

  return entity;
}

Type.on({
  catch(error) {
    if (!HANDLED.has(error as object))
      return error;
  }
});

function isQuery(where: unknown): where is Type.Filter<any> {
  return typeof where == "object" && where !== null && !Array.isArray(where);
}

async function conditions(type: typeof Type, where: Type.Filter<any>, empty?: boolean){
  const constraints = buildConstraints({ ...where, ...type.subset })
    .filter(([, op]) => op != "asc" && op != "desc");

  if (!empty && !constraints.length)
    throw new Error(`${type.name} needs a condition to write by query.`);

  return Promise.all(constraints.map(async ([key, op, value]): Promise<Type.Constraint> => {
    const field = type.fields.get(key)!;
    const related = (value: unknown) => field.set(value, true);

    if ("entity" in field && value != null)
      value = Array.isArray(value) ? await Promise.all(value.map(related)) : await related(value);

    return [key, op, value];
  }));
}

function matching(type: typeof Type, constraints: Type.Constraint[], act?: (verbs: Query.Verbs<any>) => void){
  return Query(function(from){
    const self = from(type);
    const { fields } = this.tables.get(self)!;

    for (const [key, op, value] of constraints) {
      const field = fields.get(key)!;

      if (field.parts) {
        if (op != "=")
          throw new Error(`${type.name}.${key} is a composite key and can only be matched or ordered.`);

        const parts = locate(type, value) as unknown[];

        field.parts.forEach((part, i) => this.where(fields.get(part.key)!, "=", parts[i]));
      }
      else if (op == "IS NULL" || op == "IS NOT NULL")
        this.where(field, op == "IS NULL" ? "=" : "<>", null);
      else
        this.where(field, op == "!=" ? "<>" : op, Array.isArray(value) ? value.map(present) : present(value));
    }

    if (act)
      act(from(self));
  });
}

async function updateWhere(type: typeof Type, where: Type.Filter<any>, data: Type.Update<any>){
  const { fields } = type;
  const constraints = await conditions(type, where);

  register(type);
  const values: Record<string, unknown> = {};

  for (const [key, field] of fields) {
    const given = (data as Record<string, unknown>)[key];
    const value = given === undefined ? updates(field) : given;

    if (field.fixed)
      fixes(field, given);
    else if (value !== undefined)
      values[key] = present(value);
  }

  const affected = shared(type) ? await select(type, constraints) : [];
  const count = await matching(type, constraints, verbs => verbs.update(values));

  if (affected.length) {
    const changed = await type["prepare"](values as Type.Update<Type>, true);

    for (const raw of affected)
      await spread(type, slot((await row(fields, raw)).id), changed);
  }

  return count;
}

async function deleteWhere(type: typeof Type, where: Type.Filter<any>){
  const { fields } = type;
  const constraints = await conditions(type, where);

  register(type);
  const affected = shared(type) ? await select(type, constraints) : [];
  const count = await matching(type, constraints, verbs => verbs.delete());

  for (const raw of affected)
    drop(type, slot((await row(fields, raw)).id));

  return count;
}

function buildConstraints(where: Type.Filter<any>) {
  const constraints: Type.Constraint[] = [];

  for (const key in where) {
    let field = where[key] as Where | Where[];

    if (!Array.isArray(field))
      field = [field];

    for (const val of field) {
      if (val === undefined || val instanceof Where && val.skip)
        continue;

      constraints.push(
        val instanceof Where ? [key, val.op || "=", val.value] :
        val === null ? [key, "IS NULL", undefined] :
        [key, '=', val]
      )
    }
  }

  return constraints;
}

export {
  adopt,
  buildConstraints,
  narrow,
  newest,
  select,
  held,
  Type,
  Type as default,
  Columns,
  Compat,
  Fills,
  Insert,
};