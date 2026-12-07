import { describe, expect, it } from 'vitest';

import { date, Type } from '@expressive/orm';

import { now } from './PostgresGenerator';

function column(define: () => unknown){
  class Test extends Type {
    value = define();
  }

  return Test.fields.get("value")!;
}

describe("now", () => {
  it("will match each date storage", () => {
    const utc = "(now() AT TIME ZONE 'UTC')";

    expect(now(column(() => date({ datatype: "date" })))).toBe(`${utc}::date`);
    expect(now(column(() => date({ datatype: "time" })))).toBe(`${utc}::time`);
    expect(now(column(() => date({ datatype: "time", timezone: true })))).toBe("now()::timetz");
    expect(now(column(() => date({ datatype: "timestamp", timezone: true })))).toBe("now()");
    expect(now(column(() => date()))).toBe(utc);
    expect(now()).toBe(utc);
  })
})
