import { describe, expect, it, vi } from 'vitest';

import { bool, date, key, num, str } from './fields';
import { Memory } from './memory';
import { one } from './one';
import { Remote } from './remote';
import { Type } from './Type';
import { asc, equal, greaterThan, isIn, notEqual, notNull } from './where';

function open<T extends Memory>(db: T){
  for (const type of db.using)
    (type as typeof Type).on({ read: () => true, write: () => true });

  return db;
}

function pair(options?: Remote.Options){
  class Author extends Type {
    static table = "people";
    name = str({ column: "full_name" });
    hash = str(null);
  }

  class Post extends Type {
    static table = "articles";
    author = one(Author);
    title = str();
    views = num({ fallback: 0 });
  }

  const server = open(Memory.new({ Author, Post }));
  const serve = Remote.handle(server, options);
  const send = vi.fn((request: Remote.Request) => serve(structuredClone(request), "me"));

  const a = class extends Type {
    name = str();
  };

  const b = class extends Type {
    author = one(a);
    title = str();
    views = num({ fallback: 0 });
  };

  Remote.new({ Author: a, Post: b }, send);

  return { server, serve, send, Author: a, Post: b };
}

describe("client", () => {
  it("will write and read through the far side's tables", async () => {
    const { server, Author, Post } = pair();
    const ann = await Author.new({ name: "Ann" });

    await Post.new({ author: ann, title: "Hello" });

    await expect(server.select("people", [])).resolves.toEqual([{ id: 1, full_name: "Ann" }]);
    await expect(server.select("articles", [])).resolves.toEqual([{ id: 1, author_id: 1, title: "Hello", views: 0 }]);

    const post = await Post.get(1);

    expect(post.title).toBe("Hello");
    expect((await post.author).name).toBe("Ann");
  })

  it("will send properties, not columns", async () => {
    const { send, Author, Post } = pair();
    const ann = await Author.new({ name: "Ann" });

    await Post.new({ author: ann, title: "Hello" });
    send.mockClear();

    await Post.query({ author: ann, views: greaterThan(-1) });

    expect(send).toHaveBeenCalledWith({
      v: 1,
      op: "select",
      type: "Post",
      where: [["author", "=", 1], ["views", ">", -1], ["id", "desc"]],
      limit: undefined,
      offset: 0
    });
  })

  it("will update and delete by id", async () => {
    const { server, Author } = pair();
    const ann = await Author.new({ name: "Ann" });

    await ann.set({ name: "Anne" });
    await expect(server.select("people", [])).resolves.toEqual([{ id: 1, full_name: "Anne" }]);

    await ann.delete();
    await expect(server.select("people", [])).resolves.toEqual([]);
  })

  it("will upsert by property", async () => {
    const { server, send, Post } = pair();

    await Post.insert({ author: 1, title: "Hello" });
    await Post.insert({ id: 1, author: 1, title: "Changed" }, { conflict: "update" });

    expect(send).toHaveBeenLastCalledWith({
      v: 1,
      op: "insert",
      type: "Post",
      data: { id: 1, author: 1, title: "Changed", views: 0 },
      returns: true,
      conflict: { on: ["id"], update: ["author", "title"] }
    });

    await expect(server.select("articles", [])).resolves.toEqual([{ id: 1, author_id: 1, title: "Changed", views: 0 }]);
  })

  it("will leave an existing row on conflict", async () => {
    const { server, send, Post } = pair();

    await Post.insert({ author: 1, title: "Hello" });
    await expect(Post.insert({ id: 1, author: 1, title: "Changed" }, { conflict: "ignore" })).resolves.toBeUndefined();

    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ conflict: { on: ["id"], update: [] } }));
    await expect(server.select("articles", [])).resolves.toMatchObject([{ title: "Hello" }]);
  })

  it("will drop properties it does not declare", async () => {
    const { server, Author } = pair();

    await server.insert("people", { full_name: "Ann", hash: "x" });

    await expect(Author.query()).resolves.toEqual([{ id: 1, name: "Ann" }]);
  })

  it("will send ordering without a value", async () => {
    const { send, Author } = pair();

    await Author.query();

    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ where: [["id", "desc"]] }));
  })

  it("will not return a row unless asked", async () => {
    const { send, Post } = pair();
    const db = Post.connection;

    await expect(db.insert(Post.ref, { author_id: 1, title: "Hello" })).resolves.toBeUndefined();
    expect(send).toHaveBeenLastCalledWith({ v: 1, op: "insert", type: "Post", data: { author: 1, title: "Hello" }, returns: undefined });
  })

  it("will send a composite key by property", async () => {
    class Tag extends Type {
      id = key(() => [this.post, this.name]);
      post = num();
      name = str();
      note = str(null);
    }

    const server = open(Memory.new({ Tag }));
    const send = vi.fn(Remote.handle(server));

    const app = class extends Type {
      id = key(() => [this.name, this.post]);
      post = num();
      name = str();
      note = str(null);
    };

    Remote.new({ Tag: app }, send);

    await app.insert({ post: 1, name: "a" });
    await app.update(["a", 1] as any, { note: "n" });

    expect(send).toHaveBeenLastCalledWith({ v: 1, op: "update", type: "Tag", id: { name: "a", post: 1 }, data: { note: "n" } });
    await expect(server.select("tag", [])).resolves.toEqual([{ post: 1, name: "a", note: "n" }]);

    await app.delete(["a", 1] as any);
    await expect(server.select("tag", [])).resolves.toEqual([]);
  })

  it("will throw if bound by array", () => {
    class Foo extends Type {}

    expect(() => Remote.new([Foo], vi.fn())).toThrow("Remote binds classes by key - pass an object of them.");
  })

  it("will throw if two classes share a table", () => {
    class User extends Type {}

    class Admin extends User {
      static table = "user";
      static subset = { role: "admin" };
    }

    expect(() => Remote.new({ User, Admin }, vi.fn())).toThrow("User and Admin share table user - a Remote can't tell them apart.");

    Memory.new({ User, Admin });
  })

  it("will unlist classes when it throws", () => {
    class Base extends Type {
      name = str();
    }

    class View extends Base {}

    class Other extends Base {
      static table = "view";
    }

    expect(() => Remote.new({ View, Other }, vi.fn())).toThrow();
    expect(View.table).toBe("base");
  })

  it("will throw if a class is not bound by key", async () => {
    class Foo extends Type {}

    const db = Remote.new({}, vi.fn());

    Foo.connection = db;
    (db.using as Set<unknown>).add(Foo);

    await expect(Foo.query()).rejects.toThrow("Type Foo is not bound by key, so it cannot be sent.");
  })

  it("will throw if a table is not used", async () => {
    const db = Remote.new({}, vi.fn());

    await expect(db.remove("foo", 1)).rejects.toThrow("Table foo is not used by this connection.");
  })

  it("will throw on an unknown column", async () => {
    class Foo extends Type {}

    const db = Remote.new({ Foo }, vi.fn());

    await expect(db.select("foo", [["bar", "=", 1]])).rejects.toThrow("Foo has no column bar.");
    await expect(db.update("foo", 1, { bar: 1 })).rejects.toThrow("Foo has no column bar.");
  })
})

describe("handle", () => {
  it("will reject an unknown class", async () => {
    const serve = Remote.handle(open(Memory.new()));

    await expect(serve({ v: 1, op: "remove", type: "Foo", id: 1 })).rejects.toThrow("Type Foo is not served by this connection.");
  })

  it("will not serve a class rebound elsewhere", async () => {
    class Foo extends Type {}

    const first = open(Memory.new({ Foo }));
    const serve = Remote.handle(first);

    await first.close();
    Memory.new({ Foo });

    await expect(serve({ v: 1, op: "remove", type: "Foo", id: 1 })).rejects.toThrow("Type Foo is not served by this connection.");
  })

  it("will reject an unknown property", async () => {
    const { serve } = pair();

    await expect(serve({ v: 1, op: "update", type: "Author", id: 1, data: { password: "x" } })).rejects.toThrow("Author has no property password.");
    await expect(serve({ v: 1, op: "select", type: "Author", where: [["password", "=", "x"]] })).rejects.toThrow("Author has no property password.");
    await expect(serve({ v: 1, op: "insert", type: "Author", data: { name: "x" }, conflict: { on: ["password"] } })).rejects.toThrow("Author has no property password.");
  })

  it("will reject a malformed request", async () => {
    const { serve } = pair();
    const malformed = [
      null,
      [],
      { v: 1, op: "select" },
      { v: 1, op: "drop", type: "Author" },
      { v: 1, op: "select", type: "Author", where: {} },
      { v: 1, op: "select", type: "Author", where: ["name"] },
      { v: 1, op: "select", type: "Author", where: [[1, "="]] },
      { v: 1, op: "select", type: "Author", where: [["name", "= 'x' OR 1=1 OR 'a' =", "x"]] },
      { v: 1, op: "select", type: "Author", where: [["name", "IN", "x"]] },
      { v: 1, op: "select", type: "Author", where: [["name", "=", ["x"]]] },
      { v: 1, op: "select", type: "Author", where: [], limit: "1 OFFSET 1" },
      { v: 1, op: "select", type: "Author", where: [], limit: 1.5 },
      { v: 1, op: "select", type: "Author", where: [], offset: -1 },
      { v: 1, op: "insert", type: "Author", data: [] },
      { v: 1, op: "insert", type: "Author", data: {}, returns: "yes" },
      { v: 1, op: "insert", type: "Author", data: {}, conflict: [] },
      { v: 1, op: "insert", type: "Author", data: {}, conflict: { on: [1] } },
      { v: 1, op: "insert", type: "Author", data: {}, conflict: { on: ["id"], update: "name" } },
      { v: 1, op: "update", type: "Author", id: 1 }
    ];

    for (const request of malformed)
      await expect(serve(request), JSON.stringify(request)).rejects.toThrow("Malformed request.");
  })

  it("will reject a malformed id", async () => {
    class Tag extends Type {
      id = key(() => [this.post, this.name]);
      post = num();
      name = str();
    }

    const { serve } = pair();
    const tags = Remote.handle(open(Memory.new({ Tag })));

    await expect(serve({ v: 1, op: "remove", type: "Author", id: { id: 1 } })).rejects.toThrow('Author needs an id, not {"id":1}.');
    await expect(tags({ v: 1, op: "remove", type: "Tag", id: 1 })).rejects.toThrow("Tag needs an id of post,name.");
    await expect(tags({ v: 1, op: "remove", type: "Tag", id: { post: 1 } })).rejects.toThrow("Tag needs an id of post,name.");
    await expect(tags({ v: 1, op: "remove", type: "Tag", id: { post: 1, title: "a" } })).rejects.toThrow("Tag needs an id of post,name.");
  })

  it("will check values on the server", async () => {
    const { serve } = pair();

    await expect(serve({ v: 1, op: "insert", type: "Author", data: { name: 5 } })).rejects.toThrow("Value must be a string.");
  })

  it("will share only exposed properties", async () => {
    const { server, serve, Author } = pair({ expose: { Author: ["name"] } });

    await server.insert("people", { full_name: "Ann", hash: "secret" });

    await expect(serve({ v: 1, op: "select", type: "Author", where: [] })).resolves.toEqual([{ id: 1, name: "Ann" }]);
    await expect(serve({ v: 1, op: "select", type: "Author", where: [["hash", "LIKE", "s%"]] })).rejects.toThrow("Author has no property hash.");
    await expect(serve({ v: 1, op: "update", type: "Author", id: 1, data: { hash: "x" } })).rejects.toThrow("Author has no property hash.");
    await expect(Author.get(1)).resolves.toMatchObject({ name: "Ann" });

    await expect(serve({ v: 1, op: "insert", type: "Author", data: { name: "Ben" }, returns: true })).resolves.toEqual({ id: 2, name: "Ben" });
  })

  it("will check each request with its context", async () => {
    const check = vi.fn((request: Remote.Request, context: unknown) => {
      if (request.op == "remove")
        throw new Error(`${context} may not delete.`);

      if (request.op == "select")
        request.where.push(["views", ">", 5]);
    });

    const { server, Post } = pair({ check });

    await server.insert("articles", { author_id: 1, title: "a", views: 1 });
    await server.insert("articles", { author_id: 1, title: "b", views: 10 });

    await expect(Post.query()).resolves.toMatchObject([{ title: "b" }]);
    await expect(Post.delete(1)).rejects.toThrow("me may not delete.");
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ v: 1, op: "remove", id: 1 }), "me");
  })

  it("will not let a request write a fixed field", async () => {
    class Note extends Type {
      text = str();
      by = str({ fixed: true } as any);
    }

    const serve = Remote.handle(open(Memory.new({ Note })));

    await serve({ v: 1, op: "insert", type: "Note", data: { text: "a", by: "ann" } });

    await expect(serve({ v: 1, op: "update", type: "Note", id: 1, data: { by: "eve" } })).rejects.toThrow("by is fixed and can't be updated.");
  })

  it("will leave an existing row when asked to update nothing", async () => {
    const { server, serve } = pair();

    await server.insert("people", { full_name: "Ann" });

    await expect(serve({ v: 1, op: "insert", type: "Author", data: { id: 1, name: "Ben" }, conflict: { on: ["id"] } })).resolves.toBeUndefined();
    await expect(server.select("people", [])).resolves.toEqual([{ id: 1, full_name: "Ann" }]);
  })

  it("will keep a fixed field on upsert", async () => {
    class Note extends Type {
      text = str();
      by = str({ fixed: true } as any);
    }

    const server = open(Memory.new({ Note }));
    const serve = Remote.handle(server);

    await serve({ v: 1, op: "insert", type: "Note", data: { text: "a", by: "ann" } });
    await serve({ v: 1, op: "insert", type: "Note", data: { id: 1, text: "b", by: "eve" }, conflict: { on: ["id"], update: ["id", "text", "by"] } });

    await expect(server.select("note", [])).resolves.toEqual([{ id: 1, text: "b", by: "ann" }]);
  })

  it("will set update fields on the server", async () => {
    class Note extends Type {
      text = str();
      at = date.updated();
    }

    const server = open(Memory.new({ Note }));
    const serve = Remote.handle(server);
    const past = new Date(0);

    await serve({ v: 1, op: "insert", type: "Note", data: { text: "a", at: past } });
    await serve({ v: 1, op: "update", type: "Note", id: 1, data: { text: "b", at: past } });

    const [updated] = await server.select("note", []);

    expect(updated.at > past).toBe(true);

    await serve({ v: 1, op: "insert", type: "Note", data: { id: 1, text: "c" }, conflict: { on: ["id"], update: ["text", "at"] } });

    const [upserted] = await server.select("note", []);

    expect(upserted.text).toBe("c");
    expect(upserted.at > past).toBe(true);
  })

  it("will scope a subset", async () => {
    class Admin extends Type {
      static table = "user";
      static subset = { role: "admin" };
      name = str();
      role = str();
    }

    const server = open(Memory.new({ Admin }));
    const serve = Remote.handle(server);

    await server.insert("user", { name: "Ann", role: "user" });
    await serve({ v: 1, op: "insert", type: "Admin", data: { name: "Ben", role: "user" } });

    await expect(serve({ v: 1, op: "select", type: "Admin", where: [] })).resolves.toEqual([{ id: 2, name: "Ben", role: "admin" }]);
  })

  it("will refuse an object for a relation", async () => {
    const { server, serve } = pair({ expose: { Author: ["name"], Post: ["author", "title", "views"] } });

    await expect(serve({ v: 1, op: "insert", type: "Post", data: { title: "x", author: { name: "M", hash: "planted" } } })).rejects.toThrow('Post.author can\'t take {"name":"M","hash":"planted"}.');
    await expect(serve({ v: 1, op: "update", type: "Post", id: 1, data: { author: { name: "M" } } })).rejects.toThrow("Post.author can't take");
    await expect(serve({ v: 1, op: "select", type: "Post", where: [["author", "=", { hash: "s" }]] })).rejects.toThrow("Post.author can't take");
    await expect(serve({ v: 1, op: "select", type: "Post", where: [["author", "IN", [1, { hash: "s" }]]] })).rejects.toThrow("Post.author can't take");
    await expect(serve({ v: 1, op: "select", type: "Post", where: [["title", "=", { a: 1 }]] })).rejects.toThrow('Post.title can\'t take {"a":1}.');
    await expect(server.select("people", [])).resolves.toEqual([]);
  })

  it("will check each value in a list", async () => {
    const { server, serve } = pair();

    await server.insert("articles", { author_id: 1, title: "a", views: 1 });

    await expect(serve({ v: 1, op: "select", type: "Post", where: [["views", "IN", [1, 2]], ["title", "LIKE", "a%"]] })).resolves.toMatchObject([{ title: "a" }]);
    await expect(serve({ v: 1, op: "select", type: "Post", where: [["views", "IN", [1, "x"]]] })).rejects.toThrow("value must be a number");
  })

  it("will refuse oversized requests", async () => {
    const { serve } = pair();
    const many = Array.from({ length: 101 }, () => ["views", ">", 0]);

    await expect(serve({ v: 1, op: "select", type: "Post", where: many })).rejects.toThrow("Malformed request.");
    await expect(serve({ v: 1, op: "select", type: "Post", where: [["views", "IN", Array.from({ length: 1001 }, (_, i) => i)]] })).rejects.toThrow("Malformed request.");
  })

  it("will refuse a value missing or of the wrong kind", async () => {
    const { serve } = pair();

    await expect(serve({ v: 1, op: "select", type: "Post", where: [["title", "="]] })).rejects.toThrow("Malformed request.");
    await expect(serve({ v: 1, op: "select", type: "Post", where: [["title", "LIKE", 5]] })).rejects.toThrow("Malformed request.");
    await expect(serve({ v: 1, op: "update", type: "Post", data: {} })).rejects.toThrow("Malformed request.");
    await expect(serve({ v: 1, op: "remove", type: "Post" })).rejects.toThrow("Malformed request.");
    await expect(serve({ v: 1, op: "insert", type: "Post", data: {}, conflict: { on: [] } })).rejects.toThrow("Malformed request.");
  })

  it("will refuse an update to a key", async () => {
    const { serve } = pair();

    await expect(serve({ v: 1, op: "update", type: "Post", id: 1, data: { id: 99 } })).rejects.toThrow("Post.id is part of its key and can't be updated.");
  })

  it("will send a composite key with a relation part", async () => {
    const build = () => {
      class User extends Type {
        name = str();
      }

      class Member extends Type {
        id = key(() => [this.user, this.role]);
        user = one(User);
        role = str();
        note = str(null);
      }

      return { User, Member };
    };

    const server = build();
    const client = build();
    const host = open(Memory.new(server));

    Remote.new(client, Remote.handle(host));

    const ann = await client.User.insert({ name: "Ann" });

    await client.Member.insert({ user: ann.id, role: "owner" });

    const member = (await client.Member.get([ann.id, "owner"] as any))!;

    await expect(client.Member.query(undefined, 1)).resolves.toHaveLength(1);
    await member.set({ note: "n" });
    await expect(server.Member.query()).resolves.toMatchObject([{ note: "n" }]);

    await member.delete();
    await expect(server.Member.query()).resolves.toEqual([]);
  })

  it("will scope writes by id to a subset", async () => {
    class Person extends Type {
      static table = "user";
      static subset = { role: "user" };
      name = str();
      role = str();
    }

    const server = open(Memory.new({ Person }));
    const serve = Remote.handle(server);

    await server.insert("user", { name: "Root", role: "admin" });
    await server.insert("user", { name: "Ann", role: "user" });

    await serve({ v: 1, op: "update", type: "Person", id: 1, data: { name: "pwned" } });
    await serve({ v: 1, op: "remove", type: "Person", id: 1 });
    await expect(serve({ v: 1, op: "update", type: "Person", id: 2, data: { role: "admin" } })).rejects.toThrow("Person.role is fixed by its subset.");
    await serve({ v: 1, op: "update", type: "Person", id: 2, data: { name: "Anne" } });

    await expect(server.select("user", [])).resolves.toEqual([
      { id: 1, name: "Root", role: "admin" },
      { id: 2, name: "Anne", role: "user" }
    ]);
  })

  it("will stamp inserts and upserts on the server", async () => {
    class Note extends Type {
      email = str();
      text = str();
      made = date.created();
      at = date.updated();
    }

    const server = open(Memory.new({ Note }));
    const serve = Remote.handle(server);
    const past = new Date(0);
    const future = new Date(4102444800000);

    await serve({ v: 1, op: "insert", type: "Note", data: { email: "a", text: "a", made: past, at: future } });

    const [inserted] = await server.select("note", []);

    expect(inserted.made > past && inserted.made < future).toBe(true);
    expect(inserted.at < future).toBe(true);

    await server.update("note", 1, { at: past });
    await serve({ v: 1, op: "insert", type: "Note", data: { email: "a", text: "b" }, conflict: { on: ["email"], update: ["text"] } });

    const [upserted] = await server.select("note", []);

    expect(upserted.text).toBe("b");
    expect(upserted.at > past).toBe(true);
  })

  it("will hide a failure past validation", async () => {
    const { server, serve } = pair();

    (server.using.values().next().value as typeof Type).on({
      delete(){
        throw new Error("table people is locked");
      }
    });

    await server.insert("people", { full_name: "Ann" });

    const error = await serve({ v: 1, op: "remove", type: "Author", id: 1 }).catch(e => e) as Error & { cause: Error };

    expect(error.message).toBe("Request failed.");
    expect(error.cause.message).toBe("table people is locked");
  })

  it("will serve only classes named in expose", async () => {
    const { serve } = pair({ expose: { Author: ["name"] } });

    await expect(serve({ v: 1, op: "select", type: "Post", where: [] })).rejects.toThrow("Type Post is not served by this connection.");
    expect(() => Remote.handle(Memory.new(), { expose: { User: [] } })).toThrow("Type User in expose is not served by this connection.");
  })

  it("will share key parts under expose", async () => {
    class Tag extends Type {
      id = key(() => [this.post, this.name]);
      post = num();
      name = str();
      note = str(null);
    }

    const server = open(Memory.new({ Tag }));
    const check = vi.fn();
    const serve = Remote.handle(server, { expose: { Tag: ["note"] }, check });

    await server.insert("tag", { post: 1, name: "a", note: "n" });

    await expect(serve({ v: 1, op: "select", type: "Tag", where: [["post", "=", 1]] })).resolves.toEqual([{ post: 1, name: "a", note: "n" }]);
    await serve({ v: 1, op: "remove", type: "Tag", id: { name: "a", post: 1 } });

    expect(check).toHaveBeenLastCalledWith(expect.objectContaining({ id: { name: "a", post: 1 } }), undefined);
  })

  it("will refuse an upsert taking over a row outside its subset", async () => {
    class Pub extends Type {
      static table = "doc";
      static subset = { status: "pub" };
      title = str();
      status = str();
    }

    const server = open(Memory.new({ Pub }));
    const serve = Remote.handle(server);

    await server.insert("doc", { title: "secret", status: "draft" });
    await server.insert("doc", { title: "open", status: "pub" });

    const takeover = { v: 1, op: "insert", type: "Pub", data: { id: 1, title: "hacked" }, returns: true, conflict: { on: ["id"], update: ["title", "status"] } };
    const error = await serve(takeover).catch(e => e) as Error & { cause: Error };

    expect(error).toMatchObject({ code: "invalid", message: "Pub can't take a row outside its subset." });

    await serve({ v: 1, op: "insert", type: "Pub", data: { id: 2, title: "edited" }, conflict: { on: ["id"], update: ["title", "status"] } });
    await serve({ v: 1, op: "insert", type: "Pub", data: { id: 3, title: "new" }, conflict: { on: ["id"], update: ["title"] } });

    await expect(server.select("doc", [])).resolves.toEqual([
      { id: 1, title: "secret", status: "draft" },
      { id: 2, title: "edited", status: "pub" },
      { id: 3, title: "new", status: "pub" }
    ]);
  })

  it("will let a client fill fields it can't see", async () => {
    const build = () => {
      class User extends Type {
        name = str();
        role = str({ fallback: "user" });
        made = date.created();
        at = date.updated();
      }

      return { User };
    };

    const server = build();
    const client = build();
    const host = open(Memory.new(server));

    Remote.new(client, Remote.handle(host, { expose: { User: ["name"] } }));

    await client.User.insert({ name: "Ann" });
    await client.User.insert({ id: 1, name: "Anne" }, { conflict: "replace" });
    await client.User.update(1, { name: "Ann" });

    const ann = await client.User.get(1);

    await ann.set({ name: "A" });
    await expect(client.User.query(undefined, 5)).resolves.toMatchObject([{ id: 1, name: "A" }]);
    await expect(server.User.query()).resolves.toMatchObject([{ name: "A", role: "user" }]);

    const serve = Remote.handle(host, { expose: { User: ["name"] } });

    await expect(serve({ v: 1, op: "update", type: "User", id: 1, data: { name: "x", role: "admin" } })).resolves.toBeUndefined();
    await expect(server.User.query()).resolves.toMatchObject([{ name: "x", role: "user" }]);
    await expect(serve({ v: 1, op: "select", type: "User", where: [["role", "=", "user"]] })).rejects.toThrow("User has no property role.");
    await expect(serve({ v: 1, op: "select", type: "User", where: [["role", "asc"]] })).rejects.toThrow("User has no property role.");
  })

  it("will keep a client's value unless the server owns the clock", async () => {
    let n = 0;

    class Task extends Type {
      by = str({ update: "sys" });
      kind = str({ fixed: true, fallback: "note" } as any);
      seen = num({ update: () => ++n } as any);
    }

    const server = open(Memory.new({ Task }));
    const serve = Remote.handle(server);

    await serve({ v: 1, op: "insert", type: "Task", data: { by: "me", kind: "task", seen: 0 } });
    await expect(server.select("task", [])).resolves.toMatchObject([{ by: "me", kind: "task" }]);

    n = 0;
    await serve({ v: 1, op: "update", type: "Task", id: 1, data: { by: "you" } });

    expect(n).toBe(1);
    await expect(server.select("task", [])).resolves.toMatchObject([{ by: "sys", seen: 1 }]);
  })

  it("will check each part of a composite id", async () => {
    class User extends Type {
      secret = str();
    }

    class Member extends Type {
      static subset = { live: true };
      id = key(() => [this.user, this.slug]);
      user = one(User);
      slug = str();
      live = bool();
    }

    const serve = Remote.handle(open(Memory.new({ User, Member })));

    await expect(serve({ v: 1, op: "remove", type: "Member", id: { user: { secret: "s" }, slug: "a" } })).rejects.toThrow("Member.user can't take {\"secret\":\"s\"}.");
    await expect(serve({ v: 1, op: "remove", type: "Member", id: { user: [1], slug: "a" } })).rejects.toThrow("Member.user can't take [1].");
  })

  it("will refuse a constraint check adds on an unknown property", async () => {
    const { serve } = pair({
      check(request){
        if (request.op == "select")
          request.where.push(["owner", "IS NULL"]);
      }
    });

    const error = await serve({ v: 1, op: "select", type: "Post", where: [] }).catch(e => e) as Remote.Error;

    expect(error).toMatchObject({ code: "failed", message: "Request failed." });
    expect((error.cause as Error).message).toBe("check added a condition on Post.owner, which it does not have.");
  })

  it("will describe a value it can't serialize", async () => {
    const { serve } = pair();

    await expect(serve({ v: 1, op: "insert", type: "Author", data: { name: 10n } })).rejects.toThrow("Author.name can't take 10.");
  })

  it("will refuse with a code", async () => {
    const { serve } = pair({ expose: { Author: ["name"], Post: ["author", "title", "views"] } });
    const code = (request: unknown) => serve(request).catch((e: Remote.Error) => [e instanceof Remote.Error, e.code]);

    expect(await code({ v: 2, op: "select", type: "Post", where: [] })).toEqual([true, "version"]);
    expect(await code({ op: "select", type: "Post", where: [] })).toEqual([true, "version"]);
    expect(await code({ v: 1, op: "drop", type: "Post" })).toEqual([true, "malformed"]);
    expect(await code({ v: 1, op: "select", type: "User", where: [] })).toEqual([true, "unknown"]);
    expect(await code({ v: 1, op: "select", type: "Author", where: [["hash", "=", "x"]] })).toEqual([true, "unknown"]);
    expect(await code({ v: 1, op: "insert", type: "Author", data: { name: 5 } })).toEqual([true, "invalid"]);
    expect(await code({ v: 1, op: "select", type: "Post", where: [["views", "=", "x"]] })).toEqual([true, "invalid"]);
  })
})

describe("rules", () => {
  function notes(){
    class Note extends Type {
      owner = num();
      text = str();
    }

    const db = Memory.new({ Note });
    const serve = Remote.handle(db);
    const all = () => db.select("note", []);

    return { db, serve, all, Note };
  }

  const mine = { owner: 1 };

  it("will not serve a class without a rule", async () => {
    const { serve, Note } = notes();

    Note.on({ delete(){} });

    await expect(serve({ v: 1, op: "select", type: "Note", where: [] })).rejects.toMatchObject({ code: "unknown", message: "Type Note is not served by this connection." });
  })

  it("will refuse an operation no rule covers", async () => {
    const { serve, Note } = notes();
    const stop = Note.on({ read: () => true });

    await expect(serve({ v: 1, op: "select", type: "Note", where: [] })).resolves.toEqual([]);
    await expect(serve({ v: 1, op: "insert", type: "Note", data: { owner: 1, text: "a" } })).rejects.toMatchObject({ code: "denied", message: "Note can't take an insert." });
    await expect(serve({ v: 1, op: "update", type: "Note", id: 1, data: { text: "b" } })).rejects.toThrow("Note can't take an update.");
    await expect(serve({ v: 1, op: "remove", type: "Note", id: 1 })).rejects.toThrow("Note can't take a delete.");

    expect(stop()).toBe(true);
    expect(stop()).toBe(false);
    Note.on({ write: () => true });

    await expect(serve({ v: 1, op: "select", type: "Note", where: [] })).rejects.toMatchObject({ code: "denied", message: "Note can't be read." });
  })

  it("will need every rule to pass", async () => {
    const { serve, Note } = notes();

    Note.on({ read: () => true, write: () => true });
    Note.on({ read: () => false });

    await expect(serve({ v: 1, op: "select", type: "Note", where: [] })).rejects.toThrow("Note can't be read.");
    await expect(serve({ v: 1, op: "insert", type: "Note", data: { owner: 1, text: "a" } })).resolves.toBeUndefined();
  })

  it("will scope reads by a filter", async () => {
    const { db, serve, Note } = notes();

    await db.insert("note", { owner: 1, text: "a" });
    await db.insert("note", { owner: 2, text: "b" });
    Note.on({ read: () => mine });

    await expect(serve({ v: 1, op: "select", type: "Note", where: [] })).resolves.toEqual([{ id: 1, owner: 1, text: "a" }]);
    await expect(serve({ v: 1, op: "select", type: "Note", where: [["owner", "=", 2]] })).resolves.toEqual([]);
  })

  it("will call a rule for each request with its operation", async () => {
    const { serve, Note } = notes();
    const read = vi.fn(() => true);
    const write = vi.fn((_op: string) => true);

    Note.on({ read, write });

    await serve({ v: 1, op: "insert", type: "Note", data: { owner: 1, text: "a" } });
    await serve({ v: 1, op: "update", type: "Note", id: 1, data: { text: "b" } });
    await serve({ v: 1, op: "select", type: "Note", where: [] });
    await serve({ v: 1, op: "remove", type: "Note", id: 1 });

    expect(read).toHaveBeenCalledTimes(1);
    expect(write.mock.calls).toEqual([["insert"], ["update"], ["delete"]]);
  })

  it("will scope writes by a filter", async () => {
    const { db, serve, all, Note } = notes();

    await db.insert("note", { owner: 2, text: "theirs" });
    Note.on({ write: () => mine });

    await serve({ v: 1, op: "insert", type: "Note", data: { owner: 1, text: "mine" } });
    await serve({ v: 1, op: "update", type: "Note", id: 1, data: { text: "x" } });
    await serve({ v: 1, op: "update", type: "Note", id: 2, data: { owner: 1, text: "y" } });
    await serve({ v: 1, op: "remove", type: "Note", id: 1 });

    await expect(all()).resolves.toEqual([{ id: 1, owner: 2, text: "theirs" }, { id: 2, owner: 1, text: "y" }]);
    await expect(serve({ v: 1, op: "update", type: "Note", id: 2, data: { owner: 2 } })).rejects.toMatchObject({ code: "denied", message: "Note.owner is fixed by its rule." });
  })

  it("will not fill an insert from its rule", async () => {
    const { serve, all, Note } = notes();
    const insert = (data: {}) => serve({ v: 1, op: "insert", type: "Note", data });

    Note.on({ write: () => mine });

    await insert({ owner: 1, text: "x" });
    await expect(insert({ owner: 2, text: "x" })).rejects.toMatchObject({ code: "denied", message: "Note can't take a row outside its rule." });
    await expect(insert({ text: "x" })).rejects.toMatchObject({ code: "invalid", message: "Missing required field: owner" });
    await expect(all()).resolves.toEqual([{ id: 1, owner: 1, text: "x" }]);
  })

  it("will check the row an insert would write against a filter", async () => {
    class Note extends Type {
      level = num({ fallback: 1 });
      at = date();
    }

    const db = Memory.new({ Note });
    const serve = Remote.handle(db);
    const insert = (data: {}) => serve({ v: 1, op: "insert", type: "Note", data });

    Note.on({ write: () => ({ level: [notEqual(5), isIn([1, 2])], at: [greaterThan(new Date("2020-01-01")), notNull()] }) });

    await insert({ at: "2025-01-01T00:00:00.000Z" });

    await expect(insert({ at: "2025-01-01T00:00:00.000Z", level: 5 })).rejects.toMatchObject({ code: "denied", message: "Note can't take a row outside its rule." });
    await expect(insert({ at: new Date("2019-01-01") })).rejects.toThrow("Note can't take a row outside its rule.");
    await expect(db.select("note", [])).resolves.toMatchObject([{ id: 1, level: 1 }]);
  })

  it("will pass through what a rule throws", async () => {
    const { serve, Note } = notes();
    const denied = new Error("Sign in first.");

    Note.on({ read: () => { throw denied } });

    await expect(serve({ v: 1, op: "select", type: "Note", where: [] })).rejects.toBe(denied);
  })

  it("will refuse a filter holding an undefined value", async () => {
    const { db, serve, all, Note } = notes();
    const session: { user?: number } = {};

    await db.insert("note", { owner: 2, text: "theirs" });
    Note.on({ read: () => ({ owner: session.user }), write: () => ({ owner: [equal(session.user)] }) });

    await expect(serve({ v: 1, op: "select", type: "Note", where: [] })).rejects.toThrow("Note can't be read.");
    await expect(serve({ v: 1, op: "remove", type: "Note", id: 1 })).rejects.toThrow("Note can't take a delete.");
    await expect(all()).resolves.toHaveLength(1);
  })

  it("will refuse an insert its rules or subset contradict", async () => {
    class Note extends Type {
      static subset = { kind: "a" };
      kind = str();
      owner = num();
    }

    const serve = Remote.handle(Memory.new({ Note }));
    const insert = () => serve({ v: 1, op: "insert", type: "Note", data: { owner: 1 } });
    const stop = Note.on({ write: () => ({ kind: "b", owner: 1 }) });

    await expect(insert()).rejects.toThrow("Note can't take a row outside its rule.");

    stop();
    Note.on({ write: () => ({ owner: 1 }) });
    Note.on({ write: () => ({ owner: 2 }) });

    await expect(insert()).rejects.toThrow("Note can't take a row outside its rule.");
  })

  it("will not match a relation by an object without an id", async () => {
    class User extends Type {
      email = str();
    }

    class Post extends Type {
      author = one(User);
    }

    const db = Memory.new({ User, Post });
    const serve = Remote.handle(db);

    await db.insert("user", { email: "them" });
    await db.insert("post", { author: 1 });

    const loose = () => ({ author: { id: null } }) as {};

    Post.on({ read: loose, write: loose });

    for (const request of [
      { v: 1, op: "select", type: "Post", where: [] },
      { v: 1, op: "insert", type: "Post", data: {} },
      { v: 1, op: "update", type: "Post", id: 1, data: {} },
      { v: 1, op: "remove", type: "Post", id: 1 }
    ]) {
      const error = await serve(request).catch(e => e) as Error & { cause: Error };

      expect(error).toMatchObject({ code: "failed" });
      expect(error.cause.message).toBe("A rule for Post can't match author by an object without an id - give an entity or an id.");
    }

    await expect(db.select("post", [])).resolves.toHaveLength(1);
  })

  it("will return an inserted row its caller can't read", async () => {
    const { serve, Note } = notes();

    Note.on({ read: () => false, write: () => mine });

    await expect(serve({ v: 1, op: "insert", type: "Note", data: { owner: 1, text: "x" }, returns: true })).resolves.toEqual({ id: 1, owner: 1, text: "x" });
  })

  it("will refuse a rule's empty filter", async () => {
    const { db, serve, Note } = notes();
    const empty = () => ({ text: asc() });

    await db.insert("note", { id: 1, owner: 1, text: "a" });
    Note.on({ read: () => mine });
    Note.on({ read: () => ({}), write: op => op == "update" ? empty() : true });

    await expect(serve({ v: 1, op: "select", type: "Note", where: [] })).rejects.toMatchObject({ code: "denied", message: "Note can't be read." });
    await expect(serve({ v: 1, op: "update", type: "Note", id: 1, data: { text: "b" } })).rejects.toMatchObject({ code: "denied" });
    await expect(serve({ v: 1, op: "insert", type: "Note", data: { id: 2, owner: 1, text: "c" }, conflict: { on: ["id"] }, returns: true })).resolves.toBeUndefined();
    await expect(db.select("note", [])).resolves.toHaveLength(2);
  })

  it("will ignore an order in a rule", async () => {
    const { db, serve, Note } = notes();

    await db.insert("note", { owner: 1, text: "a" });
    Note.on({ read: () => ({ owner: 1, text: asc() }), write: () => ({ owner: 1, text: asc() }) });

    await expect(serve({ v: 1, op: "select", type: "Note", where: [] })).resolves.toHaveLength(1);
    await serve({ v: 1, op: "insert", type: "Note", data: { owner: 1, text: "b" } });
    await expect(db.select("note", [])).resolves.toHaveLength(2);
  })

  it("will refuse an upsert taking over a row outside its rule", async () => {
    const { db, serve, all, Note } = notes();

    await db.insert("note", { owner: 2, text: "theirs" });
    Note.on({ write: () => mine });

    await expect(serve({ v: 1, op: "insert", type: "Note", data: { id: 1, owner: 1, text: "x" }, conflict: { on: ["id"], update: ["text"] } })).rejects.toThrow("Note can't take a row outside its rule.");
    await expect(all()).resolves.toEqual([{ id: 1, owner: 2, text: "theirs" }]);
  })

  it("will hold the row an upsert reaches to the rule", async () => {
    class Page extends Type {
      id = key(() => [this.owner, this.slug]);
      owner = num();
      slug = str();
      title = str();
      locked = bool();
    }

    const db = Memory.new({ Page });
    const serve = Remote.handle(db);

    await db.insert("page", { owner: 1, slug: "a", title: "kept", locked: true });
    Page.on({ write: () => ({ owner: 1, locked: notEqual(true) }) });

    await expect(serve({ v: 1, op: "insert", type: "Page", data: { owner: 1, slug: "a", title: "x", locked: false }, conflict: { on: ["owner", "slug"], update: ["title"] } })).rejects.toThrow("Page can't take a row outside its rule.");
    await expect(db.select("page", [])).resolves.toMatchObject([{ title: "kept" }]);
  })

  it("will hold an upsert's update to the update rule", async () => {
    const { db, serve, all, Note } = notes();
    const upsert = (id: number, update = ["text"], owner = 1) => serve({ v: 1, op: "insert", type: "Note", data: { id, owner, text: "new" }, conflict: { on: ["id"], update } });

    await db.insert("note", { owner: 1, text: "mine" });
    await db.insert("note", { owner: 2, text: "theirs" });

    const stop = Note.on({ write: op => op == "insert" });

    await expect(upsert(1)).rejects.toThrow("Note can't take an update.");
    await serve({ v: 1, op: "insert", type: "Note", data: { id: 1, owner: 1, text: "new" }, conflict: { on: ["id"] } });

    stop();
    Note.on({ write: op => op == "insert" || mine });

    await expect(upsert(2)).rejects.toThrow("Note can't take a row outside its rule.");
    await expect(upsert(1, ["text", "owner"], 2)).rejects.toMatchObject({ code: "denied", message: "Note.owner is fixed by its rule." });
    await upsert(1, ["text", "owner"]);

    await expect(all()).resolves.toEqual([{ id: 1, owner: 1, text: "new" }, { id: 2, owner: 2, text: "theirs" }]);
  })

  it("will check an upsert against every row its keys reach", async () => {
    class Page extends Type {
      owner = num();
      slug = str({ fallback: "home" });
      alias = str(null);
      text = str();
    }

    const db = Memory.new({ Page });
    const serve = Remote.handle(db);
    const upsert = (data: {}, on: string) => serve({ v: 1, op: "insert", type: "Page", data: { owner: 1, ...data }, conflict: { on: [on], update: ["text"] } });

    await db.insert("page", { owner: 2, slug: "home", text: "theirs" });
    Page.on({ write: () => ({ owner: 1 }) });

    await expect(upsert({ text: "x" }, "slug")).rejects.toThrow("Page can't take a row outside its rule.");

    await upsert({ text: "mine", slug: "b", alias: null }, "alias");
    await upsert({ text: "mine", slug: "c" }, "alias");

    await expect(upsert({ text: "x" }, "text")).resolves.toBeUndefined();
    await expect(upsert({ text: "theirs" }, "text")).rejects.toThrow("Page can't take a row outside its rule.");

    await db.insert("page", { owner: 2, slug: "d", text: "mine" });

    await expect(upsert({ text: "mine" }, "text")).rejects.toThrow("Page can't take a row outside its rule.");
    await expect(db.select("page", [])).resolves.toMatchObject([{ text: "theirs" }, { slug: "b" }, { slug: "c" }, { slug: "home", owner: 1 }, { slug: "d" }]);
  })

  it("will compare dates and relations by value", async () => {
    class User extends Type {
      name = str();
    }

    class Post extends Type {
      static subset = { day: new Date("2020-01-01") };
      day = date();
      author = one(User);
      editor = one(User, null);
    }

    const db = Memory.new({ User, Post });
    const serve = Remote.handle(db);
    const [ann, bob] = await Promise.all([User.new({ name: "Ann" }), User.new({ name: "Bob" })]);
    const insert = (editor?: unknown) => serve({ v: 1, op: "insert", type: "Post", data: { author: ann.id, editor } });
    const hooked = vi.fn();

    Post.on({ write: () => ({ day: new Date("2020-01-01"), author: ann }), insert: hooked });
    Post.on({ write: () => ({ author: ann.id, editor: [notEqual(bob), isIn([ann, null])] }) });

    await insert(ann.id);

    expect(hooked).toHaveBeenCalledTimes(1);
    await expect(insert(bob.id)).rejects.toThrow("Post can't take a row outside its rule.");

    const stop = Post.on({ write: () => ({ author: { id: undefined, name: "Cy" } }) });

    await expect(insert(ann.id)).rejects.toMatchObject({ code: "failed" });

    stop();
    Post.on({ write: () => ({ editor: notEqual({ name: "Bob" } as never) }) });

    await expect(insert(ann.id)).rejects.toMatchObject({ code: "failed" });
    await expect(db.select("user", [])).resolves.toHaveLength(2);
  })

  it("will fail a rule that is not a filter", async () => {
    const { serve, Note } = notes();

    Note.on({ read: () => new Date() as never, write: (() => () => {}) as never });

    for (const request of [{ op: "select", where: [] }, { op: "remove", id: 1 }])
      await expect(serve({ v: 1, type: "Note", ...request })).rejects.toMatchObject({ code: "failed" });

    const error = await serve({ v: 1, op: "remove", type: "Note", id: 1 }).catch(e => e) as Error & { cause: Error };

    expect(error.cause.message).toBe("A rule for Note returned () => {} - return true, false or a filter.");
  })

  it("will return an upsert's row only where it can be read", async () => {
    const { db, serve, Note } = notes();
    const upsert = (id: number) => serve({ v: 1, op: "insert", type: "Note", data: { id, owner: 1, text: "new" }, returns: true, conflict: { on: ["id"], update: ["text"] } });

    await db.insert("note", { owner: 1, text: "a" });
    await db.insert("note", { owner: 2, text: "b" });

    Note.on({ write: () => true });

    await expect(upsert(1)).resolves.toBeUndefined();

    const stop = Note.on({ read: () => ({ text: "old" }) });

    await expect(upsert(2)).resolves.toBeUndefined();

    stop();
    Note.on({ read: () => ({ owner: 1 }) });

    await expect(upsert(2)).resolves.toBeUndefined();
    await expect(upsert(3)).resolves.toEqual({ id: 3, owner: 1, text: "new" });
    await expect(serve({ v: 1, op: "insert", type: "Note", data: { owner: 1, text: "d" }, returns: true, conflict: { on: ["id"] } })).resolves.toEqual({ id: 4, owner: 1, text: "d" });

    const denied = new Error("Sign in first.");

    Note.on({ read: () => { throw denied } });

    await expect(upsert(5)).rejects.toBe(denied);
    await expect(db.select("note", [])).resolves.toHaveLength(4);
  })

  it("will combine filters, a parent's included", async () => {
    class Note extends Type {
      owner = num();
      text = str();
    }

    class Draft extends Note {
      static table = "draft";
      stage = num();
    }

    const db = Memory.new({ Note, Draft });
    const serve = Remote.handle(db);

    await db.insert("draft", { owner: 1, text: "a", stage: 1 });
    await db.insert("draft", { owner: 1, text: "b", stage: 2 });
    await db.insert("draft", { owner: 2, text: "c", stage: 1 });
    Note.on({ read: () => mine });
    Draft.on({ read: () => ({ stage: 1, id: asc() }) });

    await expect(serve({ v: 1, op: "select", type: "Draft", where: [] })).resolves.toEqual([{ id: 1, owner: 1, text: "a", stage: 1 }]);
    await expect(serve({ v: 1, op: "select", type: "Note", where: [] })).resolves.toEqual([]);
  })

  it("will fail a request whose rule is not a filter", async () => {
    const { serve, Note } = notes();
    const cause = (rule: unknown) => {
      const stop = Note.on({ read: () => rule as true });

      return serve({ v: 1, op: "select", type: "Note", where: [] }).catch((error: Remote.Error) => {
        stop();
        return [error.code, (error.cause as Error).message];
      });
    };

    expect(await cause(Promise.resolve(true))).toEqual(["failed", "A rule for Note returned a promise - return true, false or a filter."]);
    expect(await cause(1)).toEqual(["failed", "A rule for Note returned 1 - return true, false or a filter."]);
    expect(await cause({ author: 1 })).toEqual(["failed", "A rule for Note names author, which it does not have."]);
  })
})
