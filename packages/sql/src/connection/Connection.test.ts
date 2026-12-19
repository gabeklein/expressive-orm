import { describe, expect, it } from 'vitest';

import { bool, equal, greaterThan, isIn, isLike, isNull, notEqual, notNull, asc, desc, num, str, Type } from '@expressive/orm';
import { Builder } from '@expressive/orm/driver';

import { Connection } from './Connection';
import { Generator } from './Generator';

class Recorder extends Connection {
  log: [sql: string, params?: unknown[]][] = [];
  rows: Record<string, unknown>[] = [];

  get schema(){
    return "";
  }

  async sync(){
    (this as Connection).set({ ready: true });
    return this;
  }

  async plan(){
    return { steps: [], problems: [] };
  }

  prepare(builder: Builder){
    const sql = String(new Generator(builder));

    return {
      all: async (params?: unknown[]) => {
        this.log.push([sql, params]);
        return this.rows;
      },
      run: async (params?: unknown[]) => {
        this.log.push([sql, params]);
        return 1;
      },
      toString: () => sql
    };
  }
}

describe("floor", () => {
  class Foo extends Type {
    name = str();
    rank = num({ nullable: true });
    active = bool();
  }

  const db = Recorder.new([Foo]);

  it("will get with constraints", async () => {
    db.log = [];
    db.rows = [{ id: 1, name: "Gabe", rank: 3, active: 1 }];

    const [foo] = await Foo.query({
      name: [notEqual("Bob"), isLike("G%")],
      rank: [greaterThan(1), isIn([3, 4]), notNull(), asc()],
      active: equal(true),
      id: desc()
    }, 10);

    expect(foo).toEqual({ id: 1, name: "Gabe", rank: 3, active: true });
    expect(db.log).toEqual([[
      "SELECT `foo`.`id` AS \"id\", `foo`.`name` AS \"name\", `foo`.`rank` AS \"rank\", `foo`.`active` AS \"active\" " +
      "FROM `foo` " +
      "WHERE `foo`.`name` != ? AND `foo`.`name` LIKE ? AND `foo`.`rank` > ? AND `foo`.`rank` IN (?,?) AND `foo`.`rank` IS NOT NULL AND `foo`.`active` = ? " +
      "ORDER BY `foo`.`rank` asc,`foo`.`id` desc LIMIT 10",
      ["Bob", "G%", 1, 3, 4, true]
    ]]);
  })

  it("will offset a load", async () => {
    db.log = [];
    db.rows = [];

    await Foo.load({}, 10, 5);

    expect(db.log[0][0]).toMatch(/LIMIT 10 OFFSET 5/);
  })

  it("will get null", async () => {
    db.log = [];
    db.rows = [];

    await Foo.query({ rank: isNull() });
    await Foo.query({ rank: equal(null) });
    await Foo.query({ rank: notEqual(null) });

    expect(db.log.map(([sql]) => sql.slice(sql.indexOf("WHERE")))).toEqual([
      "WHERE `foo`.`rank` IS NULL ORDER BY `foo`.`id` desc",
      "WHERE `foo`.`rank` IS NULL ORDER BY `foo`.`id` desc",
      "WHERE `foo`.`rank` IS NOT NULL ORDER BY `foo`.`id` desc"
    ]);
  })

  it("will insert returning the row", async () => {
    db.log = [];
    db.rows = [{ id: 2, name: "Bob", rank: null, active: 0 }];

    const foo = await Foo.insert({ name: "Bob", active: false });

    expect(foo).toEqual({ id: 2, name: "Bob", rank: undefined, active: false });
    expect(db.log).toEqual([[
      "INSERT INTO `foo` (`name`,`active`) SELECT ?,? " +
      "RETURNING `foo`.`id` AS \"id\", `foo`.`name` AS \"name\", `foo`.`rank` AS \"rank\", `foo`.`active` AS \"active\"",
      ["Bob", false]
    ]]);
  })

  it("will insert without returning", async () => {
    db.log = [];

    await expect(db.insert("foo", { name: "Joe", active: true })).resolves.toBe(1);
    expect(db.log).toEqual([[
      "INSERT INTO `foo` (`name`,`active`) SELECT ?,?",
      ["Joe", true]
    ]]);
  })

  it("will check values with their field", async () => {
    db.log = [];

    await expect(db.insert("foo", { name: "Joe", active: 1 })).rejects.toThrow("Value must be a boolean.");
    await expect(db.update("foo", 1, { name: 3 })).rejects.toThrow("Value must be a string.");
    expect(db.log).toEqual([]);
  })

  it("will update by id", async () => {
    db.log = [];

    await Foo.update(2, { name: "Robert", rank: 4 });

    expect(db.log).toEqual([[
      "UPDATE `foo` SET `name` = ?,`rank` = ? WHERE `foo`.`id` = ?",
      ["Robert", 4, 2]
    ]]);
  })

  it("will remove by id", async () => {
    db.log = [];

    await Foo.delete(3);

    expect(db.log).toEqual([[
      "DELETE FROM `foo` WHERE `foo`.`id` = ?",
      [3]
    ]]);
  })

  it("will throw for a table not used", async () => {
    await expect(db.select("bar", [])).rejects.toThrow("Table bar is not used by this connection.");
  })

  it("will throw for a column not in table", async () => {
    await expect(db.select("foo", [["nope", "=", 1]])).rejects.toThrow("Column nope does not exist in foo.");
  })

  it("will key tables by schema", async () => {
    class Bar extends Type {
      static schema = "other";
    }

    const other = Recorder.new([Bar]);

    other.rows = [];

    await expect(other.select("other.bar", [])).resolves.toEqual([]);
    expect(other.log[0][0]).toBe("SELECT `T0`.`id` AS \"id\" FROM `other`.`bar` `T0`");
  })
})
