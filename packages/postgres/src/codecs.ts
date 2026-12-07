import { date, type Connection, type Field } from '@expressive/orm';
import { codecs as sql } from '@expressive/sql';

type Time = Field & { precision?: number, timezone?: boolean };

const base = sql.get(date)!;

const time: Connection.Codec<Time> = {
  datatypes: ["timestamp", "date", "time"],
  storage({ datatype, precision, timezone }){
    let storage: string = datatype;

    if (timezone && datatype !== "date")
      storage += "tz";

    if (precision !== undefined && datatype !== "date")
      storage += ` (${precision})`;

    return storage;
  },
  encode(field, value){
    const out = base.encode(field, value) as string;

    return field.datatype === "timestamp" && !field.timezone ? out.slice(0, 23).replace("T", " ") : out;
  },
  decode(field, value){
    const { datatype, timezone } = field;

    if (datatype === "time" && timezone && typeof value == "string")
      return new Date(`1970-01-01T${value.replace(/([+-]\d\d)$/, "$1:00")}`);

    if (datatype === "timestamp" && !timezone)
      if (value instanceof Date)
        return new Date(value.getTime() - value.getTimezoneOffset() * 60000);
      else if (typeof value == "string")
        return base.decode(field, value.replace(" ", "T") + "Z");

    return base.decode(field, value);
  }
};

const codecs: ReadonlyMap<Function, Connection.Codec> = new Map([...sql, [date, time]]);

export { codecs };
