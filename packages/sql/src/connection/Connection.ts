import { Connection as Base, Field, Query, Type } from '@expressive/orm';
import { Builder, Parameter } from '@expressive/orm/driver';

import { codecs } from '../codecs';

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

  /**
   * A fragment of raw SQL from `raw.sql`, run when awaited.
   *
   * Awaiting it resolves the rows, undecoded. Nested in another fragment it renders in place, its values bound in order.
   */
  interface Sql<T = any> extends PromiseLike<T[]> {
    /** Run it, resolving the rows changed. */
    run(): Promise<number>;
    catch<R = never>(onRejected?: ((reason: any) => R | PromiseLike<R>) | null): Promise<T[] | R>;
    finally(onFinally?: (() => void) | null): Promise<T[]>;
    /** The statement as the connection runs it. */
    toString(): string;
  }

  /** A condition for `all` or `any` - a fragment, or an empty value they skip. */
  type Condition = Sql | false | null | undefined | "" | 0;

  /** Builders for raw SQL on one connection, in its dialect. */
  interface Raw {
    /**
     * Raw SQL as a template - each value binds as one parameter, arrays and objects included.
     *
     * A nested fragment renders in place. Runs through `prepare` - in the current session and transaction, rows undecoded.
     * A fragment from another connection throws.
     */
    sql<T = any>(strings: TemplateStringsArray, ...values: unknown[]): Sql<T>;
    /**
     * Conditions joined with AND, in parentheses - empty values skipped, `TRUE` when none remain.
     *
     * Anything but a fragment or an empty value throws.
     */
    all(...conditions: Condition[]): Sql;
    /**
     * Conditions joined with OR, in parentheses - empty values skipped, `FALSE` when none remain.
     *
     * Anything but a fragment or an empty value throws.
     */
    any(...conditions: Condition[]): Sql;
    /**
     * An `IN` operand list, one parameter per value.
     *
     * An empty list renders an empty subquery, so `IN` matches nothing and `NOT IN` everything. Anything but an array throws.
     */
    list(values: readonly unknown[]): Sql;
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
   * Builders for raw SQL on this connection - `sql`, `all`, `any` and `list`, in its dialect.
   *
   * The same object each time; its members work destructured.
   *
   * @example
   * const { sql, all, list } = db.raw;
   * const rows = await sql`SELECT * FROM post WHERE ${all(sql`created > ${since}`, sql`status IN ${list(statuses)}`)}`;
   */
  get raw(): Connection.Raw {
    return builders(this);
  }

  /** A placeholder for `raw.sql`, by its index from 0. */
  protected param(_index: number){
    return "?";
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

class Statement<T> implements Connection.Sql<T> {
  constructor(
    private connection: Connection,
    private strings: readonly string[],
    private values: unknown[]
  ){}

  private render(params: unknown[]): string {
    return this.strings.reduce((text, string, i) => {
      const value = this.values[i - 1];
      const put = value instanceof Statement
        ? value.nest(this.connection, params)
        : this.connection["param"](params.push(value) - 1);

      return text + put + string;
    });
  }

  private nest(connection: Connection, params: unknown[]){
    if (connection !== this.connection)
      throw new Error("A raw SQL fragment can only nest in one from the same connection.");

    return this.render(params);
  }

  private prepare(){
    const params: unknown[] = [];
    const statement = this.connection.prepare(this.render(params));

    return { statement, params };
  }

  run(){
    const { statement, params } = this.prepare();

    return statement.run(params);
  }

  then<A = T[], B = never>(
    onFulfilled?: ((rows: T[]) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: any) => B | PromiseLike<B>) | null
  ): Promise<A | B> {
    const { statement, params } = this.prepare();

    return statement.all(params).then(onFulfilled, onRejected);
  }

  catch<R = never>(onRejected?: ((reason: any) => R | PromiseLike<R>) | null){
    return this.then(undefined, onRejected);
  }

  finally(onFinally?: (() => void) | null){
    return Promise.resolve(this).finally(onFinally);
  }

  toString(){
    return String(this.prepare().statement);
  }
}

function builders(connection: Connection): Connection.Raw {
  const fragment = <T = any>(strings: readonly string[], values: unknown[]) => new Statement<T>(connection, strings, values);

  const join = (separator: string, none: string) => (...conditions: Connection.Condition[]) => {
    const kept = conditions.filter(Boolean);

    for (const part of kept)
      if (!(part instanceof Statement))
        throw new TypeError(`all and any take sql fragments - got ${typeof part}.`);

    return kept.length
      ? fragment(["(", ...kept.slice(1).map(() => ` ${separator} `), ")"], kept)
      : fragment([none], []);
  };

  return {
    sql: (strings, ...values) => fragment(strings, values),
    all: join("AND", "TRUE"),
    any: join("OR", "FALSE"),
    list(values){
      if (!Array.isArray(values))
        throw new TypeError("list takes an array.");

      return values.length
        ? fragment(["(", ...values.slice(1).map(() => ", "), ")"], values)
        : fragment(["(SELECT NULL WHERE FALSE)"], []);
    }
  };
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
