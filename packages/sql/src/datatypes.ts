import { now } from '@expressive/orm';

interface Datatypes {
  /** The current time - rendered by the database in the column's storage; statics take the app's clock. */
  readonly now: typeof now;
  /** `str` (default) - unbounded text. */
  readonly text: { readonly datatype: "text" };
  /** `str` - a UUID. As `key(sql.uuid)`, a UUIDv7 is generated on insert when absent. */
  readonly uuid: { readonly datatype: "uuid" };
  /** `num` (default) - 32-bit integer; a fraction or a value out of range throws on write. */
  readonly integer: { readonly datatype: "integer" };
  /** `num` - 16-bit integer; a fraction or a value out of range throws on write. */
  readonly smallint: { readonly datatype: "smallint" };
  /** `num` - 64-bit integer; a fraction throws on write. */
  readonly bigint: { readonly datatype: "bigint" };
  /** `num` - floating point. */
  readonly real: { readonly datatype: "real" };
  /** `num` - floating point, `double precision` in schema. */
  readonly double: { readonly datatype: "double" };
  /** `date` (default) - date and time. */
  readonly timestamp: { readonly datatype: "timestamp" };
  /** `date` - a calendar day, stored `YYYY-MM-DD` from the local day and read as local midnight. */
  readonly date: { readonly datatype: "date" };
  /** `date` - time of day, `HH:MM:SS` UTC, read on 1970-01-01. */
  readonly time: { readonly datatype: "time" };
  /** `str` - text up to `length` characters; longer throws on write. */
  readonly varchar: <N extends number>(length: N) => { readonly datatype: "varchar"; readonly length: N };
  /** `str` - fixed-length text; longer than `length` throws on write. */
  readonly char: <N extends number>(length: N) => { readonly datatype: "char"; readonly length: N };
  /**
   * `num` - exact decimal of `precision` digits, `scale` (default 0) after the point.
   *
   * A value past either throws on write.
   */
  readonly numeric: (precision: number, scale?: number) => { readonly datatype: "numeric"; readonly precision: number; readonly scale: number };
  /** `num` - exact decimal, as `numeric`. */
  readonly decimal: (precision: number, scale?: number) => { readonly datatype: "decimal"; readonly precision: number; readonly scale: number };
}

/**
 * Column datatypes, passed to a field helper - `str(sql.varchar(255))`, `date(sql.date)`.
 *
 * Each fits only the helpers named on it; elsewhere it is a type error.
 */
const sql: Datatypes = {
  now,
  text: { datatype: "text" },
  uuid: { datatype: "uuid" },
  integer: { datatype: "integer" },
  smallint: { datatype: "smallint" },
  bigint: { datatype: "bigint" },
  real: { datatype: "real" },
  double: { datatype: "double" },
  timestamp: { datatype: "timestamp" },
  date: { datatype: "date" },
  time: { datatype: "time" },
  varchar: <N extends number>(length: N) => ({ datatype: "varchar", length }) as const,
  char: <N extends number>(length: N) => ({ datatype: "char", length }) as const,
  numeric: (precision: number, scale = 0) => ({ datatype: "numeric", precision, scale }) as const,
  decimal: (precision: number, scale = 0) => ({ datatype: "decimal", precision, scale }) as const
};

export { sql };
