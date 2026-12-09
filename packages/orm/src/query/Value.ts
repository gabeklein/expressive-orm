import { Field } from '../Field';
import type { Builder } from './Builder';

class Value {}

class Now extends Value {
  toString(){
    return "now";
  }
}

/**
 * The current time - as a `fallback`, an `update` value, a written value or a comparison.
 *
 * Statics take it from the app's clock. A `Query` and a schema default render it in the database.
 */
const now = new Now();

type Moment<T> = NonNullable<T> extends Date ? Now : never;

function render(value: unknown): string {
  return value instanceof Value || value instanceof Field
    ? String(value)
    : String(JSON.stringify(value));
}

/** A query template's argument, resolved from the arguments when run. */
class Parameter extends Value {
  constructor(public index = -1){
    super();
  }

  digest(value: unknown){
    return value;
  }

  toParam(from: Record<string, any>){
    return this.digest(from[this.index]);
  }

  toString(){
    return "$" + this.index;
  }
}

/** A column of a `DataTable`, rendering as `<table>.<column>`. */
class DataField extends Value {
  field?: Field;

  constructor(
    public column: string,
    public table: DataTable){
    super();
  }

  get storage(){
    const { field, table } = this;
    return field && table.parent.connection ? table.parent.connection._storage(field) : "";
  }

  toString(){
    return `${this.table.name}.${this.column}`;
  }
}

/** In-memory rows used as a table in a query - what `where(rows)` adds, to join against or insert from. */
class DataTable<T extends Record<string, unknown> = any>
  extends Parameter implements Builder.ITable {

  proxy: { [K in keyof T]: Field<T[K]> };
  output: Record<string, unknown>[] = [];

  used = new Set<DataField>();
  joins: Cond[] = [];
  optional = false;
  fields = new Map<string, Field>();
  name = "input";

  constructor(
    public parent: Builder,
    input: Iterable<T>){

    super();

    const proxy: any = {};
    const keys = new Set<string>();

    for(const item of input)
      Object.keys(item).forEach(keys.add, keys);

    for(const key of keys){
      const value = new DataField(key, this);

      Object.defineProperty(proxy, key, {
        enumerable: true,
        get: () => {
          this.used.add(value);
          return value;
        }
      });
    }

    this.proxy = proxy;
    this.index = parent.params.length;

    parent.params.push(this);
    parent.tables.set(proxy, this);
    parent.pending.add(() => {
      Array.from(input, (entry, index) => {
        const emit: Record<string, unknown> = {};

        for(const { column, field } of this.used){
          if(!field)
            throw new Error(`Field for input ${column} is not defined.`);

          try {
            emit[column] = this.parent.digest(entry[column], field);
          }
          catch(err: unknown){
            throw new Error(`A provided value at \`${column}\` at index [${index}] is not acceptable.\n${(err as Error).message}`);
          }
        }

        this.output.push(emit);
      });
    });
  }

  toParam(): any {
    return Array.from(this.output, row => (
      Array.from(this.used, field => row[field.column])
    ))
  }

  toString(){
    return this.name;
  }
}

type Expression = Cond | Group | QueryTemplate;

class Cond {
  constructor(
    public readonly left: Field,
    public readonly op: string,
    public readonly right: unknown,
    public readonly restricted = false
  ){}
}

class Group {
  children = new Set<Expression>();

  add(left: Field | Expression, op?: string, right?: unknown){
    if(left instanceof Field)
      left = new Cond(left, op!, right!);

    this.children.add(left);

    return left;
  }

  delete(child: Expression){
    this.children.delete(child);
  }

  get size(){
    return this.children.size;
  }
}

/** Raw SQL in a query - a value from the `sql` tag, or a condition from `` where`...` ``. */
class QueryTemplate<T = any> extends Value {
  declare readonly returns?: T;

  readonly values: unknown[];

  constructor(public strings: readonly string[], values: unknown[], parent: Builder){
    super();

    this.values = values.map(value => {
      if (typeof value == "function")
        value = value();

      if (
        value instanceof Field || value instanceof Value || value == null ||
        typeof value == "string" || typeof value == "number" || typeof value == "boolean"
      )
        return value;

      throw new TypeError(`A query template takes columns, expressions and plain values - got ${value}.`);
    });

    parent.templates.add(this);
  }

  toString(){
    return "`" + this.strings.reduce((text, string, i) => text + render(this.values[i - 1]) + string) + "`";
  }
}

export {
  now,
  render,
  Value,
  Parameter,
  DataField,
  DataTable,
  Cond,
  Group,
  QueryTemplate,
  Expression,
  Moment
}
