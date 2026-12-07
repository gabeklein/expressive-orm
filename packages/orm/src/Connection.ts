import { Model } from '@expressive/mvc';

import type { Builder } from './query/Builder';
import type { Query } from './query/Query';
import { Field, match, row } from './Field';
import type { Columns, Type } from './Type';

declare namespace Connection {
  /** Entity classes to bind - an array, or an object of them keyed by name. A key names the table of a class that sets no `table`. */
  type Types =
    | Query.Table[]
    | { [key: string | number]: Query.Table };

  /** A connection once awaited - without `then`, so it does not resolve again. */
  type Ready<T extends Connection = Connection> = Omit<T, "then">;

  /** A primary key at the driver - the id, or a composite key's parts in `key` order. */
  type Key = string | number | readonly (string | number)[];

  /** How an insert handles an existing row, by column. */
  interface Conflict {
    /** Columns identifying the existing row. */
    on: string[];
    /** Columns to overwrite from the insert. Absent, the existing row is left. */
    update?: string[];
    /** Values written on conflict, whatever the insert holds. */
    set?: Record<string, unknown>;
  }

  /** An open transaction's record on a connection. */
  interface Journal {
    /** Restore entities - run in reverse on rollback. */
    undo: (() => void)[];
    /** Deferred effects - run on commit. The transaction awaits any they return, after releasing the connection. */
    done: (() => unknown)[];
    /** The driver's own handle for the transaction's statements. */
    session?: unknown;
  }

  /** Host-side gates for a class's rows - registered with `before`. */
  interface Before<T extends Type = Type> {
    /**
     * Runs before a row is deleted by id, receiving it as `query` resolves it - a throw cancels the delete.
     *
     * Covers instance `delete()`, static `delete(id)` and `remove` called directly; a delete by filter skips it.
     * Runs inside the transaction when there is one. A missing row skips it.
     * A throw or rejection propagates to the caller; the row stays and no `after` handler runs.
     * Through `Remote.handle` the client gets `Request failed.`, the throw as its `cause`.
     */
    delete?(row: Columns<T>): void | Promise<void>;
  }

  /** Host-side effects for a class's rows - registered with `after`. */
  interface After<T extends Type = Type> {
    /**
     * Runs after a row is deleted by id, receiving it as `query` resolves it - best effort.
     *
     * Covers instance `delete()`, static `delete(id)` and `remove` called directly; a delete by filter skips it.
     * Awaited before the delete resolves - inside a transaction, after commit and before `transaction` resolves, never after a rollback.
     * A throw or rejection is logged with `console.error`, never rejecting the delete.
     */
    delete?(row: Columns<T>): void | Promise<void>;
  }

  /**
   * How a driver stores the fields of one helper - chosen by `Field.helper`, keyed by the helper itself.
   *
   * A relation's column uses the codec of the key it references.
   */
  interface Codec<F extends Field = any> {
    /** `Field.datatype` values it can store - binding a class with another throws. */
    readonly datatypes: readonly string[];
    /** Storage type as schema renders it, size and options included. */
    storage(field: F): string;
    /** A plain value, already checked by the field, as stored. Not called for `null` or `undefined`. */
    encode(field: F, value: unknown): unknown;
    /** A stored value as plain. Not called for `null` or `undefined`. */
    decode(field: F, value: unknown): unknown;
  }

  /** A row change reported to `subscribe`'s listener. */
  interface Change {
    /** Table as the connection addresses it, schema included. */
    table: string;
    op: "insert" | "update" | "delete";
    id: Key;
    /** Changed values by column. Absent, a loaded entity selects its row again. */
    row?: Record<string, unknown>;
  }
}

type Scope = Map<object, Connection.Journal>;

type Session = { loaded: Map<Type.Class, Map<unknown, Type>>; client?: unknown };
type Sessions = Map<Connection, Session>;
type Holder = { _active?: Promise<void> };

type Codecs = ReadonlyMap<Function, Connection.Codec>;

type Hook<H> = { type: Type.Class; hooks: H };
type Hooks = { before: Set<Hook<Connection.Before<any>>>; after: Set<Hook<Connection.After<any>>> };

const synced = new WeakMap<Connection, Promise<unknown>>();
const HOOKED = new WeakSet<Connection>();
const NAMED = new WeakMap<Query.Table, string>();
const LISTED = new WeakSet<Query.Table>();
const VIEW = {} as { of(type: Query.Table): boolean };
const COLLECT = Symbol.for("@expressive/orm.collect");
const HOLDERS = new WeakMap<object, Holder>();
const CLOSED = new WeakSet<Connection.Journal>();

type Storage<T> = import('node:async_hooks').AsyncLocalStorage<T>;

let context: Storage<Scope> | undefined;
let sessions: Storage<Sessions> | undefined;

function local<T>(what: string): Storage<T> {
  const hooks: typeof import('node:async_hooks') | undefined =
    (globalThis as any).process?.getBuiltinModule?.("node:async_hooks");

  if (!hooks)
    throw new Error(`${what} need AsyncLocalStorage from process.getBuiltinModule, which this runtime does not provide.`);

  return new hooks.AsyncLocalStorage<T>();
}

function scope(){
  return context ??= local<Scope>("Transactions");
}

function resolve(codecs: Codecs, name: string, field: Field): [Connection.Codec, Field] {
  const target = field.reference || field;
  const codec = codecs.get(target.helper!);

  if (!codec || !codec.datatypes.includes(target.datatype))
    throw new Error(`${name} can't store ${target.helper?.name || "a field of"} type '${target.datatype}' (${field.parent?.name}.${field.key}).`);

  return [codec, target];
}

let latest: Connection | undefined;

function check(target: Function, type: Query.Table){
  const codecs = Reflect.get(target.prototype, "codecs") as Codecs | undefined;

  if (type.hasOwnProperty('connection'))
    throw new Error(`Type ${type.name} already has assigned connection.`);

  if (codecs)
    for (const field of type.fields.values())
      if (!field.absent && !("entity" in field))
        resolve(codecs, target.name, field);
}

function ambient(type: Query.Table): Connection | undefined {
  const into = latest;

  if (!into || into.sync)
    return;

  check(into.constructor, type);
  (into.using as Set<Query.Table>).add(type);
  type.connection = into;

  return into;
}

function forget(connection: Connection){
  if (latest === connection)
    latest = undefined;
}

/**
 * Base class of a driver - a Model binding entity classes to a store.
 *
 * Implement `select`, `insert`, `update` and `remove`. `prepare`, `subscribe`, `sync` and `transact` are optional capabilities.
 * Create with `Connection.new(types)` and await it. Holds the identity map of entities loaded through it.
 */
abstract class Connection extends Model {
  /** Entity classes bound at construction. */
  readonly using: ReadonlySet<Query.Table>;
  /** Set by a driver's `sync` once the schema is in place. */
  readonly ready: boolean = false;

  _active?: Promise<void>;
  _client?: object;
  _loaded = new Map<Type.Class, Map<unknown, Type>>();
  _hooks = new Map<string, Hooks>();

  /**
   * Binds each class to this connection.
   *
   * Throws when a class already has one. Construct with `Connection.new`.
   */
  constructor(using: Connection.Types = []){
    const entries = Object.entries(using);
    const seen = new Set<Query.Table>();

    for (const [, type] of entries) {
      if (seen.has(type))
        throw new Error(`Type ${type.name} is bound twice.`);

      seen.add(type);
      check(new.target, type);
    }

    for (const type of seen)
      for (let of = type; !of.hasOwnProperty("table") && VIEW.of(of);) {
        of = Object.getPrototypeOf(of);

        if (seen.has(of))
          throw new Error(`${type.name} is a view of ${of.name} - leave it out of the connection, or give it a static table.`);
      }

    super();

    this.using = new Set(entries.map(([key, type]) => {
      if (!Array.isArray(using))
        NAMED.set(type, key);

      LISTED.add(type);

      type.connection = this;
      return type;
    }));

    this.get(() => {
      latest = this;
    });

    this.set(null, () => {
      forget(this);

      for (const type of this.using)
        if (type.connection === this) {
          delete type.connection;
          NAMED.delete(type);
          LISTED.delete(type);
        }

      for (const loaded of this._loaded.values())
        for (const entity of loaded.values())
          entity.set(null);

      this._loaded.clear();
    });
  }

  /** Construct and activate a connection. Await the result to run `sync`. */
  static new<T extends Model, A extends unknown[]>(this: new (...args: A) => T, ...args: A): T {
    return Model.new.apply(this as any, args as any) as T;
  }

  /**
   * Lets the connection be awaited - runs `sync` once, then resolves the connection.
   *
   * `sync` runs only when the driver has one.
   * Inside a session with a client it rejects instead of starting `sync`, which belongs to the connection's own handle - await it outside, or sync from a deploy step.
   * Inside a transaction on its handle it rejects too, even while a sync started outside runs, or from a session on another client - a rollback would undo the schema, and that sync waits for the transaction.
   * A promise of the connection taken outside the transaction and awaited inside still waits on that sync and hangs - await the connection before opening a transaction on its handle.
   */
  async then(
    onfulfilled?: (value: Connection.Ready<this>) => any,
    onrejected?: (reason: any) => any) {

    const collect = (globalThis as { [COLLECT]?: Set<Connection> })[COLLECT];
    let sync = synced.get(this);

    if (collect)
      collect.add(this);

    if (this.ready || !this.sync || collect)
      sync = Promise.resolve();
    else if (!sync && this._foreign())
      sync = Promise.reject(new Error(`${this.constructor.name} can't sync inside a session - await it outside one, or sync from a deploy step.`));
    else if (this._journal() || this._foreign() && this._journal(this._client ? this._holder(this._client) : this))
      sync = Promise.reject(new Error(`${this.constructor.name} can't sync inside a transaction - await it before one, or sync from a deploy step.`));
    else if (!sync)
      synced.set(this, sync = this.sync());

    return sync
      .then(() => {
        Object.defineProperty(this, 'then', { value: undefined });

        if (onfulfilled)
          onfulfilled(this);
      })
      .catch(onrejected);
  }

  /** Release the connection - unbinds its classes and destroys every entity loaded through it. */
  async close(){
    this.set(null);
  }

  /** Rows of `table` matching every constraint, keyed by column. `asc` and `desc` constraints order them. */
  abstract select(table: string, constraints: Type.Constraint[], limit?: number, offset?: number): Promise<any[]>;

  /**
   * Insert `data`, keyed by column.
   *
   * Resolves the stored row when `returns` is set. With `conflict`, resolves nothing when an existing row is left.
   */
  abstract insert(table: string, data: Record<string, any>, returns?: boolean, conflict?: Connection.Conflict): Promise<any>;

  /** Update the row with primary key `id`. A missing row is not an error. */
  abstract update(table: string, id: Connection.Key, data: Record<string, any>): Promise<void>;

  /** Delete the row with primary key `id`. A missing row is not an error. */
  abstract remove(table: string, id: Connection.Key): Promise<void>;

  _journal(holder: Holder = this._holder()){
    const journal = context?.getStore()?.get(holder);

    return journal && !CLOSED.has(journal) ? journal : undefined;
  }

  _session(){
    return sessions?.getStore()?.get(this);
  }

  _identity(){
    return this._session()?.loaded || this._loaded;
  }

  _types(){
    return new Set([...this.using, ...this._loaded.keys(), ...this._identity().keys()]);
  }

  _admit(_client: object){}

  _routes(){
    return false;
  }

  _foreign(){
    const client = this._session()?.client;

    return this._routes() && client && client !== this._client ? client : undefined;
  }

  _holder(client = this._routes() ? (this._session()?.client ?? this._client) as object | undefined : undefined): Holder {
    let holder: Holder | undefined;

    if (!client)
      return this;

    if (!(holder = HOLDERS.get(client)))
      HOLDERS.set(client, holder = {});

    return holder;
  }

  /**
   * Run `fn` in a session - its own identity map and, on a driver that takes one, its own client.
   *
   * Entities loaded inside are kept apart from those loaded outside or in another session - `get` inside loads afresh, never returning an entity loaded elsewhere.
   * Entities loaded inside do not follow live rows, and stay usable once `fn` settles.
   * `client` is the driver's own handle, as the driver documents it; a driver that takes none ignores it, and its transactions run one at a time.
   * On a driver that takes one, every statement inside runs on `client`, a transaction included; statements on one client - from any connection on it - join or wait out its open transaction, while other clients run alongside. The handle a connection was built on counts as a client. The connection never closes it.
   * A nested call starts a fresh identity map and keeps the outer client unless given one - an entity the inner call deletes or changes stays as it was in the outer map.
   * Work started inside that outlives `fn` - a promise not awaited, a `waitUntil` - keeps the session's map and client; end a client only once that work settles.
   * Outside any session the connection keeps one identity map for the process. `close()` destroys only the entities in that map.
   * Throws where the runtime has no `AsyncLocalStorage`, for a `client` that isn't an object, or for one the driver can't run statements on - before `fn` runs.
   *
   * @example
   * const client = await open();
   *
   * try {
   *   return await db.session(() => handle(request), client);
   * }
   * finally {
   *   await client.end();
   * }
   */
  async session<T>(fn: () => T | Promise<T>, client?: unknown): Promise<T> {
    if (client != null && typeof client != "object" && typeof client != "function")
      throw new TypeError(`A session client is the driver's handle, an object - not ${typeof client}.`);

    if (client != null)
      this._admit(client);

    const storage = sessions ??= local<Sessions>("Sessions");
    const outer = storage.getStore();
    const session: Session = { loaded: new Map(), client: client ?? outer?.get(this)?.client };

    return storage.run(new Map(outer).set(this, session), fn);
  }

  /**
   * Codecs by base helper - how this driver stores each helper's fields.
   *
   * Unset, values pass through as they are, like `Memory.new()` or a connection forwarding to another.
   * Set, `Connection.new` throws for a field none of them can store.
   */
  protected get codecs(): Codecs | undefined {
    return undefined;
  }

  _codec(field: Field){
    const { codecs } = this;
    return codecs && resolve(codecs, this.constructor.name, field);
  }

  _encode(field: Field, value: unknown){
    const codec = value == null ? undefined : this._codec(field);
    return codec ? codec[0].encode(codec[1], value) : value;
  }

  _decode(field: Field, value: unknown){
    const codec = value == null ? undefined : this._codec(field);
    return codec ? codec[0].decode(codec[1], value) : value;
  }

  _storage(field: Field){
    const codec = this._codec(field);
    return codec ? codec[0].storage(codec[1]) : field.datatype;
  }

  /**
   * Gate changes to a class's rows on this connection, returning a remover.
   *
   * Runs only where the class is bound to this connection - a client binding the same class elsewhere never runs it.
   * Each registration runs, in order; with any registered, a delete by id selects its row first.
   *
   * @example
   * db.before(Upload, {
   *   delete(row){
   *     if (row.locked)
   *       throw new Error("Upload is locked.");
   *   }
   * });
   */
  before<T extends Type>(type: Type.Class<T>, hooks: Connection.Before<T>): () => boolean {
    return this._hook(type, "before", hooks);
  }

  /**
   * Run host-side effects after changes to a class's rows on this connection, returning a remover.
   *
   * Runs only where the class is bound to this connection - a client binding the same class elsewhere never runs it.
   * Each registration runs; with any registered, a delete by id selects its row first.
   *
   * @example
   * db.after(Upload, {
   *   async delete(row){
   *     await bucket.delete(row.path);
   *   }
   * });
   */
  after<T extends Type>(type: Type.Class<T>, hooks: Connection.After<T>): () => boolean {
    return this._hook(type, "after", hooks);
  }

  _hook(type: Type.Class, phase: keyof Hooks, hooks: object){
    const { ref } = type;
    const entry = { type, hooks };
    let table = this._hooks.get(ref);

    if (!table)
      this._hooks.set(ref, table = { before: new Set(), after: new Set() });

    const set = table[phase];

    set.add(entry);

    if (!HOOKED.has(this)) {
      HOOKED.add(this);

      const remove = this.remove;

      Object.defineProperty(this, "remove", {
        configurable: true,
        value: async (table: string, id: Connection.Key) => {
          const hooked = this._hooks.get(table);
          const [first] = hooked ? [...hooked.before, ...hooked.after] : [];

          if (!first)
            return remove.call(this, table, id);

          const { before, after } = hooked!;
          const [raw] = await this.select(table, match(first.type.fields.get("id")!, id), 1);
          const decode = (type: Type.Class) => row(type.fields, raw) as Promise<Columns<Type>>;

          if (raw)
            for (const { type, hooks } of before)
              if (hooks.delete)
                await hooks.delete(await decode(type));

          const journal = this._journal();

          await remove.call(this, table, id);

          if (!raw)
            return;

          const run = () => Promise.all(Array.from(after, async ({ type, hooks }) => {
            try {
              await hooks.delete?.(await decode(type));
            }
            catch (error) {
              console.error(error);
            }
          }));

          if (journal)
            journal.done.push(run);
          else
            await run();
        }
      });
    }

    return () => set.delete(entry as any);
  }

  /**
   * Run `fn` in a transaction - commit when it resolves, roll back and rethrow when it throws.
   *
   * Every statement inside joins without a handle - statics, `Query`, instance writes. A nested call joins the open one.
   * A statement left running after it ends runs on its own, as one outside would.
   * A transaction belongs to the client it opened on - inside it, a nested `session` with another client runs on that client, outside the transaction.
   * Rollback restores entities changed inside and destroys those created; entities deleted inside are destroyed on commit.
   * Other statements on the connection wait until it ends, unless the driver pools.
   * Throws when the driver has no `transact`, or the runtime no `AsyncLocalStorage`.
   *
   * @example
   * await db.transaction(async () => {
   *   await Account.update(from, { balance: 0 });
   *   await Account.update(to, { balance: 100 });
   * });
   */
  async transaction<T>(fn: () => T | Promise<T>): Promise<T> {
    if (!this.transact)
      throw new Error(`${this.constructor.name} does not support transactions.`);

    const storage = scope();
    const outer = storage.getStore();

    if (this._journal())
      return fn();

    const release = await this.lock();
    const journal: Connection.Journal = { undo: [], done: [] };
    let result: T;
    let effects: unknown[];

    try {
      result = await storage.run(new Map(outer).set(this._holder(), journal), () => this.transact!(async () => fn()));
      effects = journal.done.map(apply => apply());
    }
    catch (error) {
      journal.undo.reverse().forEach(apply => apply());
      throw error;
    }
    finally {
      CLOSED.add(journal);
      release();
    }

    await Promise.all(effects);

    return result;
  }

  /**
   * Driver hook - run `fn` inside one transaction: begin, `fn`, then commit or roll back.
   *
   * Defining it enables `transaction`.
   */
  protected transact?<T>(fn: () => Promise<T>): Promise<T>;

  /**
   * Take the connection for a transaction, resolving a release function.
   *
   * Waits out the open one. A pooled driver overrides it.
   */
  protected async lock(){
    const holder = this._holder();

    while (holder._active)
      await holder._active;

    let release!: () => void;

    holder._active = new Promise(resolve => release = resolve);

    return () => {
      holder._active = undefined;
      release();
    };
  }

  /**
   * Wait until no other transaction holds the connection - call before each statement.
   *
   * Returns at once inside the open one.
   */
  protected async idle(){
    const holder = this._holder();

    while (holder._active && !this._journal())
      await holder._active;
  }

  /** Compile a `Query` builder into a statement. Without it a `Query` rejects when run. */
  prepare?(builder: Builder): Builder.Statement;

  /**
   * Report row changes so loaded entities follow them. Returns a stop function.
   *
   * Called when the first class loads.
   */
  subscribe?(listener: (change: Connection.Change) => void): () => void;

  /**
   * Check the schema against the bound classes, creating what is missing unless `fix` is false.
   *
   * Runs when first awaited.
   */
  sync?(fix?: boolean): Promise<unknown>;
}

export { ambient, Connection, forget, LISTED, NAMED, VIEW };
