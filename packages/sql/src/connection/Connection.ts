import { Connection as Base, Field, Query, Type } from '@expressive/orm';
import { Builder, Parameter } from '@expressive/orm/driver';

import { codecs } from '../codecs';

declare const FRAGMENT: unique symbol;
declare const VALUE: unique symbol;

declare namespace Connection {
  type Types = Base.Types;

  type Ready<T extends Connection = Connection> = Base.Ready<T>;

  type Change = Base.Change;

  type Conflict = Base.Conflict;

  type Key = Base.Key;

  type Codec = Base.Codec;

  /** An open transaction's journal. */
  type Transaction = Base.Journal;

  /** One change `sync` would make. */
  interface Step {
    table: string;
    /** Column the step adds or indexes. Absent for a table step. */
    column?: string;
    /** What it does, like `create table user`. */
    action: string;
    /** The mismatch it resolves - what `sync(false)` reports. */
    reason: string;
    /** Statements applying it. */
    sql: string[];
  }

  /** A piece of raw SQL to nest in a statement - renders in place, its values bound in order. */
  interface Fragment {
    readonly [FRAGMENT]: true;
  }

  /** A fragment standing for a value of type `V` - a `table` column, or `sql<V>`. */
  interface Value<V = unknown> extends Fragment {
    readonly [VALUE]?: V;
  }

  /** A condition for `all` or `any` - a fragment, or an empty value they skip. */
  type Condition = Fragment | false | null | undefined | "" | 0;

  /**
   * A raw statement, run when awaited - in the current session and transaction.
   *
   * It doesn't nest; compose with `sql` fragments instead.
   */
  interface Statement<R> extends PromiseLike<R> {
    catch<E = never>(onRejected?: ((reason: any) => E | PromiseLike<E>) | null): Promise<R | E>;
    finally(onFinally?: (() => void) | null): Promise<R>;
    /** The statement as the connection runs it. */
    toString(): string;
  }

  /**
   * An entity's table from `raw.table` - interpolated, `table AS alias`.
   *
   * Each stored property is its column, a relation its key. A composite key throws when read.
   * With `O` true - an outer join's table - every column may read NULL.
   */
  type Ref<T extends Type, O extends boolean = false> = {
    readonly [K in keyof Type.Columns<T>]-?: Value<O extends true ? Type.Columns<T>[K] | undefined : Type.Columns<T>[K]>;
  };

  /** How `raw.table` names and reads a table. */
  interface TableOptions<O extends boolean = boolean> {
    /** The alias it renders under - by default, the class's first letter. */
    alias?: string;
    /** Whether its columns may read NULL though the fields say otherwise - true for the far side of an outer join. */
    optional?: O;
  }

  /** A tag from `select` or `returning` - runs a statement around its list, resolving rows of type `R`. */
  interface Selection<R = any> {
    (strings: TemplateStringsArray, ...values: unknown[]): Statement<R[]>;
  }

  /** A column's value in a raw row - NULL reads as `null`, not the field's `undefined`. */
  type Nullable<V> = undefined extends V ? Exclude<V, undefined> | null : V;

  /** A value without the orm's type brands - `Optional`, `Fixed` - as a row holds it. A literal union keeps them. */
  type Plain<V> =
    V extends string ? string extends V ? string : V :
    V extends number ? number extends V ? number : V :
    V extends boolean ? boolean :
    V extends Date ? Date :
    V;

  /** The row a shape of fragments selects - expanded, so editors show its columns. */
  type Row<S extends Record<string, Fragment>> = {
    -readonly [K in keyof S]: S[K] extends Value<infer V> ? Plain<Nullable<V>> : unknown;
  } & {};

  /**
   * Builders for raw SQL on one connection, in its dialect.
   *
   * Called as a tag itself, it is `run`.
   */
  interface Raw {
    (strings: TemplateStringsArray, ...values: unknown[]): Statement<number>;
    /**
     * Run raw SQL, resolving the rows it changed.
     *
     * Each value binds as one parameter, arrays and objects included. A fragment renders in place, a `table` as its name and alias.
     * A fragment from another connection throws.
     */
    run(strings: TemplateStringsArray, ...values: unknown[]): Statement<number>;
    /**
     * Run raw SQL, resolving its rows as the engine returns them - typed by `T`, not checked.
     *
     * Values and fragments as in `run`.
     */
    get<T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]): Statement<T[]>;
    /**
     * A fragment of raw SQL to nest in a statement - it doesn't run.
     *
     * Values and fragments as in `run`. `T` types it as an entry of `select` or `returning`; the value isn't converted.
     */
    sql<T = unknown>(strings: TemplateStringsArray, ...values: unknown[]): Value<T>;
    /**
     * Conditions joined with AND, in parentheses - empty values skipped, `TRUE` when none remain.
     *
     * Anything but a fragment or an empty value throws.
     */
    all(...conditions: Condition[]): Fragment;
    /**
     * Conditions joined with OR, in parentheses - empty values skipped, `FALSE` when none remain.
     *
     * Anything but a fragment or an empty value throws.
     */
    any(...conditions: Condition[]): Fragment;
    /**
     * An `IN` operand list, one parameter per value.
     *
     * An empty list renders an empty subquery, so `IN` matches nothing and `NOT IN` everything. Anything but an array throws.
     */
    list(values: readonly unknown[]): Fragment;
    /**
     * An entity's table to interpolate as `table AS alias`, its properties as qualified columns.
     *
     * A relation is its key column; a composite key throws when read. Two tables aliased alike in one statement throw.
     * Without `alias`, each statement names it by its class's first letter, lowercased - numbered from 2 where that's taken.
     * Throws for a class this connection doesn't use. `alias` may also come in options, with `optional` for an outer join.
     *
     * @example
     * const status = table(Status, { optional: true }); // LEFT JOIN - its columns type as `| null`
     */
    table<T extends Type>(type: Type.Class<T>, alias?: string): Ref<T>;
    table<T extends Type, O extends boolean = false>(type: Type.Class<T>, options: TableOptions<O>): Ref<T, O>;
    /**
     * A tag running `SELECT <list>` and then the template - `expression AS "key"` per entry.
     *
     * A `table` column entry reads back as its entity reads it and typed by it - a relation as its key, NULL as `null`.
     * `sql<T>` is typed `T`; anything else is as the engine returns it. An empty shape throws.
     *
     * @example
     * const query = select({ title: post.title, created: post.created });
     * const rows = await query`
     *   FROM ${post}
     *   WHERE ${post.created} > ${since}`;
     */
    select<S extends Record<string, Fragment>>(shape: S): Selection<Row<S>>;
    /**
     * A tag running the template and then `RETURNING <list>` - entries as in `select`.
     *
     * A column entry renders as the dialect's `RETURNING` takes it, so an alias works on SQLite too.
     * A column nested in an entry renders by its alias, which SQLite rejects there.
     *
     * @example
     * const query = returning({ id: post.id, title: post.title });
     * const rows = await query`
     *   UPDATE ${post}
     *   SET draft = ${false}
     *   WHERE ${post.id} = ${id}`;
     */
    returning<S extends Record<string, Fragment>>(shape: S): Selection<Row<S>>;
  }

  /** What `sync` would do, and what stops it. */
  interface Plan {
    steps: Step[];
    /** Mismatches `sync` cannot fix. Any makes it throw. */
    problems: string[];
  }
}

function ref({ schema, table }: Query.Table){
  return schema ? `${schema}.${table}` : table;
}

/**
 * Base class of a SQL driver - implements orm's floor as queries through `prepare`.
 *
 * The floor is `select`, `insert`, `update` and `remove`.
 *
 * A dialect supplies `schema`, `prepare`, `sync` and `plan`, and `transact` to enable `transaction`.
 * Each statement throws when no bound or loaded class owns its table.
 * The floor takes and returns plain values: it checks each with its field, then stores it through the dialect's codecs.
 */
abstract class Connection extends Base {
  protected get codecs(){
    return codecs;
  }

  /** DDL creating every bound class's table and indexes. */
  abstract get schema(): string;

  /**
   * Bring the database in line with the bound classes, then mark the connection ready.
   *
   * Creates missing tables, columns and indexes. `fix` false changes nothing and throws for anything missing.
   * `force` also converts columns whose type or nullability drifted. Throws for any problem `plan` reports.
   */
  abstract sync(fix?: boolean, force?: boolean): Promise<this>;

  /** List what `sync` would change, and what it could not, without applying anything. */
  abstract plan(force?: boolean): Promise<Connection.Plan>;

  /**
   * Compile a `Query` builder, or take raw SQL, as a statement in this dialect.
   *
   * The statement runs in the current session and transaction, like the connection's own.
   * Raw SQL takes the dialect's positional parameters, and its rows come back undecoded.
   */
  abstract prepare(from: Builder | string): Builder.Statement;

  /**
   * Raw SQL on this connection, in its dialect - builders to destructure once.
   *
   * `run`, `get` and `sql`, with `all`, `any`, `list`, `table`, `select` and `returning`. The same object each time; its members work destructured. Called as a tag itself, it is `run`.
   *
   * @example
   * const { get, sql, all, list } = db.raw;
   * const rows = await get`
   *   SELECT * FROM post
   *   WHERE ${all(sql`created > ${since}`, sql`status IN ${list(statuses)}`)}`;
   */
  get raw(): Connection.Raw {
    return builders(this);
  }

  /** A placeholder for raw SQL, by its index from 0. */
  protected param(_index: number){
    return "?";
  }

  /** A `table` column in raw SQL - by its alias, or its quoted table name for an entry of `returning`. */
  protected column(column: string, alias: string, _table: string, _returning: boolean){
    return `${alias}.${column}`;
  }

  async select(table: string, constraints: Type.Constraint[], limit?: number, offset?: number){
    const { builder, target, bind, run } = statement(this, table);

    for (const [column, op, value] of constraints) {
      const field = lookup(target, column);
      const put = (value: unknown) => bind(op.includes("LIKE") ? value : this._encode(field, check(field, value, true)));

      if (op === 'asc' || op === 'desc')
        builder.order.set(field, op);
      else if (op === 'IS NULL')
        builder.filters.add(field, '=', null);
      else if (op === 'IS NOT NULL')
        builder.filters.add(field, '<>', null);
      else if (value === null)
        builder.filters.add(field, op, null);
      else
        builder.filters.add(field, op, Array.isArray(value) ? value.map(put) : put(value));
    }

    builder.limit = limit;
    builder.offset = offset;
    builder.commit(target.proxy);

    const rows = await this.prepare(builder).all(run());

    return rows.map(raw => this.decode(builder, raw));
  }

  async insert(table: string, data: Record<string, any>, returns?: boolean, conflict?: Connection.Conflict){
    const { builder, target, bind, run } = statement(this, table);
    const values: Builder.Insert = new Map();
    const put = (field: Field, value: unknown) => bind(this._encode(field, check(field, value)));

    for (const field of target.fields.values())
      if (field.column in data)
        values.set(field, put(field, data[field.column]));

    builder.inserts.set(target, values);

    if (conflict)
      builder.conflict = {
        on: conflict.on.map(column => lookup(target, column)),
        update: conflict.update?.map(column => lookup(target, column)),
        set: new Map(Object.entries(conflict.set || {}).map(([column, value]) => {
          const field = lookup(target, column);
          return [field, put(field, value)];
        }))
      };

    if (!returns)
      return this.prepare(builder).run(run());

    builder.commit(target.proxy);

    const [row] = await this.prepare(builder).all(run());

    return row && this.decode(builder, row);
  }

  async update(table: string, id: Connection.Key, data: Record<string, any>){
    const { builder, target, bind, run } = statement(this, table);
    const values: Builder.Insert = new Map();

    for (const column in data) {
      const field = lookup(target, column);
      values.set(field, bind(this._encode(field, check(field, data[column]))));
    }

    builder.updates.set(target, values);
    this.identify(builder, target, id, bind);

    await this.prepare(builder).run(run());
  }

  async remove(table: string, id: Connection.Key){
    const { builder, target, bind, run } = statement(this, table);

    builder.deletes.add(target);
    this.identify(builder, target, id, bind);

    await this.prepare(builder).run(run());
  }

  private identify(builder: Builder, target: Builder.ITable, id: Connection.Key, bind: (value: unknown) => Parameter){
    const primary = target.fields.get("id")!;
    const { parts = [primary] } = primary;
    const ids = primary.parts ? id as unknown[] : [id];

    parts.forEach((part, i) => {
      const field = lookup(target, part.column);
      builder.filters.add(field, '=', bind(this._encode(field, ids[i])));
    });
  }

  private decode(builder: Builder, raw: Record<string, any>){
    const row: Record<string, any> = {};

    (builder.returns as Map<string, Field>).forEach((field, key) => {
      row[field.column] = this._decode(field, raw[key]);
    });

    return row;
  }
}

const TABLES = new WeakMap<object, Table>();

class Table {
  constructor(
    public type: Query.Table,
    public alias?: string
  ){}

  /** The table's own name, schema-qualified. */
  get name(){
    const { schema, table } = this.type;
    return `${schema ? quote(schema) + "." : ""}${quote(table)}`;
  }
}

/** How one statement renders - its parameters, and the alias of each table in it. */
class Context {
  params: unknown[] = [];
  private aliases = new Map<Table, string>();

  constructor(root: Fragment){
    const tables = root.tables(new Set());
    const taken = new Set<string>();

    for (const table of tables)
      if (table.alias) {
        if (taken.has(table.alias))
          throw new Error(`Two tables in one statement are both aliased ${table.alias}.`);

        this.aliases.set(table, table.alias);
        taken.add(table.alias);
      }

    for (const table of tables)
      if (!table.alias) {
        const base = table.type.name.charAt(0).toLowerCase();
        let alias = base;

        for (let n = 2; taken.has(alias); n++)
          alias = base + n;

        this.aliases.set(table, alias);
        taken.add(alias);
      }
  }

  alias(table: Table){
    return quote(this.aliases.get(table)!);
  }
}

class Fragment {
  constructor(
    protected connection: Connection,
    protected strings: readonly string[],
    protected values: unknown[]
  ){}

  render(context: Context): string {
    return this.strings.reduce((text, string, i) => text + this.put(this.values[i - 1], context) + string);
  }

  protected put(value: unknown, context: Context){
    if (value instanceof Fragment) {
      if (value.connection !== this.connection)
        throw new Error("A raw SQL fragment can only nest in one from the same connection.");

      return value.render(context);
    }

    const table = TABLES.get(value as object);

    if (table)
      return `${table.name} AS ${context.alias(table)}`;

    if (value instanceof Statement)
      throw new TypeError("A statement can't nest in raw SQL - nest a sql fragment instead.");

    if (typeof value == "function")
      throw new TypeError("A function can't be a raw SQL value - run a selection by its own tag.");

    return this.connection["param"](context.params.push(value) - 1);
  }

  /** Tables this fragment names, nested ones included. */
  tables(into: Set<Table>){
    for (const value of this.values)
      if (value instanceof Fragment)
        value.tables(into);
      else if (TABLES.has(value as object))
        into.add(TABLES.get(value as object)!);

    return into;
  }

  /** The fragment's text, with placeholders. */
  toString(){
    return this.render(new Context(this));
  }
}

class Column extends Fragment {
  constructor(
    connection: Connection,
    public table: Table,
    public field: Field
  ){
    super(connection, [], []);
  }

  render(context: Context, returning = false){
    return this.connection["column"](quote(this.field.column), context.alias(this.table), this.table.name, returning);
  }

  tables(into: Set<Table>){
    return into.add(this.table);
  }
}

class List extends Fragment {
  /** Fields decoding each key a column fills. */
  fields = new Map<string, Field>();

  constructor(
    connection: Connection,
    shape: Record<string, unknown>,
    private returning: boolean
  ){
    const keys = Object.keys(shape);

    if (!keys.length)
      throw new TypeError(`${returning ? "returning" : "select"} takes at least one entry.`);

    super(connection, ["", ...keys.map((key, i) => ` AS ${quote(key)}${i < keys.length - 1 ? ", " : ""}`)], keys.map(key => shape[key]));

    for (const key of keys) {
      const value = shape[key];

      if (!(value instanceof Fragment))
        throw new TypeError(`${returning ? "returning" : "select"} takes sql fragments - got ${typeof value} for ${key}.`);

      if (value instanceof Column)
        this.fields.set(key, value.field);
    }
  }

  /** Its direct columns render for `RETURNING` in a `returning` list; nested ones as usual. */
  render(context: Context): string {
    return this.strings.reduce((text, string, i) => {
      const value = this.values[i - 1];
      const put = value instanceof Column && value["connection"] === this.connection
        ? value.render(context, this.returning)
        : this.put(value, context);

      return text + put + string;
    });
  }
}

class Statement<R> implements Connection.Statement<R> {
  constructor(
    private body: Fragment,
    private rows: boolean,
    private fields = new Map<string, Field>()
  ){}

  private prepare(){
    const context = new Context(this.body);
    const text = this.body.render(context);

    return { statement: this.body["connection"].prepare(text), params: context.params };
  }

  then<A = R, B = never>(
    onFulfilled?: ((result: R) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: any) => B | PromiseLike<B>) | null
  ): Promise<A | B> {
    return this.result().then(onFulfilled, onRejected);
  }

  private async result(): Promise<R> {
    const { statement, params } = this.prepare();

    if (!this.rows)
      return await statement.run(params) as R;

    const rows = await statement.all(params);

    if (this.fields.size)
      for (const row of rows)
        for (const [key, field] of this.fields)
          row[key] = await this.read(field, row[key]);

    return rows as R;
  }

  /** A column's value as an entity reads it - a relation as its key, NULL as `null`. */
  private read(field: Field, value: unknown){
    if (value == null)
      return null;

    const decoded = this.body["connection"]._decode(field, value);

    return field.reference ? decoded : field.get(decoded);
  }

  catch<E = never>(onRejected?: ((reason: any) => E | PromiseLike<E>) | null){
    return this.then(undefined, onRejected);
  }

  finally(onFinally?: (() => void) | null){
    return Promise.resolve(this).finally(onFinally);
  }

  toString(){
    return String(this.prepare().statement);
  }
}

function quote(name: string){
  return `"${name.replace(/"/g, '""')}"`;
}

function builders(connection: Connection): Connection.Raw {
  const piece = (strings: readonly string[], values: unknown[]) => new Fragment(connection, strings, values);

  const join = (separator: string, none: string) => (...conditions: Connection.Condition[]) => {
    const kept = conditions.filter(Boolean);

    for (const part of kept)
      if (!(part instanceof Fragment))
        throw new TypeError(`all and any take sql fragments - got ${typeof part}.`);

    return kept.length
      ? piece(["(", ...kept.slice(1).map(() => ` ${separator} `), ")"], kept)
      : piece([none], []);
  };

  const run = (strings: TemplateStringsArray, ...values: unknown[]) => new Statement(piece(strings, values), false);

  return Object.assign(run, {
    run,
    get: (strings: TemplateStringsArray, ...values: unknown[]) => new Statement(piece(strings, values), true),
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => piece(strings, values),
    all: join("AND", "TRUE"),
    any: join("OR", "FALSE"),
    list(values: unknown[]){
      if (!Array.isArray(values))
        throw new TypeError("list takes an array.");

      return values.length
        ? piece(["(", ...values.slice(1).map(() => ", "), ")"], values)
        : piece(["(SELECT NULL WHERE FALSE)"], []);
    },
    table(type: Query.Table, options?: string | Connection.TableOptions){
      const alias = typeof options == "object" ? options.alias : options;

      if (![...connection._types()].includes(type))
        throw new Error(`${type.name} is not used by this connection.`);

      const ref = Object.create(null);
      const table = new Table(type, alias);

      for (const [key, field] of type.fields)
        if (field.parts)
          Object.defineProperty(ref, key, {
            enumerable: true,
            get(){
              throw new Error(`${type.name}.${key} is a composite key - use the columns of its parts.`);
            }
          });
        else
          ref[key] = new Column(connection, table, field);

      TABLES.set(Object.freeze(ref), table);

      return ref;
    },
    select(shape: Record<string, unknown>){
      const list = new List(connection, shape, false);

      return (strings: TemplateStringsArray, ...values: unknown[]) =>
        new Statement(piece(["SELECT ", " " + strings[0], ...strings.slice(1)], [list, ...values]), true, list.fields);
    },
    returning(shape: Record<string, unknown>){
      const list = new List(connection, shape, true);

      return (strings: TemplateStringsArray, ...values: unknown[]) =>
        new Statement(piece([...strings.slice(0, -1), strings[strings.length - 1] + " RETURNING ", ""], [...values, list]), true, list.fields);
    }
  }) as unknown as Connection.Raw;
}

function check(field: Field, value: unknown, compare?: boolean){
  return field.reference || value == null ? value : field.set(value, compare);
}

function statement(connection: Connection, table: string){
  const type = [...connection._types()].find(type => ref(type) === table);

  if (!type)
    throw new Error(`Table ${table} is not used by this connection.`);

  const builder = new Builder();
  const target = builder.tables.get(builder.use(type))!;
  const params: unknown[] = [];

  return {
    builder,
    target,
    bind(value: unknown){
      const param = new Parameter(params.length);

      params.push(value);
      builder.params.push(param);

      return param;
    },
    run: () => builder.accept(params)
  };
}

function lookup(table: Builder.ITable, column: string){
  for (const field of table.fields.values())
    if (field.column === column)
      return field;

  throw new Error(`Column ${column} does not exist in ${table.name}.`);
}

export { Connection };
