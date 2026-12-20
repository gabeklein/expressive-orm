import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { def, get, Model } from '@expressive/mvc';

import { Connection } from './Connection';
import { Field } from './Field';
import { Memory } from './memory';
import { Query } from './query/Query';
import { Type } from './Type';
import { asc, desc, equal, greaterThan, isIn, isLike, isNull, lessThan, notEqual, notNull, Where } from './where';
import { bool, date, json, key, lazy, now, num, one, optional, orNull, many, str, uuid } from '.';

function spy<K extends "select" | "insert" | "update" | "remove">(connection: Connection, key: K) {
  void connection[key];
  return vi.spyOn(connection, key);
}

class Live extends Connection {
  _db = Memory.new();
  _emit?: (change: Connection.Change) => void;
  _subscribed = 0;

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

  subscribe(listener: (change: Connection.Change) => void){
    this._emit = listener;
    this._subscribed++;

    return () => {
      this._emit = undefined;
    };
  }
}

const settled = () => new Promise(res => setTimeout(res));

function connect(){
  return class Table extends Type {
    static connection = Memory.new();
  }
}

it("will be a Model", async () => {
  class User extends connect() {
    name = str();
  }

  const user = await User.new({ name: "John" });

  expect(user).toBeInstanceOf(Model);
  expect(user.get()).toEqual({ id: 1, name: "John" });

  const didUpdate = vi.fn();

  user.set(didUpdate);
  await user.set({ name: "Jane" });

  expect(user.name).toBe("Jane");
  expect(didUpdate).toHaveBeenCalledWith("name", user);
});

it("will throw on assignment", async () => {
  class User extends connect() {
    name = str();
  }

  const user = await User.new({ name: "John" });

  expect(() => user.name = "Jane").toThrow("User.name is read-only; use set().");
  expect(() => user.id = 2).toThrow("User.id is read-only; use set().");
  expect(user.name).toBe("John");
});

it("will allow for methods", async () => {
  const didGreet = vi.fn();

  class User extends connect() {
    name = str();

    greet() {
      didGreet(`Hello, ${this.name}`);
    }
  }

  const user = await User.new({ name: "John" });

  expect(user.id).toBe(1);
  expect(user.name).toBe("John");

  user.greet();

  expect(didGreet).toHaveBeenCalledWith("Hello, John");

  await user.set({ name: "John Doe" });

  user.greet();

  expect(didGreet).toHaveBeenCalledWith("Hello, John Doe");
})

it("will throw if no connection", async () => {
  class User extends Type {
    name = str();
  }

  await Memory.new().close();

  await expect(User.query()).rejects.toThrow("No database connection.");
})

describe("fields", () => {
  it("will collect fields without an instance", () => {
    class User extends connect() {
      name = str();
      fullName = str({ column: "full" });
    }

    const { fields } = User;

    expect([...fields.keys()]).toEqual(["id", "name", "fullName"]);
    expect(fields.get("name")).toBeInstanceOf(Field);
    expect(fields.get("fullName")!.column).toBe("full");
    expect(User.fields).toBe(fields);
  })

  it("will use fields of first instance", async () => {
    class User extends connect() {
      name = str();
    }

    await User.new({ name: "A" });

    expect([...User.fields.keys()]).toEqual(["id", "name"]);
  })

  it("will not insert to collect fields", async () => {
    class User extends connect() {
      name = str();
    }

    const insert = spy(User.connection, "insert");

    expect([...User.fields.keys()]).toEqual(["id", "name"]);
    await settled();
    expect(insert).not.toHaveBeenCalled();
    expect(User.loaded.size).toBe(0);
  })

  it("will apply nullable and optional", () => {
    class User extends connect() {
      a = str(orNull);
      b = str(optional);
      c = str(null, undefined, false);
    }

    const { a, b, c } = Object.fromEntries(User.fields);

    expect(a.nullable).toBe(true);
    expect(b.optional).toBe(true);
    expect(c.nullable).toBe(true);
  })

  it("will carry column metadata", () => {
    class User extends connect() {
      name = str({ datatype: "varchar", length: 3, unique: true });
    }

    class Post extends connect() {
      user = one(User);
    }

    const name = User.fields.get("name")!;

    expect(name.datatype).toBe("varchar");
    expect(name.length).toBe(3);
    expect(name.unique).toBe(true);
    expect(name.kind).toBe(String);
    expect(name.parent).toBe(User);
    expect(Post.fields.get("user")!.reference).toBe(User.fields.get("id"));
  })
})

describe("columns", () => {
  class Table extends connect() {}

  class User extends Table {
    static table = "user";
    name = str();
    age = num(orNull);
  }

  class Post extends Table {
    static table = "post";
    title = str();
    when = date(orNull);
    user = one(User);
    editor = one(User, orNull, lazy, { column: "editor_id" });
  }

  const ready = (async () => {
    await Table.connection.insert("user", { name: "Gabe" });
    await Table.connection.insert("user", { name: "Bob" });
    await Table.connection.insert("post", { title: "Hello", user_id: 1, editor_id: 2 });
  })();

  it("will output columns", async () => {
    const user = await User.new({ name: "John" });

    expect(user.columns).toEqual({ id: user.id, name: "John", age: undefined });
    expect(Object.isFrozen(user.columns)).toBe(true);
    expect(user.get()).not.toHaveProperty("columns");
  })

  it("will throw on assignment", async () => {
    const user = await User.new({ name: "John" });

    expect(() => user.columns = {}).toThrow(`${user}.columns is read-only.`);
  })

  it("will read eager relation as id", async () => {
    await ready;
    const post = await Post.get(1);

    expect(post.user).toBeInstanceOf(User);
    expect(post.columns.user).toBe(1);
  })

  it("will read lazy relation as id without loading", async () => {
    await ready;
    User.loaded.delete(2);
    Post.loaded.delete(1);

    const post = await Post.get(1);
    const select = spy(Table.connection, "select");

    expect(post.columns).toEqual({ id: post.id, title: "Hello", when: undefined, user: 1, editor: 2 });
    expect(select).not.toHaveBeenCalled();

    const pending = (() => { try { return post.editor } catch (e) { return e } })();

    expect(pending).toBeInstanceOf(Promise);
    expect(post.columns.editor).toBe(2);

    await pending;

    expect(select).toHaveBeenCalledTimes(1);
    expect(post.columns.editor).toBe(2);

    select.mockRestore();
  })

  it("will read relation created by instance", async () => {
    await ready;
    const user = await User.get(1);
    const post = await Post.new({ title: "Draft", user });

    expect(post.columns).toEqual({ id: post.id, title: "Draft", when: undefined, user: 1, editor: undefined });
  })

  it("will update effect on column and relation", async () => {
    await ready;
    const gabe = await User.get(1);
    const bob = await User.get(2);
    const post = await Post.new({ title: "Draft", user: gabe });
    const effect = vi.fn();

    post.get($ => void effect($.columns));

    expect(effect).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Draft", user: 1 }));

    await post.set({ title: "Final" });
    await expect.poll(() => effect.mock.calls.length).toBe(2);
    expect(effect).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Final", user: 1 }));

    await post.set({ user: bob });
    await expect.poll(() => effect.mock.calls.length).toBe(3);
    expect(effect).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Final", user: 2 }));
  })

  it("will update effect on settled live update", async () => {
    await ready;
    const post = await Post.get(1);
    const effect = vi.fn();

    post.get($ => void effect($.columns.title));

    await Table.connection.update("post", post.id, { title: "Changed" });

    await expect.poll(() => effect.mock.calls.length).toBe(2);
    expect(effect).toHaveBeenLastCalledWith("Changed");

    await Table.connection.update("post", post.id, { title: "Hello" });
  })

  it("will insert from columns", async () => {
    await ready;
    const post = await Post.get(1);
    const { id, ...row } = post.columns;
    const copy = await Post.insert(row);

    expect(copy).toEqual({ ...post.columns, id: copy.id });
  })

  it("will serialize as JSON", async () => {
    await ready;
    const when = new Date("2024-01-01T00:00:00.000Z");
    const user = await User.get(1);
    const post = await Post.new({ title: "Draft", when, user });

    expect(JSON.parse(JSON.stringify(post.columns))).toEqual({
      id: post.id, title: "Draft", when: when.toISOString(), user: 1
    });
  })
})

describe("codecs", () => {
  class Thing extends connect() {
    flag = bool();
    when = date(orNull);
    data = json<{ a: number }>(orNull);
    count = num(orNull);
  }

  it("will round-trip values", async () => {
    const when = new Date("2024-01-01T00:00:00.000Z");
    const thing = await Thing.insert({ flag: true, when, data: { a: 1 }, count: 3 });

    expect(thing.flag).toBe(true);
    expect(thing.when).toEqual(when);
    expect(thing.data).toEqual({ a: 1 });
    expect(thing.count).toBe(3);
  })

  it("will round-trip empty values", async () => {
    const thing = await Thing.insert({ flag: false, when: undefined, data: undefined, count: undefined });

    expect(thing.flag).toBe(false);
    expect(thing.when).toBeUndefined();
    expect(thing.data).toBeUndefined();
    expect(thing.count).toBeUndefined();
  })

  it("will store null for falsy date", async () => {
    const thing = await Thing.insert({ flag: true, when: null });

    expect(thing.when).toBeUndefined();
  })

  it("will parse missing boolean as undefined", async () => {
    await Thing.connection.insert(Thing.ref, { data: null });

    const thing = await Thing.one();

    expect(thing.flag).toBeUndefined();
  })
})

describe("rows", () => {
  class Table extends connect() {}

  class User extends Table {
    static table = "user";
    name = str();
  }

  class Post extends Table {
    static table = "post";
    title = str();
    when = date(orNull);
    data = json<{ a: number }>(orNull);
    user = one(User);
    editor = one(User, orNull, { column: "editor_id" });
  }

  it("will read frozen plain rows", async () => {
    const user = await User.insert({ name: "Gabe" });
    const when = new Date(0);
    const post = await Post.insert({ title: "Hello", when, data: { a: 1 }, user });
    const reads = [post, ...await Post.query({ id: post.id }), ...await Post.query()];

    expect(post).toEqual({ id: 1, title: "Hello", when, data: { a: 1 }, user: 1, editor: undefined });

    for (const row of reads) {
      expect(row).toEqual(post);
      expect(row).not.toBeInstanceOf(Type);
      expect(Object.isFrozen(row)).toBe(true);
    }

    expect(JSON.parse(JSON.stringify(post))).toEqual({
      id: 1, title: "Hello", when: when.toISOString(), data: { a: 1 }, user: 1
    });
    expect(User.loaded.size).toBe(0);
    expect(Post.loaded.size).toBe(0);
  })
})

describe("insert", () => {
  it("will return the stored row", async () => {
    const db = Memory.new();
    const { insert } = db;

    class Post extends Type {
      static connection = Object.assign(db, {
        insert: (table: string, row: Record<string, any>) => insert(table, { status: "draft", ...row }, true)
      });

      title = str();
      status = str(optional);
    }

    const post = await Post.insert({ title: "Hello" });

    expect(post).toEqual({ id: 1, title: "Hello", status: "draft" });
    expect(Object.isFrozen(post)).toBe(true);
    expect(Post.loaded.size).toBe(0);
  })

  it("will throw on missing required field", async () => {
    class User extends connect() {
      name = str();
    }

    // @ts-expect-error
    await expect(User.insert({})).rejects.toThrow("Missing required field: name");
  })

  it("will apply subset", async () => {
    class User extends connect() {
      static subset = { role: "admin" };
      name = str();
      role = str();
    }

    const user = await User.insert({ name: "John" } as any);

    expect(user.role).toBe("admin");
  })

  it("will use schema in ref", async () => {
    class User extends connect() {
      static schema = "app";
      static table = "user";
      name = str();
    }

    await User.insert({ name: "John" });

    expect(User.ref).toBe("app.user");
    await expect(User.connection.select("app.user", [])).resolves.toEqual([{ id: 1, name: "John" }]);
  })

  it("will derive table from each class name", () => {
    class BlogPost extends connect() {}
    class Comment extends connect() {}

    expect(BlogPost.table).toBe("blog_post");
    expect(Comment.table).toBe("comment");
    expect(BlogPost.ref).toBe("blog_post");
  })

  it("will not inherit a parent's ref", () => {
    class Person extends connect() {
      static table = "person";
    }

    expect(Person.ref).toBe("person");

    class Author extends Person {
      static table = "author";
    }

    expect(Author.ref).toBe("author");
  })
})

describe("update", () => {
  class User extends connect() {
    name = str();
    age = num(orNull);
  }

  it("will update by id", async () => {
    const { id } = await User.insert({ name: "John" });

    await expect(User.update(id, { name: "Bob" })).resolves.toBeUndefined();
    await expect(User.one({ id })).resolves.toEqual({ id, name: "Bob", age: undefined });
  })

  it("will settle a loaded entity by id", async () => {
    const user = await User.new({ name: "John" });
    const select = spy(User.connection, "select");

    await User.update(user.id, { name: "Bob", age: 30 });

    expect(user.name).toBe("Bob");
    expect(user.age).toBe(30);
    expect(select).not.toHaveBeenCalled();

    select.mockRestore();
  })
})

describe("set", () => {
  class User extends connect() {
    name = str();
    age = num(orNull);
  }

  it("will update record", async () => {
    const user = await User.new({ name: "John" });

    await user.set({ age: 30 });

    expect(user.age).toBe(30);
    expect(user.name).toBe("John");

    const [row] = await User.connection.select(User.ref, [["id", "=", user.id]]);

    expect(row).toEqual({ id: user.id, name: "John", age: 30 });
  })

  it("will write once", async () => {
    const update = spy(User.connection, "update");
    const user = await User.new({ name: "John" });

    await user.set({ name: "Bob", age: 20 });

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(User.ref, user.id, { name: "Bob", age: 20 });

    update.mockRestore();
  })

  it("will not write an empty patch", async () => {
    const user = await User.new({ name: "John" });
    const update = spy(User.connection, "update");

    await expect(user.set({})).resolves.toEqual([]);
    expect(update).not.toHaveBeenCalled();

    update.mockRestore();
  })

  it("will settle after write", async () => {
    const user = await User.new({ name: "John" });
    const update = spy(User.connection, "update");
    let write!: () => void;
    const didUpdate = vi.fn();

    update.mockImplementationOnce(() => new Promise<void>(res => write = res));
    user.set(didUpdate);

    const pending = user.set({ name: "Bob", age: 30 });

    expect([...pending]).toEqual([]);
    await settled();

    expect(user.name).toBe("John");
    expect(didUpdate).not.toHaveBeenCalled();

    write();

    await expect(pending).resolves.toEqual(["name", "age"]);
    expect(user.name).toBe("Bob");
    expect(didUpdate).toHaveBeenCalledTimes(2);

    update.mockRestore();
  })

  it("will notify an effect once", async () => {
    const user = await User.new({ name: "John" });
    const effect = vi.fn();

    user.get($ => void effect($.name, $.age));
    await user.set({ name: "Bob", age: 30 });

    expect(effect).toHaveBeenCalledTimes(2);
    expect(effect).toHaveBeenLastCalledWith("Bob", 30);
  })

  it("will clear nullable column", async () => {
    const user = await User.new({ name: "John", age: 30 });

    await user.set({ age: null });

    const [row] = await User.connection.select(User.ref, [["id", "=", user.id]]);

    expect(row.age).toBeNull();
    expect(user.age).toBeUndefined();
  })

  it("will throw on invalid value", async () => {
    const user = await User.new({ name: "John" });
    const update = spy(User.connection, "update");

    await expect(user.set({ age: "old" as any })).rejects.toThrow("Got 'old' but value must be a number.");
    expect(update).not.toHaveBeenCalled();
    expect(user.age).toBeUndefined();

    update.mockRestore();
  })

  it("will apply prepare", async () => {
    class Account extends connect() {
      name = str();

      protected static async prepare(data: any, partial?: boolean) {
        return super.prepare({ ...data, name: data.name?.toUpperCase() }, partial);
      }
    }

    const account = await Account.new({ name: "john" });

    await account.set({ name: "bob" });

    expect(account.name).toBe("BOB");
  })

  it("will notify observers on read-back", async () => {
    class Event extends connect() {
      when = date();
    }

    const event = await Event.new({ when: new Date(0) });
    const assigned = new Date(1);
    const didUpdate = vi.fn();

    event.set(didUpdate);
    await event.set({ when: assigned });

    expect(didUpdate).toHaveBeenCalledWith("when", event);
    expect(event.when).not.toBe(assigned);
    expect(event.when).toEqual(assigned);
  })

  it("will pass other forms to Model", async () => {
    const user = await User.new({ name: "John" });
    const didSet = vi.fn();
    const release = user.set("name", didSet);

    await expect(user.set("name")).resolves.toEqual(["name"]);
    expect(didSet).toHaveBeenCalledTimes(1);
    expect(release()).toBe(true);
    await expect(user.set()).resolves.toEqual([]);
  })

  it("will set relation by id, row or entity", async () => {
    class Table extends connect() {}

    class Author extends Table {
      static table = "author";
      name = str();
    }

    class Book extends Table {
      static table = "book";
      name = str();
      author = one(Author);
    }

    const gabe = await Author.new({ name: "Gabe" });
    const alice = await Author.new({ name: "Alice" });
    const bob = await Author.insert({ name: "Bob" });
    const book = await Book.new({ name: "Book", author: gabe });
    const update = spy(Book.connection, "update");

    await book.set({ author: alice.id });

    expect(update).toHaveBeenLastCalledWith("book", book.id, { author_id: alice.id });
    expect(book.author).toBe(alice);

    await book.set({ author: bob });

    expect(update).toHaveBeenLastCalledWith("book", book.id, { author_id: bob.id });
    expect(book.author).toBe(Author.loaded.get(bob.id));
    expect(book.author.name).toBe("Bob");

    await book.set({ author: gabe });

    expect(update).toHaveBeenLastCalledWith("book", book.id, { author_id: gabe.id });
    expect(book.author).toBe(gabe);

    update.mockRestore();
  })

  it("will reject on deleted entity", async () => {
    const user = await User.new({ name: "John" });

    await user.delete();

    await expect(user.set({ name: "Bob" })).rejects.toThrow(`User ${user.id} was deleted.`);
  })

  it("will reject before loaded", async () => {
    const user = User.get(999);
    const created = User.new({ name: "Bob" });

    await expect(user.set({ name: "Bob" })).rejects.toThrow("User is not loaded yet.");
    await expect(created.set({ name: "Bob" })).rejects.toThrow("User is not loaded yet.");
    await expect(user).rejects.toThrow();
    await created;
  })
})

describe("new", () => {
  class User extends connect() {
    name = str();
    age = num(orNull);
  }

  it("will insert and resolve entity", async () => {
    const insert = spy(User.connection, "insert");
    const user = await User.new({ name: "John" });

    expect(user).toBeInstanceOf(User);
    expect("then" in user).toBe(false);
    expect(insert).toHaveBeenCalledWith(User.ref, { name: "John" }, true);
    expect(user.columns).toEqual({ id: user.id, name: "John", age: undefined });
    await expect(User.one({ id: user.id })).resolves.toEqual(user.columns);

    insert.mockRestore();
  })

  it("will register in identity map", async () => {
    const user = await User.new({ name: "John" });

    expect(User.loaded.get(user.id)).toBe(user);
    expect(User.get(user.id)).toBe(user);
  })

  it("will suspend columns until inserted", async () => {
    const user = User.new({ name: "John" });
    const pending = (() => { try { return user.name } catch (e) { return e } })();

    expect(pending).toBeInstanceOf(Promise);

    await pending;

    expect(user.name).toBe("John");
  })

  it("will assign defaults from inserted row", async () => {
    const db = Memory.new();
    const { insert } = db;

    class Post extends Type {
      static connection = Object.assign(db, {
        insert: (table: string, row: Record<string, any>) => insert(table, { status: "draft", ...row }, true)
      });

      status = str(optional);
    }

    const post = await Post.new({});

    expect(post.id).toBe(1);
    expect(post.status).toBe("draft");
  })

  it("will apply subset", async () => {
    class Admin extends connect() {
      static subset = { role: "admin" };
      name = str();
      role = str();
    }

    const admin = await Admin.new({ name: "John" } as any);

    expect(admin.role).toBe("admin");
  })

  it("will reject and destroy on failure", async () => {
    const didCatch = vi.fn();
    const release = Model.on({ catch: didCatch });
    // @ts-expect-error
    const user = User.new({});
    const destroyed = vi.fn();
    const pending = (() => { try { return user.name } catch (e) { return e } })();

    user.set(null, destroyed);

    try {
      await expect(user).rejects.toThrow("Missing required field: name");
      await expect(pending).rejects.toThrow("Missing required field: name");
      await settled();
    }
    finally {
      release();
    }

    expect(destroyed).toHaveBeenCalled();
    expect([...User.loaded.values()]).not.toContain(user);
    expect(didCatch).not.toHaveBeenCalled();
  })

  it("will report failure not awaited", async () => {
    const didCatch = vi.fn();
    const release = Model.on({ catch: didCatch });
    // @ts-expect-error
    const user = User.new({});
    const pending = (() => { try { return user.name } catch (e) { return e } })();

    try {
      await expect(pending).rejects.toThrow("Missing required field: name");
    }
    finally {
      release();
    }

    expect(didCatch).toHaveBeenCalledWith(expect.objectContaining({ message: "Missing required field: name" }), "setup", undefined);
  })

  it("will reject on driver error", async () => {
    const failure = new Error("Insert failed");
    const didCatch = vi.fn();
    const release = Model.on({ catch: didCatch });
    const insert = spy(User.connection, "insert").mockRejectedValueOnce(failure);

    try {
      await expect(User.new({ name: "John" })).rejects.toBe(failure);
      await settled();
    }
    finally {
      release();
      insert.mockRestore();
    }

    expect(didCatch).not.toHaveBeenCalled();
  })
})

describe("delete", () => {
  it("will delete record", async () => {
    class User extends connect() {
      name = str();
    }

    const user = await User.new({ name: "John" });

    await user.delete();

    await expect(User.query()).resolves.toEqual([]);
  })

  it("will evict and destroy entity", async () => {
    class User extends connect() {
      name = str();
    }

    const user = await User.new({ name: "John" });
    const destroyed = vi.fn();

    user.set(null, destroyed);
    await user.delete();

    expect(destroyed).toHaveBeenCalled();
    expect(User.loaded.has(user.id)).toBe(false);
  })

  it("will throw on write after delete", async () => {
    class User extends connect() {
      name = str();
    }

    const user = await User.new({ name: "John" });

    await user.delete();

    await expect(user.set({ name: "Bob" })).rejects.toThrow(`User ${user.id} was deleted.`);
    await expect(user.delete()).rejects.toThrow(`User ${user.id} was deleted.`);
    expect(user.name).toBe("John");
  })

  it("will call onDelete", async () => {
    const didDelete = vi.fn();

    class User extends connect() {
      name = str();

      protected async onDelete() {
        didDelete(this.name);
      }
    }

    const user = await User.new({ name: "John" });

    await user.delete();

    expect(didDelete).toHaveBeenCalledWith("John");
  })
})

describe("static delete", () => {
  it("will delete by id", async () => {
    class User extends connect() {
      name = str();
    }

    const { id } = await User.insert({ name: "John" });

    await expect(User.delete(id)).resolves.toBeUndefined();
    await expect(User.query()).resolves.toEqual([]);
  })

  it("will evict and destroy a loaded entity", async () => {
    for (const connection of [Memory.new(), Live.new()]) {
      class User extends Type {
        static connection = connection;
        name = str();
      }

      const user = await User.new({ name: "John" });
      const destroyed = vi.fn();

      user.set(null, destroyed);
      await User.delete(user.id);
      await settled();

      expect(destroyed).toHaveBeenCalledTimes(1);
      expect(User.loaded.has(user.id)).toBe(false);
      await expect(user.set({ name: "Bob" })).rejects.toThrow(`User ${user.id} was deleted.`);
    }
  })
})

describe("one method", () => {
  class User extends connect() {
    name = str();
  }

  const ready = (async () => {
    for (const name of ["Gabe", "Alice", "Bob"])
      await User.connection.insert(User.ref, { name });
  })();

  it("will get record by id", async () => {
    await ready;
    const user = await User.one({ id: 2 });

    expect(user.id).toBe(2);
  });

  it("will resolve the loaded entity", async () => {
    await ready;
    const user = await User.one({ name: "Alice" });

    expect(user).toBeInstanceOf(User);
    expect(User.get(2)).toBe(user);
    await expect(User.one({ id: 2 })).resolves.toBe(user);
  });

  it("will settle a loaded entity", async () => {
    await ready;
    const user = await User.get(1);

    await User.connection.update(User.ref, 1, { name: "Gabe2" });
    await expect(User.one({ id: 1 })).resolves.toBe(user);
    expect(user.name).toBe("Gabe2");

    await User.connection.update(User.ref, 1, { name: "Gabe" });
    await User.one({ id: 1 });
  });

  it("will throw for an id", async () => {
    await expect(User.one(2 as any)).rejects.toThrow("User.one() takes a filter - use get(id) for an id.");
    await expect(User.one([2] as any)).rejects.toThrow("User.one() takes a filter - use get(id) for an id.");
  });

  it("will get latest record", async () => {
    await ready;
    const user = await User.one();

    expect(user.id).toBe(3);
  });

  it("will get ascending result", async () => {
    await ready;
    const user = await User.one({ id: asc() });

    expect(user.id).toBe(1);
  });

  it("will both match and sort", async () => {
    await ready;
    const user = await User.one({
      id: [asc(), greaterThan(1)],
    });

    expect(user.id).toBe(2);
  });

  it("will search for match", async () => {
    await ready;
    const user = await User.one({ name: "Gabe" });

    expect(user.id).toBe(1);
  });

  it("will throw on no match", async () => {
    await ready;
    const query = User.one({ name: "Foo" });

    await expect(query).rejects.toThrow("No User found");
  });

  it("will return undefined if optional", async () => {
    await ready;
    const user = await User.one({ name: "Foo" }, false);

    expect(user).toBeUndefined();
  });
});

describe("query rows", () => {
  class User extends connect() {
    name = str();
  }

  const ready = (async () => {
    for (const name of ["Gabe", "Alice", "Bob"])
      await User.connection.insert(User.ref, { name });
  })();

  it("will find latest first by default", async () => {
    await ready;
    const users = await User.query();

    expect(users.map(x => x.name)).toEqual(["Bob", "Alice", "Gabe"]);
  })

  it("will resume after a row", async () => {
    await ready;
    const [first] = await User.query({ id: asc() }, 1);
    const users = await User.query({ id: asc() }, 1, first);

    expect(users.map(x => x.name)).toEqual(["Alice"]);
  })

  it("will match many values", async () => {
    await ready;
    const users = await User.query({ name: isIn(["Gabe", "Bob"]), id: asc() });

    expect(users.map(x => x.id)).toEqual([1, 3]);
  })

  it("will skip undefined conditions", async () => {
    await ready;
    const users = await User.query({ name: [undefined as any, equal(undefined)], id: desc() });

    expect(users).toHaveLength(3);
  })

  it("will default to equality", async () => {
    await ready;
    const users = await User.query({ name: new Where() as any });

    expect(users).toHaveLength(0);
  })

  it("will ignore unknown fields", async () => {
    await ready;
    const users = await User.query({ foo: "bar" } as any);

    expect(users).toHaveLength(3);
  })

  it("will accept constraints", async () => {
    await ready;
    const users = await User["fetch"]([["name", "=", "Alice"], ["foo", "=", 1]]);

    expect(users.map(x => x.id)).toEqual([2]);
  })

  it("will read through select alone", async () => {
    await ready;
    const connection = User.connection as { prepare?: unknown };

    connection.prepare = undefined;

    const users = await User.query({ name: "Bob" });

    delete connection.prepare;

    expect(users).toEqual([{ id: 3, name: "Bob" }]);
    expect(users[0]).not.toBeInstanceOf(User);
    expect(User.loaded.size).toBe(0);
  })
})

describe("recency", () => {
  it("will order by a created column without a filter", async () => {
    class Post extends connect() {
      id = key({ datatype: "uuid" });
      title = str();
      made = date.created();
    }

    for (const [title, at] of [["b", 2], ["c", 3], ["a", 1]] as const)
      await Post.connection.insert(Post.ref, { id: title, title, made: new Date(at) });

    expect((await Post.query()).map(x => x.title)).toEqual(["c", "b", "a"]);
    expect((await Post.load()).map(x => x.title)).toEqual(["c", "b", "a"]);
    expect((await Post.one()).title).toBe("c");
    expect((await Post.query({ made: asc() })).map(x => x.title)).toEqual(["a", "b", "c"]);
    expect((await Post.query({ title: isIn(["a", "b"]), made: desc() })).map(x => x.title)).toEqual(["b", "a"]);
  })

  it("will break created ties by id", async () => {
    class Post extends connect() {
      title = str();
      made = date.created();
    }

    class Tag extends connect() {
      id = key({ datatype: "text" });
      made = date.created();
    }

    for (const title of ["a", "b", "c", "d", "e"])
      await Post.connection.insert(Post.ref, { title, made: new Date(1) });

    for (const id of ["b", "c", "a"])
      await Tag.connection.insert(Tag.ref, { id, made: new Date(1) });

    const loaded = await Post.load();

    expect((await Post.query()).map(x => x.title)).toEqual(["e", "d", "c", "b", "a"]);
    expect((await Post.query(undefined, 2)).map(x => x.title)).toEqual(["e", "d"]);
    expect(loaded.map(x => x.title)).toEqual(["e", "d", "c", "b", "a"]);
    expect(await Post.one()).toBe(loaded[0]);
    expect((await Tag.query()).map(x => x.id)).toEqual(["c", "b", "a"]);
  })

  it("will treat a filter without conditions as none", async () => {
    class Post extends connect() {
      title = str();
    }

    class Tag extends connect() {
      id = key({ datatype: "text" });
    }

    for (const title of ["a", "b", "c"])
      await Post.insert({ title });

    await Tag.insert({ id: "a" });

    expect((await Post.query({})).map(x => x.title)).toEqual(["c", "b", "a"]);
    expect((await Post.one({})).title).toBe("c");
    expect((await Post.one({ title: undefined })).title).toBe("c");
    await expect(Tag.one({})).rejects.toThrow("Tag.one() needs a filter");
    await expect(Tag.one({ id: undefined })).rejects.toThrow("Tag.one() needs a filter");
  })

  it("will keep the default order under a filter", async () => {
    class Post extends connect() {
      title = str();
    }

    for (const title of ["a", "b", "c"])
      await Post.insert({ title });

    expect((await Post.query()).map(x => x.title)).toEqual(["c", "b", "a"]);
    expect((await Post.query({ title: isIn(["a", "c"]) })).map(x => x.title)).toEqual(["c", "a"]);
    expect((await Post.load({ title: isIn(["a", "c"]) })).map(x => x.title)).toEqual(["c", "a"]);
    expect((await Post.query({ title: [isIn(["a", "c"]), asc()] })).map(x => x.title)).toEqual(["a", "c"]);
  })

  it("will not order without a created column or incrementing id", async () => {
    class Tag extends connect() {
      id = key({ datatype: "text" });
    }

    for (const id of ["b", "c", "a"])
      await Tag.insert({ id });

    expect((await Tag.query()).map(x => x.id)).toEqual(["b", "c", "a"]);
    expect((await Tag.load()).map(x => x.id)).toEqual(["b", "c", "a"]);
    await expect(Tag.one()).rejects.toThrow("Tag.one() needs a filter - it has no created() column or incrementing id to order by.");
    await expect(Tag.one({ id: "c" })).resolves.toBe(Tag.get("c"));
  })

  it("will keep the marker through and()", async () => {
    const made = date.created.and(null);

    class Post extends connect() {
      id = key({ datatype: "text" });
      made = made();
    }

    await Post.insert({ id: "a", made: new Date(1) });
    await Post.insert({ id: "b", made: new Date(2) });

    expect((await Post.one()).id).toBe("b");
  })

  it("will throw for two created columns", () => {
    class Post extends connect() {
      made = date.created();
      also = date.created();
    }

    expect(() => Post.fields).toThrow("Post.made and Post.also are both created() - a class orders by one.");
  })
})

describe("query", () => {
  it("will order and match null on a required relation", async () => {
    class Author extends Type {
      name = str();
    }

    class Book extends Type {
      author = one(Author);
      title = str();
    }

    Memory.new({ Author, Book });

    const ann = await Author.insert({ name: "Ann" });
    const ben = await Author.insert({ name: "Ben" });

    await Book.insert({ author: ben.id, title: "b" });
    await Book.insert({ author: ann.id, title: "a" });

    await expect(Book.query({ author: asc() })).resolves.toMatchObject([{ title: "a" }, { title: "b" }]);
    await expect(Book.query({ author: notNull() })).resolves.toHaveLength(2);
  })

  class User extends connect() {
    static table = "user";
    name = str();
    age = num();
  }

  const ready = (async () => {
    for (const [name, age] of [["Gabe", 30], ["Alice", 25], ["Bob", 40]] as const)
      await User.insert({ name, age });
  })();

  it("will select entities", async () => {
    await ready;
    const query = User.query(() => {});
    const users = await query;

    expect<Query.Selects<Query.From<User>>>(query);
    expect(String(query)).toMatchInlineSnapshot(`
      "from user
      select user"
    `);
    expect(users.map(x => x.name)).toEqual(["Gabe", "Alice", "Bob"]);
    expect(users[0]).toEqual({ id: 1, name: "Gabe", age: 30 });
    expect(users[0]).not.toBeInstanceOf(User);
    expect(Object.isFrozen(users[0])).toBe(true);
    expect(User.loaded.size).toBe(0);
  })

  it("will filter entities", async () => {
    await ready;
    const query = User.query((user, where) => {
      where(user.age).over(28);
      where(user.name).asc();
    });

    expect(String(query)).toMatchInlineSnapshot(`
      "from user
      where user.age > 28
      order user.name asc
      select user"
    `);
    expect((await query).map(x => x.name)).toEqual(["Bob", "Gabe"]);
  })

  it("will select a projection", async () => {
    await ready;
    const query = User.query((user, where) => {
      where(user.age).under(30);
      return { name: user.name };
    });

    expect<Query.Selects<{ name: string }>>(query);
    await expect(query).resolves.toEqual([{ name: "Alice" }]);
  })

  it("will throw without prepare", async () => {
    const connection = Memory.new();

    Object.defineProperty(connection, "prepare", { value: undefined });

    class Other extends Type {
      static connection = connection;
      static table = "other";
    }

    await expect(Other.query(() => {})).rejects.toThrow("Query needs a connection with prepare() to run.");
  })
})

describe("batches", () => {
  class User extends connect() {
    name = str();
  }

  const ready = (async () => {
    for (const name of ["A", "B", "C", "D", "E"])
      await User.connection.insert(User.ref, { name });
  })();

  async function collect(batches: AsyncIterable<Type.Columns<User>[]>){
    const names: string[][] = [];

    for await (const batch of batches)
      names.push(batch.map(x => x.name));

    return names;
  }

  it("will await the first batch", async () => {
    await ready;

    expect((await User.query({ id: asc() }, 2)).map(x => x.name)).toEqual(["A", "B"]);
  })

  it("will iterate every batch", async () => {
    await ready;

    expect(await collect(User.query({ id: asc() }, 2))).toEqual([["A", "B"], ["C", "D"], ["E"]]);
    expect(await collect(User.query(undefined, 2))).toEqual([["E", "D"], ["C", "B"], ["A"]]);
  })

  it("will accept an optional limit", async () => {
    await ready;
    const read = (limit?: number) => User.query({ id: asc() }, limit);
    const rows: Type.Columns<User>[] = await read(2);

    expect(rows.map(x => x.name)).toEqual(["A", "B"]);
    expect((await read()).map(x => x.name)).toEqual(["A", "B", "C", "D", "E"]);
  })

  describe("lazy", () => {
    class User extends connect() {
      name = str();
      boss = str(optional);
    }

    class Admin extends User {
      static table = "user";
      static subset = { boss: "root" };
    }

    const ready = (async () => {
      for (const name of ["A", "B", "C"])
        await User.insert({ name });
    })();

    const names = (rows: { name: string }[]) => rows.map(x => x.name);

    function spy(){
      const select = vi.fn(User.connection.select.bind(User.connection));

      Object.defineProperty(User.connection, "select", { value: select, configurable: true });

      return select;
    }

    it("will not select until awaited", async () => {
      await ready;
      const select = spy();
      const users = User.query({ id: asc() }, 2);

      await Promise.resolve();
      expect(select).not.toHaveBeenCalled();

      expect(names(await users)).toEqual(["A", "B"]);
      expect(select).toHaveBeenCalledTimes(1);
    })

    it("will select again each time", async () => {
      await ready;
      const select = spy();
      const users = User.query({ id: asc() });

      expect(names(await users)).toEqual(["A", "B", "C"]);

      const { id } = await User.insert({ name: "D" });

      expect(names(await users)).toEqual(["A", "B", "C", "D"]);
      expect(await collect(users)).toEqual([["A", "B", "C", "D"]]);
      expect(select).toHaveBeenCalledTimes(3);

      await User.delete(id);
    })

    it("will read more after its latest batch", async () => {
      await ready;
      const select = spy();
      const users = User.query({ id: asc() }, 2);

      await users;
      await users;

      expect(names(await users.more())).toEqual(["C"]);
      expect(select).toHaveBeenCalledTimes(3);
    })

    it("will be a thenable Query", async () => {
      await ready;
      const users = User.query({ name: "A" });

      expectTypeOf(users).toEqualTypeOf<Type.Query<User, "name">>();
      expect(users).not.toBeInstanceOf(Promise);
      expect(users).toBeInstanceOf(Query);
      expect(Object.prototype.toString.call(users)).toBe("[object Query]");
      expect(names(await (async () => users)())).toEqual(["A"]);
      expect(names(await Promise.all([users]).then(([rows]) => rows))).toEqual(["A"]);
    })

    it("will outline the read", async () => {
      await ready;
      const [first] = await User.query({ id: asc() }, 1);

      expect(String(User.query())).toBe("from User\norder id desc");
      expect(String(User.query({ id: asc() }, 0))).toBe("from User\norder id asc\nlimit 0");
      expect(String(User.query({ id: asc() }, Infinity))).toBe("from User\norder id asc");
      expect(String(User.query({ name: "A", boss: isNull(), id: asc() }, 2))).toBe(
        'from User\nwhere name = "A"\nwhere boss IS NULL\norder id asc\nlimit 2'
      );
      expect(String(User.query({ name: isIn(["A", "B"]) }, 2, first))).toBe(
        'from User\nwhere name IN ["A","B"]\norder id desc\nlimit 2\nafter 1'
      );
      expect(String(Admin.query({ name: "A" }))).toBe('from Admin\nwhere name = "A"\nwhere boss = "root"\norder id desc');

      class Tag extends connect() {
        id = key({ datatype: "text" });
      }

      expect(String(Tag.query())).toBe("from Tag");

      const select = spy();

      expect(String(User.query({ id: asc() }, 2).more())).toBe("from User\norder id asc\nlimit 2");
      expect(select).not.toHaveBeenCalled();
    })

    it("will resume after a row without a limit", async () => {
      await ready;
      const [first] = await User.query({ id: asc() }, 1);

      expect(names(await User.query({ id: asc() }, undefined, first))).toEqual(["B", "C"]);
      expect(names(await User.query({ id: asc() }, Infinity, first))).toEqual(["B", "C"]);
    })
  })

  it("will iterate independently", async () => {
    await ready;
    const batches = User.query({ id: asc() }, 3);

    expect(await collect(batches)).toEqual([["A", "B", "C"], ["D", "E"]]);
    expect(await collect(batches)).toEqual([["A", "B", "C"], ["D", "E"]]);
  })

  it("will stop on an empty batch", async () => {
    await ready;

    expect(await collect(User.query({ id: asc() }, 5))).toEqual([["A", "B", "C", "D", "E"]]);
    expect(await collect(User.query({ name: "Z" }, 5))).toEqual([]);
  })

  it("will iterate one batch without a limit", async () => {
    await ready;

    expect(await collect(User.query({ id: asc() }))).toEqual([["A", "B", "C", "D", "E"]]);
    expect(await collect(User.query({ id: asc() }, Infinity))).toEqual([["A", "B", "C", "D", "E"]]);
  })

  it("will read nothing with a limit of zero", async () => {
    await ready;

    expect(await User.query({ id: asc() }, 0)).toEqual([]);
    expect(await collect(User.query({ id: asc() }, 0))).toEqual([]);
  })
})

describe("keyset", () => {
  const names = (rows: { name: string }[]) => rows.map(x => x.name);

  async function collect(batches: AsyncIterable<{ name: string }[]>){
    const all: string[][] = [];

    for await (const batch of batches)
      all.push(names(batch));

    return all;
  }

  it("will not shift when rows ahead are deleted", async () => {
    class User extends connect() {
      name = str();
    }

    for (const name of ["A", "B", "C", "D", "E"])
      await User.insert({ name });

    const seen: string[][] = [];

    for await (const batch of User.query({ id: asc() }, 2)) {
      seen.push(names(batch));

      if (seen.length == 1)
        await User.delete({ name: "A" });
    }

    expect(seen).toEqual([["A", "B"], ["C", "D"], ["E"]]);
  })

  it("will not repeat when rows ahead are inserted", async () => {
    class User extends connect() {
      name = str();
    }

    for (const name of ["A", "B", "C", "D", "E"])
      await User.insert({ name });

    const seen: string[][] = [];

    for await (const batch of User.query(undefined, 2)) {
      seen.push(names(batch));

      if (seen.length == 1)
        await User.insert({ name: "F" });
    }

    expect(seen).toEqual([["E", "D"], ["C", "B"], ["A"]]);
  })

  it("will continue through ties in a created order", async () => {
    class Post extends connect() {
      id = key({ datatype: "text" });
      name = str();
      made = date.created();
    }

    for (const [id, at] of [["a", 1], ["b", 2], ["c", 2], ["d", 2], ["e", 3]] as const)
      await Post.connection.insert(Post.ref, { id, name: id, made: new Date(at) });

    const { connection } = Post as { connection: { select: Function } };
    const select = vi.fn(connection.select.bind(connection));

    connection.select = select;

    expect(await collect(Post.query(undefined, 2))).toEqual([["e", "d"], ["c", "b"], ["a"]]);
    expect(await collect(Post.query({ made: asc() }, 2))).toEqual([["a", "b"], ["c", "d"], ["e"]]);
    expect(select).toHaveBeenCalledTimes(8);
  })

  it("will keep a subset", async () => {
    class Animal extends connect() {
      static table = "animal";
      name = str();
      kind = str();
    }

    class Cat extends Animal {
      static subset = { kind: "cat" };
    }

    for (const [name, kind] of [["A", "cat"], ["B", "dog"], ["C", "cat"], ["D", "cat"]])
      await Animal.insert({ name, kind });

    expect(await collect(Cat.query({ name: asc() }, 2))).toEqual([["A", "C"], ["D"]]);
  })

  it("will throw iterating past a row without an order value", async () => {
    class Task extends connect() {
      name = str();
      rank = num({ nullable: true });
    }

    for (const [name, rank] of [["A", null], ["B", null], ["C", 1], ["D", 2]] as const)
      await Task.insert({ name, rank });

    await expect(collect(Task.query({ rank: asc(), id: asc() }, 1))).rejects.toThrow(
      "Task.query() cannot resume after a row without rank, id."
    );
  })

  it("will throw iterating a composite key", async () => {
    const db = Memory.new();

    class Account extends Type {
      static connection = db;
      name = str();
    }

    class Pick extends Type {
      static connection = db;
      id = key(() => [this.account, this.kind]);
      account = one(Account);
      kind = str();
    }

    await Account.insert({ name: "x" });

    for (const kind of ["a", "b", "c"])
      await Pick.insert({ account: 1, kind });

    const kinds: string[][] = [];

    await expect((async () => {
      for await (const batch of Pick.query({ kind: asc() }, 2))
        kinds.push(batch.map(x => x.kind));
    })()).rejects.toThrow("Pick.query() cannot resume after a row without kind, id.");
  })

  describe("more", () => {
    class User extends connect() {
      name = str();
    }

    const ready = (async () => {
      for (const name of ["A", "B", "C", "D", "E"])
        await User.insert({ name });
    })();

    it("will read the next batch", async () => {
      await ready;
      const first = User.query({ id: asc() }, 2);
      const second = first.more();

      expect(names(await first)).toEqual(["A", "B"]);
      expect(names(await second)).toEqual(["C", "D"]);
      expect(names(await second.more())).toEqual(["E"]);
      expect(await second.more().more()).toEqual([]);
    })

    it("will iterate from the next batch", async () => {
      await ready;

      expect(await collect(User.query({ id: asc() }, 2).more())).toEqual([["C", "D"], ["E"]]);
    })

    it("will be empty after a short or unlimited batch", async () => {
      await ready;

      expect(await User.query({ id: asc() }, 5).more()).toEqual([]);
      expect(await User.query({ id: asc() }).more()).toEqual([]);
      expect(await User.query({ id: asc() }, Infinity).more()).toEqual([]);
      expect(await collect(User.query({ name: "Z" }, 2).more())).toEqual([]);
    })

    it("will reject with the batch before", async () => {
      class Broken extends connect() {
        name = str();
      }

      Object.defineProperty(Broken.connection, "select", { value: () => Promise.reject(new Error("down")) });

      const first = Broken.query(undefined, 2);

      await expect(first).rejects.toThrow("down");
      await expect(first.more()).rejects.toThrow("down");
    })
  })

  describe("resume", () => {
    class Post extends connect() {
      name = str();
      made = date.created();
      rank = num({ nullable: true });
    }

    const ready = (async () => {
      for (const [name, at] of [["A", 1], ["B", 2], ["C", 2], ["D", 3]] as const)
        await Post.connection.insert(Post.ref, { name, made: new Date(at), rank: name == "A" ? null : 1 });
    })();

    it("will resume after a row", async () => {
      await ready;
      const [, last] = await Post.query(undefined, 2);

      expect(names(await Post.query(undefined, 2, last))).toEqual(["B", "A"]);
      expect(await collect(Post.query(undefined, 1, last))).toEqual([["B"], ["A"]]);
    })

    it("will resume after a row through JSON", async () => {
      await ready;
      const [, last] = await Post.query(undefined, 2);
      const sent = JSON.parse(JSON.stringify(last));

      expect(names(await Post.query(undefined, 2, sent))).toEqual(["B", "A"]);
    })

    it("will read every row after a row without a limit", async () => {
      await ready;
      const [last] = await Post.query(undefined, 1);

      expect(names(await Post.query(undefined, undefined, last))).toEqual(["C", "B", "A"]);
    })

    it("will throw resuming after a row without an order value", async () => {
      await ready;
      const [row] = await Post.query({ name: "A" }, 1);

      await expect(Post.query({ rank: asc() }, 2, row)).rejects.toThrow("Post.query() cannot resume after a row without rank, id.");
    })
  })
})

describe("query value", () => {
  class Table extends connect() {}

  class Author extends Table {
    static table = "author";
    name = str();
  }

  class Post extends Table {
    static table = "post";
    author = one(Author);
    title = str();
    kind = str({ fallback: "note" });
    rank = num({ fallback: 0 });
  }

  const ready = (async () => {
    const ann = await Author.insert({ name: "Ann" });
    const bob = await Author.insert({ name: "Bob" });

    for (const [title, author, kind, rank] of [["A", ann, "note", 1], ["B", ann, "note", 2], ["C", ann, "essay", 3], ["D", bob, "note", 4]] as const)
      await Post.insert({ title, author: author.id, kind, rank });

    return { ann, bob };
  })();

  const titles = (rows: { title: string }[]) => rows.map(x => x.title);

  function spy(){
    const select = vi.fn(Table.connection.select.bind(Table.connection));

    Object.defineProperty(Table.connection, "select", { value: select, configurable: true });

    return select;
  }

  describe("query", () => {
    it("will narrow without selecting", async () => {
      const { ann } = await ready;
      const select = spy();
      const posts = Post.query({ author: ann.id, id: asc() });
      const notes = posts.query({ kind: "note" });

      expect(select).not.toHaveBeenCalled();
      expect(titles(await notes)).toEqual(["A", "B"]);
      expect(titles(await posts)).toEqual(["A", "B", "C"]);
      expect(titles(await notes.query({ rank: greaterThan(1) }))).toEqual(["B"]);
    })

    it("will keep its plain value over a new one", async () => {
      const { ann, bob } = await ready;
      const posts = Post.query({ author: ann.id, kind: equal("note"), id: asc() });

      expect(titles(await posts.query({ author: bob.id, kind: "essay" }))).toEqual(["A", "B"]);
    })

    it("will apply its other conditions beside a new one", async () => {
      await ready;
      const posts = Post.query({ rank: [greaterThan(1), asc()], title: undefined, kind: equal(undefined) });

      expect(titles(await posts.query({ rank: lessThan(4) }))).toEqual(["B", "C"]);
      expect(titles(await posts.query({ rank: [lessThan(4), notEqual(2)] }))).toEqual(["C"]);
      expect(titles(await posts.query({ title: "D", kind: "note" }))).toEqual(["D"]);
      expect(titles(await Post.query({ rank: isIn([1, 2, 3]) }).query({ rank: 2 }))).toEqual(["B"]);
    })

    it("will carry its limit and start", async () => {
      await ready;
      const [first] = await Post.query({ id: asc() }, 1);
      const posts = Post.query({ id: asc() }, 2, first);

      expect(titles(await posts.query())).toEqual(["B", "C"]);
      expect(titles(await posts.query({ kind: "note" }))).toEqual(["B", "D"]);
      expect(titles(await posts.query({}, 1))).toEqual(["B"]);
      expect(titles(await Post.query({ id: asc() }, 3))).toEqual(["A", "B", "C"]);
      expect(await collect(posts.query({}, undefined, (await posts)[1]))).toEqual([["D"]]);
    })

    async function collect(batches: AsyncIterable<{ title: string }[]>){
      const all: string[][] = [];

      for await (const batch of batches)
        all.push(titles(batch));

      return all;
    }

    it("will reject a property the class does not have", () => {
      // @ts-expect-error
      Post.query({ titel: "A" });
      // @ts-expect-error
      Post.query().query({ titel: "A" });
    })
  })

  describe("reads", () => {
    it("will list its entities", async () => {
      const { ann } = await ready;
      const select = spy();
      const posts = Post.query({ author: ann.id, id: asc() }, 2);
      const list = posts.where(true);

      expectTypeOf(list).toMatchTypeOf<Type.List<Post, "author">>();
      expect(select).not.toHaveBeenCalled();

      const loaded = await list;

      expect(titles(loaded)).toEqual(["A", "B"]);
      expect(loaded[0]).toBe(await Post.get(loaded[0].id));
      expect(titles(await posts.where({ kind: "essay" }))).toEqual(["C"]);
      expect(titles(await posts.where({ author: 0 }, 5))).toEqual(["A", "B", "C"]);
    })

    it("will not list without a filter, or resumed after a row", async () => {
      await ready;
      const [first] = await Post.query({ id: asc() }, 1);

      // @ts-expect-error
      expect(() => Post.query().where()).toThrow("Post.where() needs a filter - pass true for every row.");
      expect(() => Post.query({ id: asc() }, 2, first).where(true)).toThrow("Post.query() resumed after a row has no list - read its rows.");
    })

    it("will limit the class's load the same way", async () => {
      await ready;
      const select = spy();

      expect(await Post.load({ id: asc() }, 0)).toEqual([]);
      expect(select).not.toHaveBeenCalled();
      expect(titles(await Post.load({ id: asc() }, Infinity))).toEqual(["A", "B", "C", "D"]);
      expect(titles(await Post.load({ id: asc() }, Infinity, 2))).toEqual(["C", "D"]);
    })

    it("will find one entity", async () => {
      const { ann } = await ready;
      const posts = Post.query({ author: ann.id });

      expect((await posts.one()).title).toBe("C");
      expect((await posts.one({ kind: "note" })).title).toBe("B");
      expect(await posts.one({ title: "D" }, false)).toBeUndefined();
      await expect(posts.one({ title: "D" })).rejects.toThrow("No Post found");
    })

    it("will count its rows", async () => {
      const { ann } = await ready;
      const posts = Post.query({ author: ann.id, id: asc() }, 1);

      expect(await posts.count()).toBe(3);
      expect(await posts.count({ kind: "note" })).toBe(2);
    })
  })

  describe("insert", () => {
    it("will fill plain values", async () => {
      const { bob } = await ready;
      const essays = Post.query({ author: await Author.get(bob.id), kind: equal("essay") });
      const post = essays.insert({ title: "E" });

      expectTypeOf(essays).toEqualTypeOf<Type.Query<Post, "author">>();
      expect(post).toBeInstanceOf(Post);
      expect((await post).columns).toMatchObject({ title: "E", author: bob.id, kind: "essay", rank: 0 });

      await post.delete();
    })

    it("will fill through a narrower query", async () => {
      const { bob } = await ready;
      const ranked = Post.query({ author: bob.id }).query({ rank: 9 });
      const post = await ranked.insert({ title: "F" });

      expectTypeOf(ranked).toEqualTypeOf<Type.Query<Post, "author" | "rank">>();
      expect(post.columns).toMatchObject({ author: bob.id, rank: 9 });

      await post.delete();
    })

    it("will throw for a value its filter contradicts", async () => {
      const { ann, bob } = await ready;
      const posts = Post.query({ author: bob.id, kind: "note" });

      expect(() => posts.insert({ title: "G", author: ann.id })).toThrow("Post.insert() was given author, which its filter sets to another value.");
      expect(() => posts.insert({ title: "G", kind: "essay" })).toThrow("Post.insert() was given kind");
      await expect((await posts.where(true)).insert({ title: "G", kind: "essay" })).rejects.toThrow("Post.insert() was given kind");
      expect(await Post.count({ title: "G" })).toBe(0);
    })

    it("will accept a value its filter already sets", async () => {
      const { bob } = await ready;
      const entity = await Author.get(bob.id);
      const byId = await Post.query({ author: bob.id, kind: "note" }).insert({ title: "G", author: entity, kind: "note" });
      const byEntity = await Post.query({ author: entity }).insert({ title: "G", author: bob });

      expect(byId.columns.author).toBe(bob.id);
      expect(byEntity.columns.author).toBe(bob.id);

      await byId.delete();
      await byEntity.delete();
    })

    it("will compare a date by its time", async () => {
      class Visit extends connect() {
        at = date();
      }

      const at = new Date("2026-01-02T03:04:05Z");
      const visit = await Visit.query({ at }).insert({ at: new Date(at.getTime()) });

      expect(visit.at.getTime()).toBe(at.getTime());
      expect(() => Visit.query({ at }).insert({ at: new Date(0) })).toThrow("Visit.insert() was given at");
    })

    it("will fill a relation from a row", async () => {
      const { bob } = await ready;
      const post = await Post.query({ author: bob }).insert({ title: "H" });

      expect(post.columns.author).toBe(bob.id);

      await post.delete();
    })

    it("will not fill from other conditions", async () => {
      const { ann } = await ready;
      const posts = Post.query({
        author: { name: "Ann" },
        title: isLike("%"),
        kind: ["note", notNull()],
        rank: [greaterThan(0), desc()]
      });

      await expect(posts.insert({ title: "I" })).rejects.toThrow("Missing required relation: Author");

      const post = await posts.insert({ title: "I", author: ann.id });

      expect(post.columns).toMatchObject({ title: "I", author: ann.id, kind: "note", rank: 0 });
      expect(await Author.count()).toBe(2);

      await post.delete();
    })

    it("will insert as the class without a filter", async () => {
      const { bob } = await ready;
      const post = await Post.query().insert({ title: "K", author: bob.id });

      expect(post.columns).toMatchObject({ title: "K", kind: "note" });

      await post.delete();
    })

    it("will not fill from a wide filter", async () => {
      const { bob } = await ready;
      const filter: Type.Filter<Post> = { author: bob.id };
      const posts = Post.query(filter);

      expectTypeOf(posts).toEqualTypeOf<Type.Query<Post, never>>();

      const post = await posts.insert({ title: "J", author: bob.id });

      await post.delete();
    })
  })
})

describe("limited order", () => {
  it("will order a limited filter by recency, then id", async () => {
    class Post extends connect() {
      id = key({ datatype: "text" });
      tag = str();
      made = date.created();
    }

    for (const [id, at] of [["b", 1], ["a", 2], ["d", 2], ["c", 3]] as const)
      await Post.connection.insert(Post.ref, { id, tag: "x", made: new Date(at) });

    expect((await Post.query({ tag: "x" })).map(x => x.id)).toEqual(["c", "d", "a", "b"]);
    expect((await Post.query({ tag: "x" }, 10)).map(x => x.id)).toEqual(["c", "d", "a", "b"]);
    expect((await Post.query({ made: asc() }, 10)).map(x => x.id)).toEqual(["b", "a", "d", "c"]);
    expect((await Post.query(undefined, 10)).map(x => x.id)).toEqual(["c", "d", "a", "b"]);
    expect((await Post.one({ tag: "x" })).id).toBe("c");
  })

  it("will order a limited filter by id without recency", async () => {
    class Tag extends connect() {
      id = key({ datatype: "text" });
      group = num();
    }

    for (const [id, group] of [["b", 1], ["c", 2], ["a", 1]] as const)
      await Tag.insert({ id, group });

    expect((await Tag.query({ group: 1 })).map(x => x.id)).toEqual(["b", "a"]);
    expect((await Tag.query({ group: 1 }, 10)).map(x => x.id)).toEqual(["b", "a"]);
    expect((await Tag.query({ group: desc() }, 10)).map(x => x.id)).toEqual(["c", "b", "a"]);
    expect((await Tag.query({ group: asc(), id: asc() }, 10)).map(x => x.id)).toEqual(["a", "b", "c"]);
    expect((await Tag.query(undefined, 10)).map(x => x.id)).toEqual(["c", "b", "a"]);
  })

  it("will break ties in the direction of the first order", async () => {
    class Tag extends connect() {
      id = key({ datatype: "text" });
      group = num();
    }

    for (const [id, group] of [["b", 1], ["c", 2], ["a", 1]] as const)
      await Tag.insert({ id, group });

    expect((await Tag.query({ group: asc() }, 10)).map(x => x.id)).toEqual(["a", "b", "c"]);
    expect((await Tag.query({ group: desc() }, 10)).map(x => x.id)).toEqual(["c", "b", "a"]);
  })

  it("will order a composite key", async () => {
    const db = Memory.new();

    class Account extends Type {
      static connection = db;
      name = str();
    }

    class Pick extends Type {
      static connection = db;
      id = key(() => [this.account, this.kind]);
      account = one(Account);
      kind = str();
    }

    await Account.insert({ name: "x" });
    await Account.insert({ name: "y" });

    for (const [account, kind] of [[1, "b"], [2, "a"], [1, "a"]] as const)
      await Pick.insert({ account, kind });

    const ids = (rows: Type.Columns<Pick>[]) => rows.map(x => [x.account, x.kind]);

    expect(ids(await Pick.query(undefined, 10))).toEqual([[2, "a"], [1, "b"], [1, "a"]]);
    expect(ids(await Pick.query({ kind: "a" }, 10))).toEqual([[2, "a"], [1, "a"]]);
    expect(ids(await Pick.query({ kind: asc() }, 10))).toEqual([[1, "a"], [2, "a"], [1, "b"]]);
  })
})

describe("extended types", () => {
  class User extends connect() {
    static table = "users";

    name = str();
  }

  class UserExt extends User {
    static from(name: string) {
      return this.new({ name });
    }

    displayName() {
      return `User: ${this.name}`;
    }
  }

  it("will create extended type", async () => {
    const user = await UserExt.from("Charlie");

    expect(user).toBeInstanceOf(UserExt);
    expect(user.displayName()).toBe("User: Charlie");
  });

  it("will update using extended type", async () => {
    await User.insert({ name: "Alice" });

    const user = await UserExt.get(2);

    expect(user).toBeInstanceOf(UserExt);
    expect(user.displayName()).toBe("User: Alice");

    await user.set({ name: "Alice Doe" });

    expect(user.displayName()).toBe("User: Alice Doe");
    await expect(UserExt.one({ id: 2 })).resolves.toEqual({ id: 2, name: "Alice Doe" });
  });
})

describe("views", () => {
  function quiet(){
    const db = Memory.new();
    Object.defineProperty(db, "subscribe", { value: undefined });
    return db;
  }

  it("will read and write the parent's table", async () => {
    class User extends Type {
      static connection = quiet();
      name = str();
    }

    class EditUser extends User {
      draft = def(() => ({ value: {} }));

      greet() {
        return `Hi ${this.name}`;
      }
    }

    expect(EditUser.table).toBe("user");

    await User.insert({ name: "Ann" });

    const edit = await EditUser.get(1);

    expect(edit).toBeInstanceOf(EditUser);
    expect(edit.greet()).toBe("Hi Ann");

    await edit.set({ name: "Bob" });

    await expect(User.one({ id: 1 })).resolves.toEqual({ id: 1, name: "Bob" });
  })

  it("will take the parent's bound key", async () => {
    class User extends Type {
      name = str();
    }

    class EditUser extends User {}

    await Memory.new({ Person: User });

    expect(EditUser.table).toBe("person");
  })

  it("will chain views", () => {
    class User extends connect() {
      name = str();
    }

    class EditUser extends User {}
    class AdminEditUser extends EditUser {}

    expect(AdminEditUser.table).toBe("user");
  })

  it("will not be a view when adding a field", () => {
    class User extends connect() {
      name = str();
    }

    class Author extends User {
      bio = str();
    }

    class Writer extends Author {}

    expect(Author.table).toBe("author");
    expect(Writer.table).toBe("author");
  })

  it("will not be a view when given a table", () => {
    class User extends connect() {
      name = str();
    }

    class Archive extends User {
      static table = "archive";
    }

    expect(Archive.table).toBe("archive");
  })

  it("will throw if listed with its parent", () => {
    class User extends Type {
      name = str();
    }

    class EditUser extends User {}
    class AdminEditUser extends EditUser {}

    class Archive extends User {
      static table = "archive";
    }

    expect(() => Memory.new({ User, EditUser })).toThrow("EditUser is a view of User - leave it out of the connection, or give it a static table.");
    expect(() => Memory.new([User, AdminEditUser])).toThrow("AdminEditUser is a view of User");
    expect(() => Memory.new([User, Archive])).not.toThrow();
  })

  it("will read its own table while collecting fields", () => {
    class User extends connect() {
      name = str();
    }

    class Author extends User {
      bio = str();
      from = def(() => ({ value: (Author as typeof Type).table }));
    }

    expect(Author.table).toBe("author");
  })

  it("will throw if fields fail to collect", () => {
    class User extends connect() {
      name = str();
    }

    class Broken extends User {
      other = str({ column: "name" });
    }

    expect(() => Broken.table).toThrow("both use column name");
  })

  it("will wait for a parent still loading", async () => {
    class User extends connect() {
      name = str();
    }

    class EditUser extends User {}

    await User.insert({ name: "Ann" });

    const select = spy(User.connection, "select");
    const user = User.get(1);
    const edit = EditUser.get(1);

    await expect(edit).resolves.toMatchObject({ name: "Ann" });
    await user;
    expect(select).toHaveBeenCalledTimes(1);
  })

  it("will select if a loading parent fails", async () => {
    class User extends connect() {
      name = str();
    }

    class EditUser extends User {}

    const user = User.get(1);
    const edit = EditUser.get(1);

    await expect(user).rejects.toThrow("No User found with id 1");
    await expect(edit).rejects.toThrow("No EditUser found with id 1");
  })

  it("will query inherited rows", async () => {
    class Post extends connect() {
      title = str();
      author = one(User);
    }

    class User extends connect() {
      name = str();
      posts = many(Post);
    }

    class EditUser extends User {}

    await User.insert({ name: "Ann" });
    await Post.insert({ title: "Hi", author: 1 });

    const edit = await EditUser.get(1);

    await expect(edit.posts.query()).resolves.toMatchObject([{ title: "Hi" }]);
  })

  it("will not be a view when listed", async () => {
    class Base extends Type {
      created = date();
    }

    class Log extends Base {}
    class Event extends Base {}

    const db = Memory.new([Log]);

    expect(Log.table).toBe("log");

    await Memory.new({ Event });

    expect(Event.table).toBe("event");

    await db.close();

    expect(Log.table).toBe("base");
  })

  it("will not be a view of a base without fields", () => {
    class Base extends connect() {}
    class User extends Base {}

    expect(User.table).toBe("user");
  })

  it("will reuse a loaded row of the parent", async () => {
    class User extends connect() {
      name = str();
    }

    class EditUser extends User {}

    await User.insert({ name: "Ann" });

    const user = await User.get(1);
    const select = spy(User.connection, "select");
    const edit = EditUser.get(1);

    expect(select).not.toHaveBeenCalled();
    expect(edit).not.toBe(user);
    expect(edit.name).toBe("Ann");
    expect(EditUser.get(1)).toBe(edit);
  })

  it("will not reuse a parent still loading", async () => {
    class User extends connect() {
      name = str();
    }

    class EditUser extends User {}

    await User.insert({ name: "Ann" });

    const user = User.get(1);
    const edit = EditUser.get(1);

    await expect(edit).resolves.toBeInstanceOf(EditUser);
    await user;
  })

  it("will not reuse a deleted parent", async () => {
    class User extends connect() {
      name = str();
    }

    class EditUser extends User {}

    await User.insert({ name: "Ann" });

    const user = await User.get(1);

    user.set(null);

    await expect(EditUser.get(1)).resolves.toMatchObject({ name: "Ann" });
  })

  it("will not reuse a row outside its subset", async () => {
    class User extends connect() {
      name = str();
      role = str();
    }

    class Admin extends User {
      static subset = { role: "admin" };
    }

    await User.insert({ name: "Ann", role: "user" });
    await User.get(1);

    await expect(Admin.get(1)).rejects.toThrow("No Admin found with id 1");
  })

  it("will not reuse a row of a class with other fields", async () => {
    class User extends connect() {
      static table = "user";
      name = str();
    }

    class Admin extends User {
      level = num();
    }

    await Admin.insert({ name: "Ann", level: 5 });
    await User.get(1);

    await expect(Admin.get(1)).resolves.toMatchObject({ name: "Ann", level: 5 });
  })

  it("will destroy every loaded instance on delete", async () => {
    class User extends Type {
      static connection = quiet();
      name = str();
    }

    class EditUser extends User {}

    await User.insert({ name: "Ann" });
    await User.insert({ name: "Bob" });
    await User.insert({ name: "Cy" });

    const users = await User.load();
    const [ann, bob, cy] = [1, 2, 3].map(id => EditUser.get(id));

    await ann.delete();
    await User.delete(2);
    await EditUser.delete({ name: "Cy" });

    for (const entity of [...users, ann, bob, cy])
      expect(entity.get(null)).toBe(true);

    await expect(EditUser.get(1)).rejects.toThrow("No EditUser found with id 1");
  })

  it("will settle every loaded instance on other writes", async () => {
    class User extends Type {
      static connection = quiet();
      name = str();
    }

    class EditUser extends User {}

    await User.insert({ name: "Ann" });

    const edit = await EditUser.get(1);

    await User.insert({ id: 1, name: "Bob" }, { conflict: "update" });
    expect(edit.name).toBe("Bob");

    await User.update({ name: "Bob" }, { name: "Cy" });
    expect(edit.name).toBe("Cy");

    await User.connection.update("user", 1, { name: "Dee" });
    await User.load();
    expect(edit.name).toBe("Dee");
  })

  it("will settle every loaded instance of the row", async () => {
    class User extends Type {
      static connection = quiet();
      name = str();
    }

    class EditUser extends User {}

    await User.insert({ name: "Ann" });

    const user = await User.get(1);
    const edit = EditUser.get(1);

    await edit.set({ name: "Bob" });

    expect(user.name).toBe("Bob");

    await User.update(1, { name: "Cy" });

    expect(edit.name).toBe("Cy");
  })

  it("will settle after the write and reject on failure", async () => {
    class User extends Type {
      static connection = quiet();
      name = str();
    }

    class EditUser extends User {}

    await User.insert({ name: "Ann" });

    const edit = await EditUser.get(1);
    const update = spy(User.connection, "update");
    let release!: () => void;

    update.mockImplementationOnce(() => new Promise<void>(resolve => release = resolve));

    const pending = edit.set({ name: "Bob" });
    const settled = vi.fn();

    Promise.resolve(pending).then(settled);
    await new Promise(resolve => setTimeout(resolve));

    expect(settled).not.toHaveBeenCalled();
    expect(edit.name).toBe("Ann");

    release();

    await expect(pending).resolves.toEqual(["name"]);
    expect(edit.name).toBe("Bob");

    update.mockRejectedValueOnce(new Error("offline"));

    await expect(edit.set({ name: "Cy" })).rejects.toThrow("offline");
    expect(edit.name).toBe("Bob");
  })
})

describe("types", () => {
  it("will type references and new as awaitable entities", () => {
    class User extends Type {
      name = str();
      age = num(orNull);
    }

    const check = async () => {
      const ref = User.get(1);
      const created = User.new({ name: "A" });

      expectTypeOf(ref).toEqualTypeOf<Type.Async<User>>();
      expectTypeOf(created).toEqualTypeOf<Type.Async<User>>();
      expectTypeOf(await User.get(1)).toEqualTypeOf<User>();
      expectTypeOf(await User.new({ name: "A" })).toEqualTypeOf<User>();
      expectTypeOf(ref).toExtend<User>();
      expectTypeOf(await Promise.all([ref, created])).toEqualTypeOf<[User, User]>();

      ref.get(({ name }) => void name);
      created.get(({ name }) => void name);
      ref.set(key => void key);
      created.set(key => void key);
      ref.set({ name: "B" });
      created.set({ age: null });

      // @ts-expect-error
      ref.set({ name: null });
    };

    expect(check).toBeTypeOf("function");
  })

  it("will type only stored members as columns", () => {
    class Draft extends Model {
      value = "";
    }

    class User extends Type {
      name = str();
      prefs = json<{ theme: string }>();
      tags = json<string[]>(null);
      meta = json<any>();
      data = json();
      prefer = json<{ theme: string } | null>();
      draft = new Draft();
      input = { name: { value: "" } } as { readonly name: { value: string } };
      label() {
        return this.name;
      }
    }

    const check = async () => {
      User.new({ name: "A", prefs: { theme: "dark" }, meta: 1, data: "x", prefer: null });
      User.insert({ name: "A", prefs: { theme: "dark" }, meta: 1, data: { a: 1 }, prefer: { theme: "dark" } });
      Query(where => where(User, { name: "A", prefs: { theme: "dark" }, meta: 1, data: [1], prefer: null }));

      // @ts-expect-error
      Query(where => where(User).draft);

      const [row] = await User.query();
      const user = await User.get(1);

      expectTypeOf(row).toEqualTypeOf<Type.Columns<User>>();
      expectTypeOf<keyof Type.Columns<User>>().toEqualTypeOf<"id" | "name" | "prefs" | "tags" | "meta" | "data" | "prefer">();
      expectTypeOf<keyof Type.Compat<User>>().toEqualTypeOf<"name" | "prefs" | "tags" | "meta" | "data" | "prefer">();
      expectTypeOf(user.data).toEqualTypeOf<unknown>();
      expectTypeOf(user.prefer).toExtend<{ theme: string } | null>();
      expectTypeOf(user.prefs.theme).toEqualTypeOf<string>();
      expectTypeOf(user.tags).toExtend<string[] | undefined>();

      user.set({ prefs: { theme: "light" }, tags: null, data: 1, prefer: null });
    };

    expect(check).toBeTypeOf("function");
  })

  class Bar extends Type {}
  class FooBar extends Type {
    a = str();
    b = str(null);
    c = str({ nullable: true });
    d = str({ column: "foobar", nullable: true });

    e = one(Bar);
    f = one(Bar, null);
    g = one(Bar, { nullable: true });
    h = one(Bar, { column: "bar_id", nullable: true });
  }

  it("will be assignable to Type", () => {
    class User extends Type {
      name = str();

      greet(){}
    }

    const create = () => User.new({ name: "A" });
    const user: Type = {} as Awaited<ReturnType<typeof create>>;

    expectTypeOf(create).returns.toMatchTypeOf<Type>();
    expect(user).toEqual({});
  })

  it("will properly apply nullable", () => {
    const foobar = {} as FooBar;

    foobar.b = undefined;
    foobar.c = undefined;
    foobar.d = undefined;
    foobar.f = undefined;
    foobar.g = undefined;
    foobar.h = undefined;

    // @ts-expect-error
    foobar.a = undefined;
    // @ts-expect-error
    foobar.e = undefined;
  })
})

describe("primary key", () => {
  it("will mark id primary and increment", () => {
    class User extends connect() {
      name = str();
    }

    const { primary, increment, column } = User.fields.get("id")!;

    expect({ primary, increment, column }).toEqual({ primary: true, increment: true, column: "id" });
  })

  it("will redeclare id with a column", async () => {
    class User extends connect() {
      id = num({ column: "user_id", primary: true });
      name = str();
    }

    class Post extends connect() {
      static connection = User.connection;
      user = one(User);
    }

    const query = Query(where => where(Post).user.id);

    expectTypeOf<User["id"]>().toMatchTypeOf<number>();
    expect(User.fields.get("id")!.column).toBe("user_id");
    expect(String(query)).toMatchInlineSnapshot(`
      "from post
      join user on user.user_id = post.user_id
      select user.user_id"
    `);
  })

  it("will redeclare id as a string", async () => {
    class Doc extends Type {
      static connection = Memory.new();
      id = uuid({ primary: true });
      title = str();
    }

    const row = await Doc.insert({ id: "x1", title: "Hello" });
    const id: string = row.id;
    const doc = await Doc.get(id);

    expect(id).toBe("x1");
    expect(Doc.fields.get("id")!.kind).toBe(String);
    expect(Doc.loaded.get("x1")).toBe(doc);
    await expect(Doc.one({ id: "x1" })).resolves.toEqual(row);

    await Doc.update("x1", { title: "Bye" });
    expect(doc.title).toBe("Bye");

    await doc.delete();
    await expect(Doc.one({ id: "x1" }, false)).resolves.toBeUndefined();
  })

  it("will type id by declaration", () => {
    class Doc extends Type {
      id = uuid({ primary: true });
    }

    class User extends Type {}

    const doc = {} as Doc;
    const user = {} as User;
    const key: string | number = user.id;
    const narrow: Doc["id"] = "x1";
    const read: string = narrow;

    // @ts-expect-error
    const a: number = doc.id;
    // @ts-expect-error
    const b: string = user.id;
    // @ts-expect-error
    const c: number = user.id;

    expect([key, read, a, b, c]).toEqual([undefined, "x1", undefined, undefined, undefined]);

    const lookups = [
      // @ts-expect-error
      () => Doc.one({ id: 1 }),
      () => User.one({ id: "a1" }, false)
    ];

    expect(lookups).toHaveLength(2);
  })

  it("will relate to a string id", async () => {
    class Doc extends Type {
      static connection = Memory.new();
      id = uuid({ primary: true });
    }

    class Note extends Type {
      static connection = Doc.connection;
      doc = one(Doc);
    }

    await Doc.insert({ id: "a1" });

    const { id } = await Note.insert({ doc: "a1" });
    const note = await Note.get(id);
    const query = Query(where => void where(Note, { doc: "a1" }));

    expect(note.doc).toBe(Doc.get("a1"));
    expect(String(query)).toMatchInlineSnapshot(`
      "insert note
        doc: "a1""
    `);
  })
})

describe("identity map", () => {
  it("will not populate from static reads", async () => {
    class User extends connect() {
      name = str();
    }

    const row = await User.insert({ name: "A" });

    await User.query({ id: row.id });
    await User.query();

    for await (const _ of User.query(undefined, 1));

    expect(User.loaded.size).toBe(0);
  });

  it("will return a fresh row for each read", async () => {
    class User extends connect() {
      name = str();
    }

    const user = await User.new({ name: "C" });
    const [first] = await User.query({ id: user.id });

    await User.connection.update(User.ref, user.id, { name: "C2" });

    const [second] = await User.query({ id: user.id });

    expect(first).toEqual({ id: user.id, name: "C" });
    expect(second).toEqual({ id: user.id, name: "C2" });
    expect(second).not.toBe(user);
  });

  it("will keep entities per connection", async () => {
    class User extends connect() {
      name = str();
    }

    const user = await User.new({ name: "D" });

    User.connection = Memory.new();

    expect(User.loaded.get(user.id)).toBeUndefined();
  });
});

describe("references", () => {
  function setup(){
    class User extends connect() {
      name = str();
    }

    const { connection, ref } = User;

    return {
      User,
      row: (name: string) => connection.insert(ref, { name }, true)
    };
  }

  function suspends(read: () => unknown){
    try {
      read();
    }
    catch (thrown) {
      expect(thrown).toBeInstanceOf(Promise);
      return thrown as Promise<unknown>;
    }

    throw new Error("Expected read to suspend.");
  }

  it("will share a placeholder between gets", async () => {
    const { User, row } = setup();

    await row("A");

    const user = User.get(1);

    expect(User.get(1)).toBe(user);
    expect(User.loaded.get(1)).toBe(user);
    expect(user.id).toBe(1);
  });

  it("will resolve await to the entity", async () => {
    const { User, row } = setup();

    await row("A");

    const reference = User.get(1);
    const user = await reference;

    expectTypeOf(user).toEqualTypeOf<InstanceType<typeof User>>();

    expect(user).toBe(reference);
    expect(user.name).toBe("A");
    expect("then" in user).toBe(false);
  });

  it("will suspend columns until loaded", async () => {
    const { User, row } = setup();

    await row("A");

    const user = User.get(1);
    const pending = suspends(() => user.name);

    await expect(pending).resolves.toBe("A");
    expect(user.name).toBe("A");
  });

  it("will return a loaded entity without then", async () => {
    const { User } = setup();
    const user = await User.new({ name: "A" });

    expect(User.get(user.id)).toBe(user);
    expect("then" in user).toBe(false);
  });

  it("will reject if row is missing", async () => {
    const { User } = setup();
    const user = User.get(3);
    const pending = suspends(() => user.name);

    await expect(user).rejects.toThrow("No User found with id 3");
    await expect(pending).rejects.toThrow("No User found with id 3");
    expect(User.loaded.has(3)).toBe(false);
  });

  it("will report a missing row to catch", async () => {
    const { User } = setup();
    const didCatch = vi.fn((error: unknown) => error);

    User.on({ catch: didCatch });

    await expect(User.get(3)).rejects.toThrow();

    expect(didCatch).toHaveBeenCalledWith(expect.any(Error), "setup", undefined);
  });

  it("will reject and report a failed load", async () => {
    const { User } = setup();
    const failure = new Error("Connection lost");
    const didCatch = vi.fn();
    const release = Model.on({ catch: didCatch });

    spy(User.connection, "select").mockRejectedValueOnce(failure);

    try {
      await expect(User.get(1)).rejects.toBe(failure);
    }
    finally {
      release();
    }

    expect(didCatch).toHaveBeenCalledWith(failure, "setup", undefined);
    expect(User.loaded.has(1)).toBe(false);
  });

  it("will not evict a replacement", async () => {
    const { User } = setup();
    const select = spy(User.connection, "select");
    let respond!: (rows: any[]) => void;

    select.mockImplementationOnce(() => new Promise(resolve => respond = resolve));

    const reference = User.get(1);
    const user = await User.new({ name: "C" });

    respond([]);

    await expect(reference).rejects.toThrow("No User found with id 1");
    expect(User.loaded.get(1)).toBe(user);
  });

  it("will suspend relations until loaded", async () => {
    const { User, row } = setup();

    class Post extends Type {
      static connection = User.connection;

      user = one(User);
    }

    await row("A");
    await Post.connection.insert(Post.ref, { user_id: 1 }, true);

    const post = Post.get(1);
    const pending = suspends(() => post.user);

    await expect(pending).resolves.toBe(User.get(1));
    expect(post.user.name).toBe("A");
  });

  it("will keep context lookup", () => {
    const { User } = setup();

    expect(() => User.get()).toThrow("Could not find User in context.");
    expect(User.get(false)).toBeUndefined();
  });

  it("will resolve through a caller", async () => {
    const { User, row } = setup();
    const names: string[] = [];

    class Page extends Model {
      user = get(User, 1);
    }

    await row("A");

    const page = Page.new();

    page.get(({ user }) => {
      names.push(user.name);
    });

    const user = page.get(User, 1);

    expectTypeOf(user).toEqualTypeOf<InstanceType<typeof User>>();

    expect(user).toBe(User.loaded.get(1));
    expect(page.user).toBe(user);

    await user;

    expect(names).toEqual(["A"]);
  });
});

describe("live rows", () => {

  it("will update a loaded entity", async () => {
    class User extends connect() {
      name = str();
    }

    const user = await User.new({ name: "Gabe" });
    const didUpdate = vi.fn();

    user.get(current => {
      didUpdate(current.name);
    });

    await User.connection.update(User.ref, user.id, { name: "Bob" });
    await settled();

    expect(user.name).toBe("Bob");
    expect(didUpdate).toHaveBeenLastCalledWith("Bob");
  })

  it("will settle every changed field", async () => {
    class User extends connect() {
      name = str();
      age = num(orNull);
    }

    const user = await User.new({ name: "Gabe" });

    await User.connection.update(User.ref, user.id, { name: "Remote", age: 30 });
    await settled();

    expect(user.name).toBe("Remote");
    expect(user.age).toBe(30);
  })

  it("will not refresh an unchanged date", async () => {
    class Event extends connect() {
      at = date();
    }

    const event = await Event.new({ at: new Date(1000) });
    const { at } = event;

    await Event.connection.update(Event.ref, event.id, { at: new Date(1000).toISOString() });
    await settled();

    expect(event.at).toBe(at);

    await Event.connection.update(Event.ref, event.id, { at: new Date(2000).toISOString() });
    await settled();

    expect(event.at).toEqual(new Date(2000));
  })

  it("will destroy a deleted entity", async () => {
    class User extends connect() {
      name = str();
    }

    const user = await User.new({ name: "Gabe" });

    await User.connection.remove(User.ref, user.id);
    await settled();

    expect(user.get(null)).toBe(true);
    expect(User.loaded.has(user.id)).toBe(false);
    await expect(user.set({ name: "Bob" })).rejects.toThrow(`User ${user.id} was deleted.`);
  })

  it("will not touch entities on insert", async () => {
    class User extends connect() {
      name = str();
    }

    const user = await User.new({ name: "Gabe" });

    await User.connection.insert(User.ref, { id: user.id, name: "Copy" });
    await settled();

    expect(user.name).toBe("Gabe");
  })

  it("will ignore rows not loaded", async () => {
    class User extends connect() {
      name = str();
    }

    class Post extends Type {
      static connection = User.connection;
      title = str();
    }

    const user = await User.new({ name: "Gabe" });

    await Post.new({ title: "Hello" });
    await User.connection.update(User.ref, 9, { name: "Nobody" });
    await User.connection.update(Post.ref, user.id, { title: "Bye" });
    await settled();

    expect(user.name).toBe("Gabe");
  })

  it("will reload a change without a row", async () => {
    class User extends Type {
      static connection = Live.new();
      name = str();
    }

    const db = User.connection as Live;
    const user = await User.new({ name: "Gabe" });

    await db._db.update(User.ref, user.id, { name: "Bob" });
    db._emit!({ table: User.ref, op: "update", id: user.id });
    await settled();

    expect(user.name).toBe("Bob");

    await db._db.remove(User.ref, user.id);
    db._emit!({ table: User.ref, op: "update", id: user.id });
    await settled();

    expect(user.name).toBe("Bob");
  })

  it("will subscribe once until destroyed", async () => {
    class User extends Type {
      static connection = Live.new();
      name = str();
    }

    class Post extends Type {
      static connection = User.connection;
      title = str();
    }

    const db = User.connection as Live;

    await User.new({ name: "Gabe" });
    await Post.new({ title: "Hello" });

    expect(db._subscribed).toBe(1);
    expect(db._emit).toBeDefined();

    db.set(null);

    expect(db._emit).toBeUndefined();
    await User.new({ name: "Bob" });
    expect(db._subscribed).toBe(1);
  })

  it("will not subscribe inside a session", async () => {
    class User extends Type {
      static connection = Live.new();
      name = str();
    }

    const db = User.connection as Live;

    await db.session(() => User.new({ name: "Gabe" }));
    expect(db._subscribed).toBe(0);

    await User.new({ name: "Bob" });
    expect(db._subscribed).toBe(1);
  })

  it("will settle a loaded entity on static update", async () => {
    class User extends Type {
      static connection = Live.new();
      name = str();
    }

    const user = await User.new({ name: "Gabe" });

    await User.update(user.id, { name: "Bob" });
    await User.update(9, { name: "Nobody" });

    expect(user.name).toBe("Bob");
  })
})

describe("renamed key column", () => {
  it("will round trip a numeric key", async () => {
    class User extends connect() {
      id = num({ column: "user_id", primary: true });
      name = str();
    }

    const user = await User.new({ name: "Gabe" });
    const [row] = await User.connection.select(User.ref, []);

    expect(user.id).toBe(1);
    expect(row).toEqual({ user_id: 1, name: "Gabe" });
    await expect(User.one({ id: 1 })).resolves.toEqual({ id: 1, name: "Gabe" });

    await user.set({ name: "Bob" });
    await expect(User.connection.select(User.ref, [])).resolves.toEqual([{ user_id: 1, name: "Bob" }]);

    await User.update(1, { name: "Ann" });
    expect(user.name).toBe("Ann");

    await user.delete();
    await expect(User.connection.select(User.ref, [])).resolves.toEqual([]);
  })

  it("will round trip a string key", async () => {
    class Doc extends connect() {
      id = uuid({ column: "doc_id", primary: true });
      title = str();
    }

    await expect(Doc.insert({ id: "a1", title: "Hello" })).resolves.toEqual({ id: "a1", title: "Hello" });

    const doc = await Doc.get("a1");

    await expect(Doc.one({ id: "a1" })).resolves.toEqual({ id: "a1", title: "Hello" });

    await doc.set({ title: "Bye" });
    await expect(Doc.connection.select(Doc.ref, [])).resolves.toEqual([{ doc_id: "a1", title: "Bye" }]);

    await doc.delete();
    await expect(Doc.one({ id: "a1" }, false)).resolves.toBeUndefined();
  })
})

describe("null", () => {
  function define() {
    class NullRef extends Type {
      name = str();
    }

    class NullRow extends Type {
      s = str(orNull);
      n = num(orNull);
      b = bool(orNull);
      d = date(orNull);
      u = uuid(orNull);
      j = json<{ a: number }>(orNull);
      o = one(NullRef, orNull);
    }

    return { NullRef, NullRow };
  }

  const empty = { s: undefined, n: undefined, b: undefined, d: undefined, u: undefined, j: undefined, o: undefined };

  it("will read null as undefined", async () => {
    const { NullRef, NullRow } = define();
    const connection = Memory.new();

    NullRef.connection = connection;
    NullRow.connection = connection;

    const omitted = await NullRow.insert({ s: null });
    const nulls = await NullRow.insert({ s: null, n: null, b: null, d: null, u: null, j: null, o: null });

    expect(omitted).toEqual({ id: omitted.id, ...empty });
    expect(nulls).toEqual({ id: nulls.id, ...empty });
    expect(Object.values(nulls).filter(x => x === null)).toEqual([]);
    expect(Object.values(await NullRow.one({ id: nulls.id })).filter(x => x === null)).toEqual([]);
    expect(await NullRow.query()).toEqual([{ id: nulls.id, ...empty }, { id: omitted.id, ...empty }]);

    const entity = await NullRow.get(nulls.id);

    expect(entity.columns).toEqual({ id: nulls.id, ...empty });
    expect(Object.values(entity.get()).filter(x => x === null)).toEqual([]);

    const [projected] = await Query(where => {
      const row = where(NullRow);

      where(row.id).equal(nulls.id);

      return { n: row.n, s: row.s, row };
    });

    expect(projected).toEqual({ n: undefined, s: undefined, row: { id: nulls.id, ...empty } });
    await expect(Query(where => where(NullRow).n)).resolves.toEqual([undefined, undefined]);
  })

  it("will write null to clear each column", async () => {
    const { NullRef, NullRow } = define();
    const connection = Memory.new();

    NullRef.connection = connection;
    NullRow.connection = connection;

    const ref = await NullRef.new({ name: "Ref" });
    const entity = await NullRow.new({ s: "a", n: 2, b: true, d: new Date(0), u: "x1", j: { a: 1 }, o: ref });

    expect(entity.columns).toEqual({ id: entity.id, s: "a", n: 2, b: true, d: new Date(0), u: "x1", j: { a: 1 }, o: ref.id });

    await entity.set({ s: null, n: null, b: null, d: null, u: null, j: null, o: null });

    expect(entity.columns).toEqual({ id: entity.id, ...empty });
    expect(Object.values(entity.get()).filter(x => x === null)).toEqual([]);
    await expect(NullRow.one({ id: entity.id })).resolves.toEqual({ id: entity.id, ...empty });

    await NullRow.update(entity.id, { n: 3 });
    await NullRow.update(entity.id, { n: null });

    expect(entity.n).toBeUndefined();
    await expect(NullRow.one({ id: entity.id })).resolves.toEqual({ id: entity.id, ...empty });
  })
})

describe("now", () => {
  class Event extends connect() {
    name = str();
    at = date(null);
  }

  function near(value: Date | undefined){
    expect(value).toBeInstanceOf(Date);
    expect(Math.abs(Date.now() - value!.getTime())).toBeLessThan(1000);
  }

  it("will write the current time", async () => {
    const { id, at } = await Event.insert({ name: "a", at: now });

    near(at);

    const event = await Event.get(id);

    await Event.update(id, { at: null });
    await Event.update(id, { at: now });

    near(event.at);
  })

  it("will compare with the current time", async () => {
    await Event.insert({ name: "past", at: new Date(1000) });

    const past = await Event.query({ at: lessThan(now) });

    expect(past.map(event => event.name)).toContain("past");
  })

  it("will fill a fallback on insert", async () => {
    class Note extends connect() {
      text = str({ fallback: "hi" });
      at = date({ fallback: "NOW" });
    }

    const note = await Note.insert({});

    expect(note.text).toBe("hi");
    near(note.at);
  })

  it("will not accept now for other columns", () => {
    // @ts-expect-error
    void (() => Event.insert({ name: now }));
  })
})

describe("created and updated", () => {
  class Post extends connect() {
    title = str();
    created = date.created();
    updated = date.updated(null);
  }

  it("will be optional on insert", async () => {
    const created: Date = ({} as Post).created;
    const updated: Date | undefined = ({} as Post).updated;
    const post = await Post.insert({ title: "a", created: new Date(1), updated: new Date(1) });

    expect([created, updated, post.created]).toEqual([undefined, undefined, new Date(1)]);
  })

  it("will keep created and touch updated on update", async () => {
    const { id } = await Post.insert({ title: "a", created: new Date(1), updated: new Date(1) });

    await Post.update(id, { title: "b" });

    const post = await Post.one({ id });

    expect(post.created).toEqual(new Date(1));
    expect(post.updated!.getTime()).toBeGreaterThan(1);
  })

  it("will throw if created is updated", async () => {
    const { id } = await Post.insert({ title: "a" });
    const post = await Post.get(id);

    // @ts-expect-error
    await expect(Post.update(id, { created: new Date(2) })).rejects.toThrow("created is fixed and can't be updated.");
    // @ts-expect-error
    await expect(Post.update({ title: "a" }, { created: new Date(2) })).rejects.toThrow("created is fixed and can't be updated.");
    // @ts-expect-error
    await expect(post.set({ created: new Date(2) })).rejects.toThrow("created is fixed and can't be updated.");
  })

  it("will write created by query", async () => {
    const { id } = await Post.insert({ title: "a", created: new Date(1) });

    await Query(where => {
      const post = where(Post);

      where(post.id).equal(id);
      where(post).update({ created: new Date(2) });
    });

    expect((await Post.one({ id })).created).toEqual(new Date(2));
  })

  it("will update by a callback", async () => {
    let count = 0;

    class Doc extends connect() {
      title = str();
      revision = num({ fallback: 0, update: () => ++count });
    }

    const { id } = await Doc.insert({ title: "a" });

    await Doc.update(id, { title: "b" });
    await Doc.update({ title: "b" }, { title: "c" });

    expect(await Doc.one({ id })).toMatchObject({ title: "c", revision: 2 });
  })

  it("will take an updated value given", async () => {
    const { id } = await Post.insert({ title: "a", created: new Date(1), updated: new Date(1) });

    await Post.update(id, { updated: new Date(5) });

    expect((await Post.one({ id })).updated).toEqual(new Date(5));
  })

  it("will keep created and touch updated on upsert", async () => {
    const { id } = await Post.insert({ title: "a", created: new Date(1), updated: new Date(1) });
    const post = await Post.insert({ id, title: "b", created: new Date(3) }, { conflict: "update" });

    expect(post.created).toEqual(new Date(1));
    expect(post.updated!.getTime()).toBeGreaterThan(1);
  })
})

describe("query writes", () => {
  let Item: ReturnType<typeof table>;

  function table(){
    return class Item extends connect() {
      kind = str();
      file = str();
      note = str(null);
      revised = date.updated(null);
    }
  }

  async function seed(live = true){
    Item = table();

    if (!live)
      Object.defineProperty(Item.connection, "subscribe", { value: undefined });

    await Item.insert({ kind: "a", file: "1" });
    await Item.insert({ kind: "a", file: "2", note: "x" });
    await Item.insert({ kind: "b", file: "1" });
  }

  it("will count matching rows", async () => {
    await seed();

    expect(await Item.count()).toBe(3);
    expect(await Item.count({ kind: "a" })).toBe(2);
    expect(await Item.count({ kind: "a", file: "1" })).toBe(1);
    expect(await Item.count({ note: isNull() })).toBe(2);
    expect(await Item.count({ note: notNull() })).toBe(1);
    expect(await Item.count({ file: isIn(["1", "3"]) })).toBe(2);
    expect(await Item.count({ kind: notEqual("a") })).toBe(1);
    expect(await Item.count({ kind: "a", id: asc() })).toBe(2);
    expect(await Item.count({ file: isLike("1%") })).toBe(2);
  })

  it("will match a relation by its columns", async () => {
    const connection = Memory.new();

    class Author extends Type {
      static connection = connection;
      name = str();
    }

    class Post extends Type {
      static connection = connection;
      author = one(Author);
      title = str();
    }

    const ann = await Author.insert({ name: "ann" });
    const bob = await Author.insert({ name: "bob" });

    await Post.insert({ author: ann.id, title: "a" });
    await Post.insert({ author: bob.id, title: "b" });

    expect(await Post.count({ author: { name: "ann" } })).toBe(1);
    expect(await Post.count({ author: isIn([ann.id, { name: "bob" }]) })).toBe(2);
    expect(await Post.update({ author: { name: "bob" } }, { title: "c" })).toBe(1);
    expect(await Post.delete({ author: { name: "ann" } })).toBe(1);
    expect((await Post.query()).map(post => post.title)).toEqual(["c"]);
  })

  it("will match null as missing", async () => {
    await seed();

    expect(await Item.count({ note: null })).toBe(2);
    expect((await Item.query({ note: null, kind: "a" })).map(item => item.file)).toEqual(["1"]);
    expect(await Item.update({ note: null }, { note: "y" })).toBe(2);
    expect(await Item.count({ note: "y" })).toBe(2);

    // @ts-expect-error
    void (() => Item.query({ kind: null }));
  })

  it("will update matching rows and settle loaded ones", async () => {
    await seed();

    const first = await Item.get(1);
    const third = await Item.get(3);
    const count = await Item.update({ file: "1" }, { note: "y" });

    expect(count).toBe(2);
    expect([first.note, third.note]).toEqual(["y", "y"]);
    expect(first.revised).toBeInstanceOf(Date);
    expect((await Item.query({ id: 2 }))[0].note).toBe("x");
    expect(await Item.update({ kind: "a" }, { note: "w" })).toBe(2);
    expect(first.note).toBe("w");
  })

  it("will update without anything loaded", async () => {
    await seed();

    expect(await Item.update({ kind: "b" }, { note: "z" })).toBe(1);
    expect((await Item.one({ id: 3 })).note).toBe("z");
  })

  it("will delete matching rows and retire loaded ones", async () => {
    await seed(false);

    const first = await Item.get(1);
    const second = await Item.get(2);
    const count = await Item.delete({ file: "1" });

    expect(count).toBe(2);
    expect(second.get(null)).toBeFalsy();
    expect(Item.loaded.has(1)).toBe(false);
    expect(await Item.count()).toBe(1);
    expect(first.get(null)).toBeTruthy();
  })

  it("will delete without anything loaded", async () => {
    await seed();

    expect(await Item.delete({ kind: "a" })).toBe(2);
  })

  it("will throw for an empty query", async () => {
    await seed();
    await expect(Item.update({}, { note: "y" })).rejects.toThrow("Item needs a condition to write by query.");
    await expect(Item.delete({ id: asc() })).rejects.toThrow("Item needs a condition to write by query.");
  })

  it("will match a composite key", async () => {
    class Tag extends connect() {
      id = key(() => [this.post, this.name]);
      post = num();
      name = str();
      note = str(null);
    }

    await Tag.insert({ post: 1, name: "a" });
    await Tag.insert({ post: 1, name: "b" });

    const tag = await Tag.get([1, "a"]);

    expect(await Tag.update({ id: tag.id }, { note: "n" })).toBe(1);
    expect(tag.note).toBe("n");
    expect(await Tag.count({ id: tag.id })).toBe(1);
    await expect(Tag.count({ id: isIn([tag.id]) })).rejects.toThrow("Tag.id is a composite key and can only be matched or ordered.");
  })
})

describe("insert conflict", () => {
  class Asset extends connect() {
    id = str({ primary: true });
    file = str({ unique: true });
    made = num();
  }

  it("will update a conflicting row", async () => {
    await Asset.insert({ id: "a", file: "one", made: 1 });

    const row = await Asset.insert({ id: "a", file: "two", made: 2 }, { conflict: "update" });

    expect(row).toEqual({ id: "a", file: "two", made: 2 });
    await expect(Asset.query()).resolves.toEqual([row]);
  })

  describe("on another column", () => {
    class User extends connect() {
      email = str({ unique: true });
      name = str(null);
      status = str({ fallback: "active" });
      revision = num({ fallback: 0, update: () => 7 });
    }

    class Token extends connect() {
      id = key({ datatype: "uuid" });
      file = str({ unique: true });
      note = str(null);
    }

    it("will keep the key on replace", async () => {
      const { id } = await User.insert({ email: "a", name: "ann" });
      const row = await User.insert({ email: "a" }, { conflict: "replace", on: "email" });

      expect(row).toEqual({ id, email: "a", name: undefined, status: "active", revision: 7 });
    })

    it("will keep a generated key on update", async () => {
      const { id } = await Token.insert({ file: "a" });
      const row = await Token.insert({ file: "a", note: "n" }, { conflict: "update", on: "file" });

      expect(row).toEqual({ id, file: "a", note: "n" });
    })

    it("will update only columns given", async () => {
      const { id } = await User.insert({ email: "d", status: "banned" });
      const row = await User.insert({ email: "d", name: "ann" }, { conflict: "update", on: "email" });

      expect(row).toEqual({ id, email: "d", name: "ann", status: "banned", revision: 7 });
    })

    it("will insert fallbacks over update values", async () => {
      const row = await User.insert({ email: "b" }, { conflict: "update", on: "email" });

      expect(row).toMatchObject({ status: "active", revision: 0 });
    })

    it("will take an update value given", async () => {
      await User.insert({ email: "c" });

      const row = await User.insert({ email: "c", revision: 3 }, { conflict: "update", on: "email" });

      expect(row.revision).toBe(3);
    })
  })

  it("will replace every column but the key", async () => {
    class Image extends connect() {
      id = str({ primary: true });
      prompt = str(null);
      seed = num(null);
      created = date.created(null);
    }

    await Image.insert({ id: "a", prompt: "p", seed: 1, created: new Date(1) });

    const row = await Image.insert({ id: "a", seed: 2 }, { conflict: "replace" });

    expect(row).toEqual({ id: "a", prompt: undefined, seed: 2, created: new Date(1) });
  })

  it("will keep columns on conflict", async () => {
    await Asset.insert({ id: "b", file: "three", made: 1 });

    const row = await Asset.insert({ id: "b", file: "four", made: 2 }, { conflict: "update", keep: ["made"] });

    expect(row).toEqual({ id: "b", file: "four", made: 1 });
  })

  it("will return the row with nothing left to update", async () => {
    await Asset.insert({ id: "c", file: "five", made: 1 });

    const row = await Asset.insert({ id: "c", file: "six", made: 2 }, { conflict: "update", keep: ["file", "made"] });

    expect(row).toEqual({ id: "c", file: "five", made: 1 });
  })

  it("will ignore a conflicting row", async () => {
    await Asset.insert({ id: "d", file: "seven", made: 1 });

    const row = await Asset.insert({ id: "d", file: "eight", made: 2 }, { conflict: "ignore" });

    expectTypeOf(row).toEqualTypeOf<Type.Columns<Asset> | undefined>();

    const conflict = "update" as "update" | "ignore";

    expectTypeOf(Asset.insert({ id: "z", file: "z", made: 0 }, { conflict })).resolves.toEqualTypeOf<Type.Columns<Asset> | undefined>();
    expectTypeOf(Asset.insert({ id: "z", file: "z", made: 0 }, { conflict: "update" })).resolves.toEqualTypeOf<Type.Columns<Asset>>();
    expect(row).toBeUndefined();
    await expect(Asset.one({ id: "d" })).resolves.toEqual({ id: "d", file: "seven", made: 1 });
  })

  it("will insert when nothing conflicts", async () => {
    await expect(Asset.insert({ id: "e", file: "nine", made: 1 }, { conflict: "ignore" }))
      .resolves.toEqual({ id: "e", file: "nine", made: 1 });
  })

  it("will target a unique column", async () => {
    await Asset.insert({ id: "f", file: "ten", made: 1 });

    const row = await Asset.insert({ id: "g", file: "ten", made: 2 }, { conflict: "update", on: "file" });

    expect(row).toEqual({ id: "g", file: "ten", made: 2 });
  })

  it("will settle a loaded entity", async () => {
    await Asset.insert({ id: "h", file: "eleven", made: 1 });

    const asset = await Asset.get("h");

    await Asset.insert({ id: "h", file: "twelve", made: 2 }, { conflict: "update" });

    expect(asset.file).toBe("twelve");
  })
})

describe("composite key", () => {
  const db = Memory.new();

  class Account extends Type {
    static connection = db;
    id = num({ primary: true, increment: true });
    name = str();
  }

  class Pick extends Type {
    static connection = db;
    id = key(() => [this.account, this.kind]);
    account = one(Account);
    kind = str();
    note = str(orNull);
  }

  const A = '[1,"a"]';

  it("will type id as a key of its parts", () => {
    const pick = {} as Pick;
    const user = {} as Account;
    const id: string = pick.id;
    const plain: string | number = user.id;

    () => {
      Pick.get([1, "a"]);
      Pick.get(pick.id);

      // @ts-expect-error
      Pick.get(["1", "a"]);

      // @ts-expect-error
      Pick.get([1, 2]);

      // @ts-expect-error
      Pick.get("loose");
    };

    void id;
    void plain;
  })

  it("will not store a key column", () => {
    expect(Array.from(Pick.fields.values(), field => field.column)).toEqual(["id", "account_id", "kind", "note"]);
    expect(Pick.fields.get("id")!.parts).toEqual([Pick.fields.get("account"), Pick.fields.get("kind")]);
  })

  it("will read rows keyed by their parts", async () => {
    await Account.insert({ name: "Gabe" });

    const row = await Pick.insert({ account: 1, kind: "a", note: "first" });

    expect(row).toEqual({ id: A, account: 1, kind: "a", note: "first" });
    await expect(db.select(Pick.ref, [])).resolves.toEqual([{ account_id: 1, kind: "a", note: "first" }]);
    await expect(Pick.query({ id: equal([1, "a"]) })).resolves.toEqual([row]);
    await expect(Pick.query({ id: row.id })).resolves.toEqual([row]);
    await expect(Pick.one({ id: row.id })).resolves.toBe(Pick.get(row.id));
  })

  it("will get an entity by tuple or key", async () => {
    const pick = await Pick.get([1, "a"]);

    expect(pick.note).toBe("first");
    expect(pick.id).toBe(A);
    expect(pick.columns).toEqual({ id: A, account: 1, kind: "a", note: "first" });
    expect(Pick.get(A as Pick["id"])).toBe(pick);
    expect(Pick.get([1, "a"])).toBe(pick);
  })

  it("will update and settle by key", async () => {
    const pick = await Pick.get([1, "a"]);

    await Pick.update([1, "a"], { note: "second" });

    expect(pick.note).toBe("second");
    await expect(Pick.one({ id: pick.id })).resolves.toMatchObject({ note: "second" });
  })

  it("will rekey an entity when a part changes", async () => {
    const pick = await Pick.get([1, "a"]);

    await pick.set({ kind: "b" });

    expect(pick.id).toBe('[1,"b"]');
    expect(Pick.get([1, "b"])).toBe(pick);

    await Pick.update(pick.id, { kind: "a" });

    expect(Pick.get([1, "a"])).toBe(pick);
  })

  it("will settle a live change", async () => {
    const pick = await Pick.get([1, "a"]);

    await db.update(Pick.ref, [1, "a"], { note: "live" });
    await settled();

    expect(pick.note).toBe("live");
  })

  it("will order by key parts", async () => {
    await Pick.insert({ account: 1, kind: "c" });

    const rows = await Pick.query({ id: desc() });

    expect(rows.map(row => row.kind)).toEqual(["c", "a"]);
  })

  it("will throw comparing a composite key", async () => {
    await expect(Pick.query({ id: greaterThan(A) }))
      .rejects.toThrow("Pick.id is a composite key and can only be matched or ordered.");
  })

  it("will select through a query", async () => {
    const [entity] = await Pick.query((pick, where) => { where(pick.kind).equal("a") });
    const [nested] = await Query(where => {
      const pick = where(Pick);

      where(pick.kind).equal("c");

      return { pick };
    });

    expect(entity).toEqual({ id: A, account: 1, kind: "a", note: "live" });
    expect(nested).toEqual({ pick: { id: '[1,"c"]', account: 1, kind: "c", note: undefined } });
  })

  it("will create and delete entities", async () => {
    const pick = await Pick.new({ account: 1, kind: "d" });

    expect(Pick.get([1, "d"])).toBe(pick);

    await pick.delete();

    expect(Pick.loaded.has('[1,"d"]')).toBe(false);

    await Pick.get([1, "c"]);
    await Pick.delete([1, "c"]);

    expect(Pick.loaded.has('[1,"c"]')).toBe(false);
    await expect(Pick.one({ id: equal([1, "c"]) }, false)).resolves.toBeUndefined();
  })

  it("will upsert on the composite key", async () => {
    const row = await Pick.insert({ account: 1, kind: "a", note: "upsert" }, { conflict: "update" });

    expect(row).toEqual({ id: A, account: 1, kind: "a", note: "upsert" });
    await expect(Pick.insert({ account: 1, kind: "a" }, { conflict: "ignore" })).resolves.toBeUndefined();
  })

  it("will throw relating to a composite key", async () => {
    class Ref extends Type {
      static connection = db;
      pick = one(Pick);
    }

    expect(() => Ref.fields.get("pick")!.reference)
      .toThrow("Ref.pick cannot relate to Pick, which has a composite key.");
  })

  it("will throw keying by anything but fields", async () => {
    class Bad extends connect() {
      id = key(() => [this.kind, 1]);
      kind = str();
    }

    await expect(Bad.query({ id: desc() })).rejects.toThrow("Bad.id must list fields to key by, like key(() => [this.a, this.b]).");
  })

  it("will throw when the key arrow throws", async () => {
    class Bad extends connect() {
      id = key(() => [(this.kind as any).length.value]);
      kind = str();
    }

    await expect(Bad.query({ id: desc() })).rejects.toThrow("Bad.id must list fields to key by, like key(() => [this.a, this.b]).");
  })
})

describe("journal", () => {
  function journaled(){
    const db = Memory.new();
    const record: Connection.Journal = { undo: [], done: [] };
    let open = false;

    Object.defineProperty(db, "subscribe", { value: undefined });
    Object.assign(db, { _journal: () => open ? record : undefined });

    const begin = () => {
      open = true;
      record.undo.length = record.done.length = 0;
    };

    const end = (commit: boolean) => {
      open = false;
      (commit ? record.done : record.undo.reverse()).forEach(apply => apply());
    };

    return { db, begin, end };
  }

  it("will undo a set", async () => {
    const { db, begin, end } = journaled();

    class User extends Type {
      static connection = db;
      name = str();
    }

    const user = await User.new({ name: "Gabe" });

    begin();
    await user.set({ name: "Bob" });
    await User.update(user.id, { name: "Ann" });

    expect(user.name).toBe("Ann");

    end(false);

    expect(user.name).toBe("Gabe");
  })

  it("will undo a relation not yet loaded", async () => {
    const { db, begin, end } = journaled();

    class User extends Type {
      static connection = db;
      name = str();
    }

    class Post extends Type {
      static connection = db;
      author = one(User, lazy);
    }

    await User.insert({ name: "Gabe" });
    await User.insert({ name: "Bob" });
    await Post.insert({ author: 1 });

    const post = await Post.get(1);

    begin();
    await post.set({ author: 2 });

    expect(post.columns.author).toBe(2);

    end(false);

    expect(post.columns.author).toBe(1);
  })

  it("will write to a reference still loading", async () => {
    const { db, begin, end } = journaled();
    const { select } = db;
    let resume!: () => void;

    class Item extends Type {
      static connection = db;
      label = str();
    }

    await Item.insert({ label: "x" });

    Object.assign(db, {
      select: (...args: Parameters<typeof select>) => new Promise<void>(resolve => resume = resolve).then(() => select(...args))
    });

    const item = Item.get(1);

    begin();
    await expect(Item.update(1, { label: "y" })).resolves.toBeUndefined();
    end(true);

    resume();

    await expect(item).resolves.toBe(item);
    expect(item.label).toBe("y");
  })

  it("will undo a settled upsert", async () => {
    const { db, begin, end } = journaled();

    class Asset extends Type {
      static connection = db;
      id = str({ primary: true });
      file = str();
    }

    await Asset.insert({ id: "a", file: "one" });

    const asset = await Asset.get("a");

    begin();
    await Asset.insert({ id: "a", file: "two" }, { conflict: "update" });

    expect(asset.file).toBe("two");

    end(false);

    expect(asset.file).toBe("one");
  })

  it("will evict a created entity on undo", async () => {
    const { db, begin, end } = journaled();

    class User extends Type {
      static connection = db;
      name = str();
    }

    begin();

    const user = await User.new({ name: "Gabe" });

    end(false);

    expect(user.get(null)).toBe(true);
    expect(User.loaded.size).toBe(0);
  })

  it("will evict a deleted entity once done", async () => {
    const { db, begin, end } = journaled();

    class User extends Type {
      static connection = db;
      name = str();
    }

    const gabe = await User.new({ name: "Gabe" });
    const bob = await User.new({ name: "Bob" });

    begin();
    await gabe.delete();
    await User.delete(bob.id);

    expect(gabe.get(null)).toBe(false);
    expect(User.loaded.size).toBe(2);

    end(true);

    expect(gabe.get(null)).toBe(true);
    expect(bob.get(null)).toBe(true);
    expect(User.loaded.size).toBe(0);
  })

  it("will rekey a composite entity on undo", async () => {
    const { db, begin, end } = journaled();

    class Pick extends Type {
      static connection = db;
      id = key(() => [this.account, this.kind]);
      account = num();
      kind = str();
    }

    await Pick.insert({ account: 1, kind: "a" });

    const pick = await Pick.get([1, "a"]);

    begin();
    await pick.set({ kind: "b" });

    expect(Pick.get([1, "b"])).toBe(pick);

    end(false);

    expect(pick.id).toBe('[1,"a"]');
    expect(Pick.get([1, "a"])).toBe(pick);
    expect(Pick.loaded.has('[1,"b"]')).toBe(false);
  })
})

describe("load", () => {
  function setup(){
    class User extends Type {
      static connection = Memory.new();
      name = str();
      age = num(orNull);
    }

    return User;
  }

  async function seed(User: ReturnType<typeof setup>, ...names: string[]){
    for (const name of names)
      await User.insert({ name });
  }

  it("will resolve entities in one select", async () => {
    const User = setup();
    await seed(User, "Gabe", "Ann", "Bob");

    const select = spy(User.connection, "select");
    const users = await User.load();

    expect(select).toHaveBeenCalledTimes(1);
    expect(users.map(user => user.name)).toEqual(["Bob", "Ann", "Gabe"]);
    expect(users[0]).toBeInstanceOf(User);
    expect(User.get(3)).toBe(users[0]);
    expect(select).toHaveBeenCalledTimes(1);
  })

  it("will filter as find does", async () => {
    const User = setup();
    await seed(User, "Gabe", "Ann", "Bob");

    const users = await User.load({ name: [notEqual("Ann"), asc()] });

    expect(users.map(user => user.name)).toEqual(["Bob", "Gabe"]);
  })

  it("will page with limit and offset", async () => {
    const User = setup();
    await seed(User, "A", "B", "C", "D");

    expect((await User.load(undefined, 2)).map(user => user.name)).toEqual(["D", "C"]);
    expect((await User.load(undefined, 2, 2)).map(user => user.name)).toEqual(["B", "A"]);
    expect(await User.load(undefined, undefined, 4)).toEqual([]);
  })

  it("will return a loaded entity", async () => {
    const User = setup();
    await seed(User, "Gabe");

    const gabe = await User.get(1);
    const [loaded] = await User.load();

    expect(loaded).toBe(gabe);
  })

  it("will settle fresh values into a loaded entity", async () => {
    const User = setup();
    await seed(User, "Gabe");

    const gabe = await User.get(1);

    await User.connection.update("user", 1, { name: "Gabriel", age: 30 });
    expect(gabe.name).toBe("Gabe");

    await User.load();

    expect(gabe.name).toBe("Gabriel");
    expect(gabe.age).toBe(30);
  })

  it("will scope to subset", async () => {
    class Person extends Type {
      static connection = Memory.new();
      static table = "person";
      name = str();
      role = str();
    }

    class Admin extends Person {
      static subset = { role: "admin" };
    }

    await Person.insert({ name: "Gabe", role: "admin" });
    await Person.insert({ name: "Ann", role: "user" });

    const admins = await Admin.load();

    expect(admins.map(admin => admin.name)).toEqual(["Gabe"]);
    expect(admins[0]).toBeInstanceOf(Admin);
  })

  it("will set and delete loaded entities", async () => {
    const User = setup();
    await seed(User, "Gabe", "Ann");

    const [ann, gabe] = await User.load();

    await ann.set({ age: 28 });
    expect(await User.one({ id: 2 })).toMatchObject({ name: "Ann", age: 28 });

    await gabe.delete();
    expect(await User.count()).toBe(1);
    expect(User.loaded.has(1)).toBe(false);
  })

  it("will call an overridden delete", async () => {
    const didDelete = vi.fn();

    class Post extends Type {
      static connection = Memory.new();
      title = str();

      async delete(){
        didDelete(this.title);
        await super.delete();
      }
    }

    await Post.insert({ title: "Hello" });

    const [post] = await Post.load();

    await post.delete();

    expect(didDelete).toHaveBeenCalledWith("Hello");
    expect(await Post.count()).toBe(0);
  })

  it("will load composite keys", async () => {
    class Owner extends Type {
      static connection = Memory.new();
      name = str();
    }

    class Tag extends Type {
      static connection = Owner.connection;
      id = key(() => [this.owner, this.kind]);
      owner = one(Owner);
      kind = str();
    }

    await Owner.insert({ name: "Gabe" });
    await Tag.insert({ owner: 1, kind: "a" });
    await Tag.insert({ owner: 1, kind: "b" });

    const tag = await Tag.get([1, "a"]);
    const tags = await Tag.load({ kind: asc() });

    expect(tags[0]).toBe(tag);
    expect(tags[1].id).toBe('[1,"b"]');
    expect(Tag.get([1, "b"])).toBe(tags[1]);
  })

  it("will restore a loaded entity on rollback", async () => {
    const User = setup();
    await seed(User, "Gabe");

    const gabe = await User.get(1);

    await expect(User.connection.transaction(async () => {
      await User.connection.update("user", 1, { name: "Gabriel" });
      await User.load();
      expect(gabe.name).toBe("Gabriel");
      throw new Error("rollback");
    })).rejects.toThrow("rollback");

    expect(gabe.name).toBe("Gabe");
  })
})

it("will not return a destroyed entity from get", async () => {
  class User extends Type {
    static connection = Memory.new();
    name = str();
  }

  await User.insert({ name: "Ann" });

  const user = await User.get(1);

  user.set(null);

  expect(User.get(1)).not.toBe(user);
})

it("will not write for an empty patch", async () => {
  class User extends Type {
    static connection = Memory.new();
    name = str();
    edited = date.updated();
  }

  await User.insert({ name: "Ann" });

  const user = await User.get(1);
  void User.connection.update;
  const update = vi.spyOn(User.connection, "update");

  await expect(user.set({})).resolves.toEqual([]);
  await user.set({ name: undefined, className: "row" } as {});

  expect(update).not.toHaveBeenCalled();
})
