import { sql as base } from '@expressive/sql';

const sql = {
  ...base,
  timestamptz: { datatype: "timestamp", timezone: true },
  timetz: { datatype: "time", timezone: true }
} as const;

export { sql };
