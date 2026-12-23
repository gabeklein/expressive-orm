import { describe, expect, it, vi } from 'vitest';

import { Connection } from './Connection';
import { Field } from './Field';
import { bool, date, json, num, str } from './fields';
import { Builder } from './query/Builder';
import { one } from './one';
import { isLike } from './where';
import { Memory } from './memory';
import { Type } from './Type';

class Store extends Connection {
  _db = Memory.new();

  select(...args: Parameters<Connection["select"]>){
    return this._db.select(...args);
  }

  insert(...args: Parameters<Connection["insert"]>){
    return this._db.insert(...args);
  }

  update(...args: Parameters<Connection["update"]>){
    return this._db.update(...args);
  }

  remove(...args: Parameters<Connection["remove"]>){
    return this._db.remove(...args);
  }
}

describe("using", () => {
  it("will be a Model", () => {
    const db = Store.new();
    const didUpdate = vi.fn();

    db.get(didUpdate);

    expect(db.using).toEqual(new Set());
    expect(didUpdate).toHaveBeenCalledTimes(1);
  })

  it("will bind types", () => {
    class Foo extends Type {}

    const db = Store.new([Foo]);

    expect(Foo.connection).toBe(db);
    expect(db.using).toEqual(new Set([Foo]));
  })

  it("will bind types by key", () => {
    class Foo extends Type {}

    const db = Store.new({ Foo });

    expect(Foo.connection).toBe(db);
  })

  it("will name a table by its key", () => {
    const a = class extends Type {};
    const b = class extends Type {};

    Store.new({ BlogPost: a, user: b });

    expect(a.table).toBe("blog_post");
    expect(b.ref).toBe("user");
  })

  it("will not name a table by its key if assigned", () => {
    class Foo extends Type {
      static table = "foo_table";
    }

    Store.new({ Bar: Foo });

    expect(Foo.table).toBe("foo_table");
  })

  it("will throw if a type is bound twice", () => {
    class Foo extends Type {}

    expect(() => Store.new({ A: Foo, B: Foo })).toThrow("Type Foo is bound twice.");
    expect(() => Store.new([Foo, Foo])).toThrow("Type Foo is bound twice.");
  })

  it("will not name a table by index", () => {
    class Foo extends Type {}

    Store.new([Foo]);

    expect(Foo.table).toBe("foo");
  })

  it("will forget a key on close", async () => {
    class Foo extends Type {}

    const db = Store.new({ Bar: Foo });

    expect(Foo.table).toBe("bar");

    await db.close();

    expect(Foo.table).toBe("foo");
  })

  it("will match tables across minified classes", async () => {
    const server = Memory.new();

    class Remote extends Connection {
      select(...args: Parameters<Connection["select"]>){
        return server.select(...args);
      }

      insert(...args: Parameters<Connection["insert"]>){
        return server.insert(...args);
      }

      update(...args: Parameters<Connection["update"]>){
        return server.update(...args);
      }

      remove(...args: Parameters<Connection["remove"]>){
        return server.remove(...args);
      }
    }

    const api = class a extends Type { name = str() };
    const app = class b extends Type { name = str() };

    Memory.new({ User: api });
    Remote.new({ User: app });

    await app.new({ name: "Gabe" });

    expect(api.table).toBe(app.table);
    await expect(server.select("user", [])).resolves.toEqual([{ id: 1, name: "Gabe" }]);
  })

  it("will throw if type already has a connection", () => {
    class Foo extends Type {}

    Store.new([Foo]);

    expect(() => Store.new([Foo])).toThrow("Type Foo already has assigned connection.");
  })

  it("will unbind types on close", async () => {
    class Foo extends Type {}

    const db = Store.new([Foo]);

    await db.close();

    expect(db.get(null)).toBe(true);
    expect(Foo.connection).not.toBe(db);
    expect(() => Store.new([Foo])).not.toThrow();
  })

  it("will not unbind a type bound elsewhere", async () => {
    class Foo extends Type {}

    const db = Store.new([Foo]);
    const other = Memory.new();

    Foo.connection = other;
    db.set(null);

    expect(Foo.connection).toBe(other);
  })
})

describe("detached", () => {
  it("will default to one detached connection", async () => {
    class Foo extends Type {}
    class Bar extends Type {}

    await Memory.new().close();

    expect(Foo.connection).toBe(Bar.connection);
    expect(Foo.loaded.size).toBe(0);
    await expect(Foo.connection.select("foo", [])).rejects.toThrow("No database connection.");
    await expect(Foo.connection.insert("foo", {})).rejects.toThrow("No database connection.");
    await expect(Foo.connection.update("foo", 1, {})).rejects.toThrow("No database connection.");
    await expect(Foo.connection.remove("foo", 1)).rejects.toThrow("No database connection.");
  })
})

describe("ambient", () => {
  it("will bind a type to the latest connection", () => {
    class Foo extends Type {}

    Store.new();
    const db = Store.new();

    expect(Foo.connection).toBe(db);
    expect(db.using).toEqual(new Set([Foo]));
  })

  it("will not bind the base Type", () => {
    const db = Store.new();

    expect(Type.connection).not.toBe(db);
    expect(db.using).toEqual(new Set());
  })

  it("will keep a bound type where it is", () => {
    class Foo extends Type {}

    const db = Store.new([Foo]);

    Store.new();

    expect(Foo.connection).toBe(db);
  })

  it("will stay with the connection it joined", () => {
    class Foo extends Type {}

    const db = Store.new();

    expect(Foo.connection).toBe(db);

    Store.new();

    expect(Foo.connection).toBe(db);
  })

  it("will not bind to a closed connection", async () => {
    class Foo extends Type {}

    const open = Store.new();
    const db = Store.new();

    expect(Foo.connection).toBe(db);

    await db.close();

    expect(Foo.hasOwnProperty("connection")).toBe(false);
    expect(Foo.connection).not.toBe(open);
    await expect(Foo.query()).rejects.toThrow("No database connection.");
  })

  it("will bind to a connection made after none", async () => {
    class Foo extends Type {}

    await Store.new().close();
    await expect(Foo.query()).rejects.toThrow("No database connection.");

    const db = Store.new();

    expect(Foo.connection).toBe(db);
  })

  it("will not bind to a connection with sync", async () => {
    class Foo extends Type {}

    const db = Store.new();

    db.sync = async () => {};

    expect(Foo.connection).not.toBe(db);
    expect(db.using).toEqual(new Set());
    await expect(Foo.query()).rejects.toThrow("No database connection.");
  })

  it("will refuse a type it can't store", () => {
    class Flag extends Type {
      on = bool();
    }

    class Coded extends Store {
      protected get codecs(){
        const codec: Connection.Codec = {
          datatypes: ["text", "integer"],
          storage: ({ datatype }: Field) => datatype,
          encode: (_field, value) => value,
          decode: (_field, value) => value
        };

        return new Map<Function, Connection.Codec>([[str, codec], [num, codec]]);
      }
    }

    Coded.new();

    expect(() => Flag.connection).toThrow("Coded can't store bool type 'boolean' (Flag.on).");
    expect(Flag.hasOwnProperty("connection")).toBe(false);
  })
})

describe("then", () => {
  it("will resolve without sync", async () => {
    const db = Memory.new();

    await expect(db).resolves.toBe(db);
    expect(db.then).toBeUndefined();
  })

  it("will sync when awaited", async () => {
    const db = Store.new();
    const sync = db.sync = vi.fn(async () => {
      db.set({ ready: true });
    });

    await db;
    await db;

    expect(sync).toHaveBeenCalledTimes(1);
    expect(db.ready).toBe(true);
  })

  it("will sync once for concurrent awaits", async () => {
    const db = Store.new();
    const sync = db.sync = vi.fn(async () => {
      await Promise.resolve();
      db.set({ ready: true });
    });

    await Promise.all([db.then(), db.then()]);

    expect(sync).toHaveBeenCalledTimes(1);
  })

  it("will resolve when sync returns the connection", async () => {
    const db = Store.new();

    db.sync = async () => {
      await Promise.resolve();
      db.set({ ready: true });
      return db;
    };

    await expect(db.then()).resolves.toBeUndefined();
  })

  it("will not sync when ready", async () => {
    const db = Store.new();
    const sync = db.sync = vi.fn(async () => {});

    db.set({ ready: true });
    await db.then();

    expect(sync).not.toHaveBeenCalled();
  })

  it("will collect instead of sync for a tool", async () => {
    const key = Symbol.for("@expressive/orm.collect");
    const found = new Set();
    const db = Store.new();
    const sync = db.sync = vi.fn(async () => {});

    Object.assign(globalThis, { [key]: found });

    try {
      await db;
    }
    finally {
      delete (globalThis as Record<symbol, unknown>)[key];
    }

    expect(sync).not.toHaveBeenCalled();
    expect(found).toEqual(new Set([db]));
  })

  it("will reject when sync fails", async () => {
    const db = Store.new();
    const failed = vi.fn();

    db.sync = () => Promise.reject(new Error("nope"));
    await db.then(undefined, failed);

    expect(failed).toHaveBeenCalledWith(new Error("nope"));
  })
})

describe("codecs", () => {
  const upper: Connection.Codec = {
    datatypes: ["text", "varchar"],
    storage: ({ datatype, length }: Field) => length ? `${datatype}(${length})` : datatype,
    encode: (_field, value) => String(value).toUpperCase(),
    decode: (_field, value) => String(value).toLowerCase()
  };

  const count: Connection.Codec = {
    datatypes: ["integer"],
    storage: () => "int",
    encode: (_field, value) => `#${value}`,
    decode: (_field, value) => Number(String(value).slice(1))
  };

  class Coded extends Store {
    protected get codecs(){
      return new Map<Function, Connection.Codec>([[str, upper], [num, count]]);
    }
  }

  it("will pass values through without codecs", () => {
    const db = Store.new();
    const field = new Field("name", { datatype: "text" });

    expect(db._encode(field, "a")).toBe("a");
    expect(db._decode(field, "a")).toBe("a");
    expect(db._storage(field)).toBe("text");
  })

  it("will store a field by its helper's codec", () => {
    class User extends Type {
      name = str({ datatype: "varchar", length: 8 });
    }

    const db = Coded.new([User]);
    const name = User.fields.get("name")!;

    expect(db._encode(name, "ann")).toBe("ANN");
    expect(db._decode(name, "ANN")).toBe("ann");
    expect(db._storage(name)).toBe("varchar(8)");
    expect(db._encode(name, null)).toBeNull();
    expect(db._decode(name, undefined)).toBeUndefined();
  })

  it("will store a relation by its key's codec", () => {
    class User extends Type {}

    class Post extends Type {
      author = one(User);
    }

    const db = Coded.new([User, Post]);
    const author = Post.fields.get("author")!;

    expect(db._encode(author, 3)).toBe("#3");
    expect(db._decode(author, "#3")).toBe(3);
    expect(db._storage(author)).toBe("int");
  })

  it("will refuse to bind a type it can't store", () => {
    class User extends Type {
      name = str();
      seen = date();
    }

    class Flag extends Type {
      on = bool();
    }

    expect(() => Coded.new([Flag, User])).toThrow("Coded can't store bool type 'boolean' (Flag.on).");
    expect(Flag.hasOwnProperty("connection")).toBe(false);
    expect(User.hasOwnProperty("connection")).toBe(false);
  })

  it("will refuse a datatype its codec lacks", () => {
    class Doc extends Type {
      body = str({ datatype: "uuid" });
    }

    expect(() => Coded.new([Doc])).toThrow("Coded can't store str type 'uuid' (Doc.body).");
  })

  it("will refuse a field without a helper", () => {
    const db = Coded.new();

    expect(() => db._encode(new Field("raw"), 1)).toThrow("Coded can't store a field of type '' (undefined.raw).");
  })

  it("will check and encode in a Builder", () => {
    class User extends Type {
      name = str();
    }

    Coded.new([User]);

    const builder = new Builder();
    const table = builder.use(User) as Record<string, Field>;

    expect(builder.encode(table.name, "ann")).toBe("ANN");
    expect(builder.decode(table.name, "ANN")).toBe("ann");
    expect(() => builder.encode(table.name, 3)).toThrow("Value must be a string.");
  })

  it("will check without a connection in a Builder", () => {
    const builder = new Builder();
    const field = new Field("data", { set: (value: unknown) => [value], get: (value: unknown) => `${value}!` });

    expect(builder.encode(field, 1)).toEqual([1]);
    expect(builder.decode(field, "a")).toBe("a!");
    expect(builder.decode(field, null)).toBe("undefined!");
  })

  it("will keep plain values in memory", async () => {
    class Event extends Type {
      static connection = Memory.new();
      at = date();
      data = json<{ tags: string[] }>();
    }

    const at = new Date("2024-06-01T12:00:00.000Z");
    const data = { tags: ["a"] };

    await Event.insert({ at, data });
    data.tags.push("b");

    const [row] = await Event.query({ at });

    expect(row).toEqual({ id: 1, at, data: { tags: ["a"] } });
    expect(await Event.count({ at: isLike("2024-06%") })).toBe(1);
  })
})

describe("identity map", () => {
  class User extends Type {
    name = str();
  }

  it("will be owned by the connection", async () => {
    const db = Store.new([User]);
    const user = await User.new({ name: "Gabe" });

    expect(db._loaded.get(User)!.get(user.id)).toBe(user);

    await db.close();
  })

  it("will destroy entities with the connection", async () => {
    const db = Store.new([User]);
    const user = await User.new({ name: "Gabe" });
    const destroyed = vi.fn();

    user.set(null, destroyed);
    db.set(null);

    expect(destroyed).toHaveBeenCalled();
    expect(db._loaded.size).toBe(0);
  })
})

describe("session", () => {
  class User extends Type {
    name = str();
  }

  class Clients extends Store {
    _routes(){
      return true;
    }

    async select(...args: Parameters<Connection["select"]>){
      await this.idle();
      return super.select(...args);
    }

    protected async transact<T>(fn: () => Promise<T>){
      return fn();
    }
  }

  it("will keep its own identity map", async () => {
    const db = Store.new([User]);
    const outer = await User.new({ name: "Gabe" });

    await db.update(User.ref, outer.id, { name: "Bob" });

    const inner = await db.session(() => User.get(outer.id));

    expect(inner).not.toBe(outer);
    expect(inner.name).toBe("Bob");
    expect(outer.name).toBe("Gabe");
    expect(await User.get(outer.id)).toBe(outer);
    expect(db._loaded.get(User)!.size).toBe(1);

    await db.close();
  })

  it("will not share entities between sessions", async () => {
    const db = Store.new([User]);
    const { id } = await User.insert({ name: "Gabe" });

    const [a, b] = await Promise.all([
      db.session(() => User.get(id)),
      db.session(() => User.get(id))
    ]);

    expect(a).not.toBe(b);
    expect(db._loaded.get(User)!.size).toBe(0);

    await db.close();
  })

  it("will share entities within a session", async () => {
    const db = Store.new([User]);
    const { id } = await User.insert({ name: "Gabe" });

    await db.session(async () => {
      expect(await User.get(id)).toBe(await User.get(id));
      expect(db._types()).toContain(User);
    });

    await db.close();
  })

  it("will return what fn returns", async () => {
    const db = Store.new([User]);

    expect(await db.session(() => 3)).toBe(3);
    await expect(db.session(() => { throw new Error("nope") })).rejects.toThrow("nope");

    await db.close();
  })

  it("will expose the client to the driver", async () => {
    const db = Store.new();
    const client = {};
    const other = {};

    expect(db._session()).toBeUndefined();

    await db.session(async () => {
      expect(db._session()!.client).toBe(client);

      await db.session(() => {
        expect(db._session()!.client).toBe(client);
      });

      await db.session(() => {
        expect(db._session()!.client).toBe(other);
      }, other);
    }, client);

    await db.session(() => {
      expect(db._session()!.client).toBeUndefined();
    });

    await db.close();
  })

  it("will start a fresh identity map when nested", async () => {
    const db = Store.new([User]);
    const { id } = await User.insert({ name: "Gabe" });

    await db.session(async () => {
      const outer = await User.get(id);
      const inner = await db.session(() => User.get(id));

      expect(inner).not.toBe(outer);
    });

    await db.close();
  })

  it("will hold a transaction per client", async () => {
    const db = Clients.new();
    const a = {};
    const b = {};
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => release = resolve);

    const first = db.session(() => db.transaction(async () => {
      order.push("a1");
      await held;
      order.push("a1 done");
    }), a);

    await new Promise(res => setTimeout(res));

    const second = db.session(() => db.transaction(() => { order.push("b") }), b);
    const third = db.session(() => db.transaction(() => { order.push("a2") }), a);

    await second;
    expect(order).toEqual(["a1", "b"]);

    release();
    await Promise.all([first, third]);
    expect(order).toEqual(["a1", "b", "a1 done", "a2"]);

    await db.close();
  })

  it("will lock a session on the connection's own client", async () => {
    const db = Clients.new();
    const client = {};
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => release = resolve);

    db._client = client;

    const outside = db.transaction(async () => {
      order.push("outside");
      await held;
      order.push("outside done");
    });

    await new Promise(res => setTimeout(res));

    const inside = db.session(() => db.transaction(() => { order.push("inside") }), client);

    await new Promise(res => setTimeout(res));
    expect(order).toEqual(["outside"]);

    release();
    await Promise.all([outside, inside]);
    expect(order).toEqual(["outside", "outside done", "inside"]);

    await db.close();
  })

  it("will keep a transaction to the client it opened on", async () => {
    const db = Clients.new();
    const a = {};
    const b = {};
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => release = resolve);

    const other = db.session(() => db.transaction(async () => {
      order.push("b1");
      await held;
      order.push("b1 done");
    }), b);

    await new Promise(res => setTimeout(res));

    await db.session(() => db.transaction(async () => {
      const outer = db._journal();

      expect(outer).toBeDefined();

      const inner = db.session(async () => {
        expect(db._journal()).toBeUndefined();

        await db.transaction(() => {
          order.push("b2");
          expect(db._journal()).not.toBe(outer);
        });
      }, b);

      await db.transaction(() => {
        expect(db._journal()).toBe(outer);
      });

      await new Promise(res => setTimeout(res));
      expect(order).toEqual(["b1"]);

      release();
      await inner;
    }), a);

    await other;
    expect(order).toEqual(["b1", "b1 done", "b2"]);

    await db.close();
  })

  it("will rejoin a client's transaction after a nested one on another", async () => {
    const db = Clients.new();
    const a = {};
    const b = {};

    const found = await db.session(() => db.transaction(async () => {
      const outer = db._journal();

      return db.session(() => db.transaction(() => (
        db.session(async () => {
          await db.select("item", []);
          return db._journal() === outer;
        }, a)
      )), b);
    }), a);

    expect(found).toBe(true);

    await db.transaction(async () => {
      await db.select("item", []);
      expect(db._journal()).toBeDefined();
    });

    await db.close();
  })

  it("will let the driver refuse a client before fn runs", async () => {
    class Picky extends Store {
      _admit(client: object){
        if (!("query" in client))
          throw new TypeError("Picky takes a client with query.");
      }
    }

    const db = Picky.new();
    const fn = vi.fn();

    await expect(db.session(fn, {})).rejects.toThrow("Picky takes a client with query.");
    expect(fn).not.toHaveBeenCalled();
    await expect(db.session(() => 1, { query(){} })).resolves.toBe(1);

    await db.close();
  })

  it("will join a transaction another connection opened on the same handle", async () => {
    const handle = {};
    const a = Clients.new();
    const b = Clients.new();

    a._client = handle;
    b._client = handle;

    await a.transaction(async () => {
      await b.select("item", []);
      expect(b._journal()).toBe(a._journal());
    });

    const c = {};

    await a.session(() => a.transaction(() => (
      b.session(async () => {
        await b.select("item", []);
        expect(b._journal()).toBe(a._journal());
      }, c)
    )), c);

    await a.close();
    await b.close();
  })

  it("will refuse to sync when awaited inside a transaction on its handle", async () => {
    const handle = {};
    const sync = vi.fn(async () => {});

    class Synced extends Clients {
      sync = sync;
    }

    const a = Clients.new();
    const b = Synced.new();

    a._client = handle;
    b._client = handle;

    await expect(a.transaction(async () => { await b })).rejects.toThrow("Synced can't sync inside a transaction - await it before one, or sync from a deploy step.");
    expect(sync).not.toHaveBeenCalled();

    await b;
    expect(sync).toHaveBeenCalledTimes(1);

    await a.close();
    await b.close();
  })

  it("will refuse to wait inside a transaction for a sync started outside", async () => {
    const handle = {};

    class Synced extends Clients {
      sync = vi.fn(async () => {
        await this.select("item", []);
      });
    }

    const a = Clients.new();
    const b = Synced.new();
    let enter!: () => void;
    let proceed!: () => void;
    const entered = new Promise<void>(res => enter = res);
    const gate = new Promise<void>(res => proceed = res);

    a._client = handle;
    b._client = handle;

    const transaction = a.transaction(async () => {
      enter();
      await gate;
      await b;
    });

    await entered;

    const outside = Promise.resolve(b);

    await new Promise(res => setTimeout(res));
    proceed();

    await expect(transaction).rejects.toThrow("Synced can't sync inside a transaction - await it before one, or sync from a deploy step.");
    await outside;
    expect(b.sync).toHaveBeenCalledTimes(1);

    await a.close();
    await b.close();
  })

  it("will refuse to wait for a sync started outside from a session on another client inside a transaction", async () => {
    const handle = {};

    class Synced extends Clients {
      sync = vi.fn(async () => {
        await this.select("item", []);
      });
    }

    const a = Clients.new();
    const b = Synced.new();
    let enter!: () => void;
    let proceed!: () => void;
    const entered = new Promise<void>(res => enter = res);
    const gate = new Promise<void>(res => proceed = res);

    a._client = handle;
    b._client = handle;

    const transaction = a.transaction(async () => {
      enter();
      await gate;
      await b.session(async () => { await b }, {});
    });

    await entered;

    const outside = Promise.resolve(b);

    await new Promise(res => setTimeout(res));
    proceed();

    await expect(transaction).rejects.toThrow("Synced can't sync inside a transaction - await it before one, or sync from a deploy step.");
    await outside;
    expect(b.sync).toHaveBeenCalledTimes(1);

    await a.close();
    await b.close();
  })

  it("will not join a transaction that ended", async () => {
    const handle = {};
    const a = Clients.new();
    const b = Clients.new();
    const order: string[] = [];
    let resume!: () => void;
    let release!: () => void;
    let late!: Promise<unknown>;

    a._client = handle;
    b._client = handle;

    await a.transaction(async () => {
      late = new Promise<void>(res => resume = res).then(async () => {
        expect(b._journal()).toBeUndefined();
        await b.select("item", []);
        order.push("late");
      });
    });

    const next = a.transaction(async () => {
      resume();
      await new Promise<void>(res => release = res);
      order.push("next");
    });

    await new Promise(res => setTimeout(res));
    expect(order).toEqual([]);

    release();
    await Promise.all([next, late]);
    expect(order).toEqual(["next", "late"]);

    await a.close();
    await b.close();
  })

  it("will run transactions one at a time on a driver that ignores the client", async () => {
    class Plain extends Store {
      async select(...args: Parameters<Connection["select"]>){
        await this.idle();
        return super.select(...args);
      }

      protected async transact<T>(fn: () => Promise<T>){
        return fn();
      }
    }

    const db = Plain.new();
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => release = resolve);

    const first = db.session(() => db.transaction(async () => {
      order.push("a");
      await held;
      order.push("a done");
    }), {});

    await new Promise(res => setTimeout(res));

    const second = db.session(() => db.transaction(() => { order.push("b") }), {});

    await new Promise(res => setTimeout(res));
    expect(order).toEqual(["a"]);

    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["a", "a done", "b"]);

    await db.close();
  })

  it("will sync when awaited in a session on a driver that ignores the client", async () => {
    const sync = vi.fn(async () => {});

    class Plain extends Store {
      sync = sync;
    }

    const db = Plain.new();

    await db.session(async () => { await db }, {});
    expect(sync).toHaveBeenCalledTimes(1);

    await db.close();
  })

  it("will sync when awaited in a session on the connection's own handle", async () => {
    const sync = vi.fn(async () => {});
    const own = {};

    class Synced extends Clients {
      sync = sync;
    }

    const db = Synced.new();

    db._client = own;

    await db.session(async () => { await db }, own);
    expect(sync).toHaveBeenCalledTimes(1);

    await db.close();
  })

  it("will reject a client that is not an object", async () => {
    const db = Store.new();

    await expect(db.session(() => {}, "tenant")).rejects.toThrow("A session client is the driver's handle, an object - not string.");
    await expect(db.session(() => 1, () => {})).resolves.toBe(1);

    await db.close();
  })

  it("will refuse to sync when awaited inside a session with a client", async () => {
    const sync = vi.fn(async () => {});

    class Synced extends Clients {
      sync = sync;
    }

    const db = Synced.new();

    await expect(db.session(async () => { await db }, {})).rejects.toThrow("Synced can't sync inside a session - await it outside one, or sync from a deploy step.");
    expect(sync).not.toHaveBeenCalled();

    await db.session(async () => { await db });
    expect(sync).toHaveBeenCalledTimes(1);

    await db.close();
  })

  it("will join an outside sync when awaited inside a session", async () => {
    let finish!: () => void;
    const sync = vi.fn(() => new Promise<void>(resolve => finish = resolve));

    class Synced extends Clients {
      sync = sync;
    }

    const db = Synced.new();
    const outside = Promise.resolve(db);

    await new Promise(res => setTimeout(res));

    const inside = db.session(async () => { await db }, {});

    finish();
    await Promise.all([outside, inside]);

    expect(sync).toHaveBeenCalledTimes(1);

    await db.close();
  })

  it("will keep an entity a nested session deleted", async () => {
    const db = Store.new([User]);
    const { id } = await User.insert({ name: "Gabe" });

    await db.session(async () => {
      const user = await User.get(id);

      await db.session(() => User.delete(id));

      expect(User.get(id)).toBe(user);
      expect(user.get(null)).toBe(false);
      await expect(User.one({ id }, false)).resolves.toBeUndefined();
    });

    await db.close();
  })

  it("will keep its map and client for work that outlives it", async () => {
    const db = Store.new([User]);
    const client = {};
    const { id } = await User.insert({ name: "Gabe" });
    let later!: Promise<[unknown, User]>;

    await db.session(() => {
      later = new Promise(res => setTimeout(res)).then(async () => [db._session()!.client, await User.get(id)]);
    }, client);

    const [seen, user] = await later;

    expect(seen).toBe(client);
    expect(db._loaded.get(User)?.get(id)).toBeUndefined();
    expect(user.name).toBe("Gabe");

    await db.close();
  })

  it("will not destroy session entities on close", async () => {
    const db = Store.new([User]);
    const { id } = await User.insert({ name: "Gabe" });
    const user = await db.session(() => User.get(id));
    const destroyed = vi.fn();

    user.set(null, destroyed);
    await db.close();

    expect(destroyed).not.toHaveBeenCalled();
  })

  it("will throw without AsyncLocalStorage", async () => {
    vi.resetModules();
    vi.spyOn(process, "getBuiltinModule" as any).mockReturnValue(undefined);

    try {
      const { Memory } = await import('./memory');
      const db = Memory.new();

      await expect(db.session(() => {})).rejects.toThrow("Sessions need AsyncLocalStorage from process.getBuiltinModule, which this runtime does not provide.");
    }
    finally {
      vi.restoreAllMocks();
      vi.resetModules();
    }
  })
})

describe("transaction", () => {
  it("will throw without driver support", async () => {
    const db = Store.new();

    await expect(db.transaction(() => {})).rejects.toThrow("Store does not support transactions.");
  })

  it("will throw without AsyncLocalStorage", async () => {
    vi.resetModules();
    vi.spyOn(process, "getBuiltinModule" as any).mockReturnValue(undefined);

    try {
      const { Memory } = await import('./memory');
      const db = Memory.new();

      await expect(db.transaction(() => {})).rejects.toThrow("Transactions need AsyncLocalStorage from process.getBuiltinModule, which this runtime does not provide.");
    }
    finally {
      vi.restoreAllMocks();
      vi.resetModules();
    }
  })
})

describe("on delete, after", () => {
  function setup(){
    const db = Memory.new();

    class Upload extends Type {
      static connection = db;
      path = str();
    }

    return { db, Upload };
  }

  async function seed(Upload: ReturnType<typeof setup>["Upload"], ...paths: string[]){
    for (const path of paths)
      await Upload.insert({ path });
  }

  it("will run after instance delete", async () => {
    const { Upload } = setup();
    const didDelete = vi.fn();

    await seed(Upload, "a.png");
    Upload.on({ delete: row => () => didDelete(row) });

    const upload = await Upload.get(1);

    await upload.delete();

    expect(didDelete).toHaveBeenCalledTimes(1);
    expect(didDelete).toHaveBeenCalledWith({ id: 1, path: "a.png" });
  })

  it("will run after static delete by id", async () => {
    const { Upload } = setup();
    const didDelete = vi.fn();

    await seed(Upload, "a.png", "b.png");
    Upload.on({ delete: row => () => didDelete(row) });

    await Upload.delete(2);

    expect(didDelete).toHaveBeenCalledWith({ id: 2, path: "b.png" });
  })

  it("will run after remove called directly", async () => {
    const { db, Upload } = setup();
    const didDelete = vi.fn();

    await seed(Upload, "a.png");
    Upload.on({ delete: row => () => didDelete(row) });

    await db.remove("upload", 1);

    expect(didDelete).toHaveBeenCalledWith({ id: 1, path: "a.png" });
  })

  it("will not run or select for a delete by filter", async () => {
    const { db, Upload } = setup();
    const didDelete = vi.fn();

    await seed(Upload, "a.png", "b.png", "c.txt");
    Upload.on({ delete: row => () => didDelete(row) });

    void db.select;
    const select = vi.spyOn(db, "select");

    expect(await Upload.delete({ path: isLike("%.png") })).toBe(2);
    expect(didDelete).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  })

  it("will pass relations as ids", async () => {
    const db = Memory.new();
    const didDelete = vi.fn();

    class User extends Type {
      static connection = db;
      name = str();
    }

    class File extends Type {
      static connection = db;
      owner = one(User);
    }

    await User.insert({ name: "Gabe" });
    await File.insert({ owner: 1 });
    File.on({ delete: row => () => didDelete(row) });

    await File.delete(1);

    expect(didDelete).toHaveBeenCalledWith({ id: 1, owner: 1 });
  })

  it("will await the handler", async () => {
    const { Upload } = setup();
    const done = vi.fn();

    await seed(Upload, "a.png");
    Upload.on({
      delete: () => async () => {
        await new Promise(resolve => setTimeout(resolve, 1));
        done();
      }
    });

    await Upload.delete(1);

    expect(done).toHaveBeenCalled();
  })

  it("will run every registration", async () => {
    const { Upload } = setup();
    const first = vi.fn();
    const second = vi.fn();

    await seed(Upload, "a.png");
    Upload.on({ delete: row => () => first(row) });
    Upload.on({ delete: row => () => second(row) });
    Upload.on({});

    await Upload.delete(1);

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  })

  it("will stop when removed", async () => {
    const { db, Upload } = setup();
    const didDelete = vi.fn();

    await seed(Upload, "a.png", "b.png");

    const release = Upload.on({ delete: row => () => didDelete(row) });

    expect(release()).toBe(true);

    void db.select;
    const select = vi.spyOn(db, "select");

    await Upload.delete(1);
    await Upload.delete({ path: "b.png" });

    expect(didDelete).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  })

  it("will not select without a hook", async () => {
    const { db, Upload } = setup();

    await seed(Upload, "a.png", "b.png");

    void db.select;
    const select = vi.spyOn(db, "select");

    await Upload.delete(1);
    await Upload.delete({ path: "b.png" });

    expect(select).not.toHaveBeenCalled();
  })

  it("will not run for a missing row", async () => {
    const { Upload } = setup();
    const didDelete = vi.fn();

    Upload.on({ delete: row => () => didDelete(row) });

    await Upload.delete(1);

    expect(didDelete).not.toHaveBeenCalled();
  })

  it("will log and not reject when a handler throws", async () => {
    const { Upload } = setup();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const after = vi.fn();
    const thrown = new Error("nope");

    await seed(Upload, "a.png");
    Upload.on({ delete: () => () => { throw thrown } });
    Upload.on({ delete: row => () => after(row) });

    await expect(Upload.delete(1)).resolves.toBeUndefined();

    expect(error).toHaveBeenCalledWith(thrown);
    expect(after).toHaveBeenCalled();
    expect(await Upload.count()).toBe(0);

    error.mockRestore();
  })

  it("will run after commit", async () => {
    const { db, Upload } = setup();
    const didDelete = vi.fn();

    await seed(Upload, "a.png", "b.png");
    Upload.on({ delete: row => () => didDelete(row) });

    await db.transaction(async () => {
      await Upload.delete(1);
      await (await Upload.get(2)).delete();
      expect(didDelete).not.toHaveBeenCalled();
    });

    expect(didDelete).toHaveBeenCalledTimes(2);
  })

  it("will not run after rollback", async () => {
    const { db, Upload } = setup();
    const didDelete = vi.fn();

    await seed(Upload, "a.png");
    Upload.on({ delete: row => () => didDelete(row) });

    await expect(db.transaction(async () => {
      await Upload.delete(1);
      throw new Error("rollback");
    })).rejects.toThrow("rollback");

    expect(didDelete).not.toHaveBeenCalled();
    expect(await Upload.count()).toBe(1);
  })

  it("will use the connection after commit", async () => {
    const { db, Upload } = setup();

    await seed(Upload, "a.png", "a.png.thumb");
    Upload.on({
      delete: ({ path }) => async () => {
        const [thumb] = await Upload.query({ path: `${path}.thumb` });
        await Upload.delete(thumb.id);
      }
    });

    await db.transaction(() => Upload.delete(1));

    expect(await Upload.count()).toBe(0);
  })

  it("will await handlers and not reject a transaction", async () => {
    const { db, Upload } = setup();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const done = vi.fn();

    await seed(Upload, "a.png");
    Upload.on({
      delete: () => async () => {
        await new Promise(resolve => setTimeout(resolve, 1));
        done();
        throw new Error("nope");
      }
    });

    await expect(db.transaction(() => Upload.delete(1))).resolves.toBeUndefined();

    expect(done).toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(await Upload.count()).toBe(0);

    error.mockRestore();
  })

  it("will not run for another connection", async () => {
    const { Upload } = setup();
    const other = Memory.new();
    const didDelete = vi.fn();

    class Shared extends Type {
      static connection = other;
      static table = "upload";
      path = str();
    }

    await Shared.insert({ path: "a.png" });
    Upload.on({ delete: row => () => didDelete(row) });

    await Shared.delete(1);

    expect(didDelete).not.toHaveBeenCalled();
  })
})

describe("on delete", () => {
  function setup(){
    const db = Memory.new();

    class Upload extends Type {
      static connection = db;
      path = str();
    }

    return { db, Upload };
  }

  it("will run before the row is removed", async () => {
    const { Upload } = setup();
    let count: number | undefined;

    await Upload.insert({ path: "a.png" });
    Upload.on({
      async delete(row){
        expect(row).toEqual({ id: 1, path: "a.png" });
        count = await Upload.count();
      }
    });

    await Upload.delete(1);

    expect(count).toBe(1);
    expect(await Upload.count()).toBe(0);
  })

  it("will cancel an instance delete", async () => {
    const { Upload } = setup();
    const didDelete = vi.fn();

    await Upload.insert({ path: "a.png" });
    Upload.on({ delete(){ throw new Error("locked") } });
    Upload.on({ delete: row => () => didDelete(row) });

    const upload = await Upload.get(1);

    await expect(upload.delete()).rejects.toThrow("locked");

    expect(upload.get(null)).toBe(false);
    expect(didDelete).not.toHaveBeenCalled();
    expect(await Upload.count()).toBe(1);
  })

  it("will cancel a static delete", async () => {
    const { db, Upload } = setup();
    const later = vi.fn();

    await Upload.insert({ path: "a.png" });
    Upload.on({ async delete(){ throw new Error("locked") } });
    Upload.on({ delete: later });

    await expect(Upload.delete(1)).rejects.toThrow("locked");
    await expect(db.remove("upload", 1)).rejects.toThrow("locked");

    expect(later).not.toHaveBeenCalled();
    expect(await Upload.count()).toBe(1);
  })

  it("will run before after, in order", async () => {
    const { Upload } = setup();
    const calls: string[] = [];

    await Upload.insert({ path: "a.png" });
    Upload.on({ delete: () => () => { calls.push("after") } });
    Upload.on({ delete: () => { calls.push("before 1") } });
    Upload.on({});
    Upload.on({ delete: () => { calls.push("before 2") } });

    await Upload.delete(1);

    expect(calls).toEqual(["before 1", "before 2", "after"]);
  })

  it("will not select for another table", async () => {
    const { db, Upload } = setup();

    class Note extends Type {
      static connection = db;
      text = str();
    }

    await Note.insert({ text: "hi" });
    Upload.on({ delete: vi.fn() });

    void db.select;
    const select = vi.spyOn(db, "select");

    await Note.delete(1);

    expect(select).not.toHaveBeenCalled();
    expect(await Note.count()).toBe(0);
  })

  it("will skip a missing row", async () => {
    const { Upload } = setup();
    const didDelete = vi.fn();

    Upload.on({ delete: didDelete });

    await Upload.delete(1);

    expect(didDelete).not.toHaveBeenCalled();
  })

  it("will stop when removed", async () => {
    const { db, Upload } = setup();
    const gate = vi.fn();
    const effect = vi.fn();

    await Upload.insert({ path: "a.png" });

    const stopBefore = Upload.on({ delete: gate });
    const stopAfter = Upload.on({ delete: row => () => effect(row) });

    expect(stopBefore()).toBe(true);
    expect(stopAfter()).toBe(true);

    void db.select;
    const select = vi.spyOn(db, "select");

    await Upload.delete(1);

    expect(gate).not.toHaveBeenCalled();
    expect(effect).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  })

  it("will not run for a delete by filter", async () => {
    const { Upload } = setup();
    const gate = vi.fn();

    await Upload.insert({ path: "a.png" });
    Upload.on({ delete: gate });

    await Upload.delete({ path: "a.png" });

    expect(gate).not.toHaveBeenCalled();
  })

  it("will roll back a transaction when it throws", async () => {
    const { db, Upload } = setup();
    const effect = vi.fn();

    await Upload.insert({ path: "a.png" });
    await Upload.insert({ path: "b.png" });
    Upload.on({
      delete(row){
        if (row.path == "b.png")
          throw new Error("locked");
      }
    });
    Upload.on({ delete: row => () => effect(row) });

    await expect(db.transaction(async () => {
      await Upload.delete(1);
      await Upload.delete(2);
    })).rejects.toThrow("locked");

    expect(effect).not.toHaveBeenCalled();
    expect(await Upload.count()).toBe(2);
  })

  it("will run inside the transaction", async () => {
    const { db, Upload } = setup();
    const calls: string[] = [];

    await Upload.insert({ path: "a.png" });
    Upload.on({ delete: () => { calls.push("before") } });
    Upload.on({ delete: () => () => { calls.push("after") } });

    await db.transaction(async () => {
      await Upload.delete(1);
      calls.push("inside");
    });

    expect(calls).toEqual(["before", "inside", "after"]);
  })
})

describe("on insert and update", () => {
  function setup(){
    class Stored extends Type {
      path = str();
    }

    class Upload extends Stored {
      static table = "upload";
      size = num();
    }

    const db = Memory.new({ Upload });
    const calls: unknown[] = [];

    return { db, calls, Stored, Upload };
  }

  it("will run a parent's hooks around an insert", async () => {
    const { db, calls, Stored, Upload } = setup();

    Stored.on({
      insert(row){
        if (row.path == "bad")
          throw new Error("nope");

        calls.push(row);

        return () => { calls.push("inserted") };
      }
    });

    await Upload.insert({ path: "a", size: 1 });
    await expect(Upload.insert({ path: "bad", size: 1 })).rejects.toThrow("nope");

    expect(calls).toEqual([{ id: undefined, path: "a", size: 1 }, "inserted"]);
    await expect(db.select("upload", [])).resolves.toEqual([{ id: 1, path: "a", size: 1 }]);
  })

  it("will run around an update by id with the row before and after", async () => {
    const { db, calls, Upload } = setup();

    await Upload.insert({ path: "a", size: 1 });

    const stop = Upload.on({
      update(row, next){
        if (next.size > 9)
          throw new Error("too big");

        calls.push([row.size, next.size, next.path]);

        return () => { calls.push("updated") };
      }
    });

    await Upload.update(1, { size: 2 });
    await expect(Upload.update(1, { size: 10 })).rejects.toThrow("too big");
    await Upload.update(5, { size: 3 });

    expect(calls).toEqual([[1, 2, "a"], "updated"]);
    await expect(db.select("upload", [])).resolves.toEqual([{ id: 1, path: "a", size: 2 }]);

    expect(stop()).toBe(true);
    await Upload.update(1, { size: 10 });

    expect(calls).toHaveLength(2);
  })

  it("will run only for rows of a class with a subset", async () => {
    class User extends Type {
      role = str();
    }

    class Admin extends User {
      static subset = { role: "admin" };
    }

    const db = Memory.new({ User });
    const kept = vi.fn(() => { throw new Error("Admins stay.") });

    Admin.on({ delete: kept });

    await db.insert("user", { role: "guest" });
    await db.insert("user", { role: "admin" });
    await User.delete(1);

    await expect(User.delete(2)).rejects.toThrow("Admins stay.");
    expect(kept).toHaveBeenCalledTimes(1);
  })

  it("will pick the class a row belongs to", async () => {
    class Person extends Type {
      static table = "person";
      kind = str();
    }

    class User extends Person {
      static subset = { kind: "user" };
      email = str({ nullable: true });
    }

    class Staff extends Person {
      static subset = { kind: "staff" };
      badge = num({ nullable: true });
    }

    const db = Memory.new([User, Staff]);
    const removed = vi.fn();

    Person.on({ delete: removed });

    await db.insert("person", { kind: "staff", badge: 7 });
    await db.insert("person", { kind: "guest" });
    await db.remove("person", 1);
    await db.remove("person", 2);

    expect(removed.mock.calls).toEqual([[{ id: 1, kind: "staff", badge: 7 }]]);
  })

  it("will compare a subset by value", async () => {
    class User extends Type {
      name = str();
    }

    class Post extends Type {
      author = one(User, { nullable: true });
      day = date();
    }

    Memory.new({ User, Post });

    const ann = await User.insert({ name: "Ann" });
    const day = new Date("2020-01-01");

    class Mine extends Post {
      static subset = { author: ann, day: new Date(day) };
    }

    const removed = vi.fn();

    Mine.on({ delete: removed });

    await Post.insert({ author: ann, day });
    await Post.insert({ author: null, day });
    await Post.delete(1);
    await Post.delete(2);

    expect(removed).toHaveBeenCalledTimes(1);
  })

  it("will reach a subclass bound by assignment", async () => {
    class Base extends Type {
      name = str();
    }

    class Own extends Base {
      static connection = Memory.new();
    }

    const inserted = vi.fn();

    Base.on({ insert: inserted });
    await Own.insert({ name: "a" });

    expect(inserted).toHaveBeenCalledWith({ id: undefined, name: "a" });
  })
})
