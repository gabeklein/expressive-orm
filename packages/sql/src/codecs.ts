import { bool, date, json, num, str, type Connection, type Field } from '@expressive/orm';

type Codec = Connection.Codec;

type Sized = Field & { precision?: number, scale?: number, collate?: string };

const text: Codec = {
  datatypes: ["text", "varchar", "char", "uuid"],
  storage({ datatype, length, collate }: Sized){
    let storage: string = datatype;

    if (datatype.endsWith("char") && length)
      storage += `(${length})`;

    if (collate)
      storage += ` COLLATE "${collate}"`;

    return storage;
  },
  encode: (_field, value) => value,
  decode: (_field, value) => value
};

const number: Codec = {
  datatypes: ["integer", "smallint", "bigint", "real", "double", "numeric", "decimal"],
  storage({ datatype, precision, scale }: Sized){
    if (datatype === "double")
      return "double precision";

    if (precision !== undefined)
      return datatype + (scale === undefined ? `(${precision})` : `(${precision},${scale})`);

    return datatype;
  },
  encode: (_field, value) => value,
  decode: (_field, value) => typeof value == "number" ? value : parseFloat(value as string)
};

const boolean: Codec = {
  datatypes: ["boolean"],
  storage: () => "boolean",
  encode: (_field, value) => value,
  decode: (_field, value) => value === true || value === 1
};

const time: Codec = {
  datatypes: ["timestamp", "date", "time"],
  storage({ datatype, precision }: Sized){
    return precision === undefined ? datatype : `${datatype}(${precision})`;
  },
  encode({ datatype }, value){
    if (datatype === "date")
      return value;

    const iso = (value as Date).toISOString();

    return datatype === "time" ? iso.slice(11, 19) : iso;
  },
  decode({ datatype }, value){
    if (datatype === "date")
      return typeof value === "string" ? value.slice(0, 10) : day(value as Date);

    if (typeof value === "string" && datatype === "time")
      return new Date(`1970-01-01T${value}Z`);

    if (typeof value === "string" && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?$/.test(value))
      return new Date(value.replace(" ", "T") + "Z");

    return new Date(value as string | Date);
  }
};

function day(date: Date){
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(pad).join("-");
}

function pad(part: number, index: number){
  return String(part).padStart(index ? 2 : 4, "0");
}

const object: Codec = {
  datatypes: ["json"],
  storage: () => "text",
  encode: (_field, value) => JSON.stringify(value),
  decode(_field, value){
    try {
      return JSON.parse(value as string);
    }
    catch {
      return undefined;
    }
  }
};

/**
 * How SQL stores each field helper's values - keyed by the helper.
 *
 * `str` as text, `num` as its numeric type, `bool` as boolean, `json` as JSON text.
 * `date` as ISO 8601 text - a `timestamp` in UTC to the millisecond, a `time` as UTC `HH:MM:SS`.
 * A `date` datatype is a calendar day: it arrives and leaves as `YYYY-MM-DD` and is stored as is; a driver's Date reads as its local day.
 * A dialect replaces entries it stores differently.
 */
const codecs: ReadonlyMap<Function, Codec> = new Map<Function, Codec>([
  [str, text],
  [num, number],
  [bool, boolean],
  [date, time],
  [json, object]
]);

export { codecs };
