import { bool, date, json, num, one, many, str, Type, unique } from '@expressive/orm';

export function schema(){
  class Attorney extends Type {
    name = str();
    email = str({ datatype: "varchar", length: 40 }, unique);
    claims = many(Claim);
  }

  class Claim extends Type {
    attorney = one(Attorney, null);
    filed = date(null);
    due = date({ datatype: "date" }, null);
    amount = num({ datatype: "decimal", precision: 10, scale: 2 }, null);
    count = num(null);
    closed = bool(null);
    payment = json<string[]>(null);
  }

  return { Attorney, Claim, types: [Attorney, Claim] };
}
