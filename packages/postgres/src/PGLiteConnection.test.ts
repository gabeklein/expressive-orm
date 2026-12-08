import { afterEach, describe, expect, it, test, vi } from 'vitest';

import { PGlite } from '@electric-sql/pglite';

import { asc, bool, date, desc, greaterThan, index, isIn, lessThan, now, isLike, isNull, json, key, notIn, notNull, num, one, orNull, Query, str, Type, uuid } from '@expressive/orm';
import type { Connection } from '@expressive/sql';

import { PGLiteConnection } from './PGLiteConnection';

const isWatchMode = process.env.VITEST_MODE === 'WATCH';

const shared = new PGlite();
let current: TestConnection | undefined;

afterEach(async () => current?.close());

class TestConnection extends PGLiteConnection {
  constructor(using: Connection.Types){
    super(using, shared);
    current = this;
  }

  async close(): Promise<void> {
    this.set(null);
    await this._unlisten;
    await shared.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  }
}

describe("raw", () => {
  it("will bind values as numbered parameters", async () => {
    class Post extends Type {
      author = str();
    }

    const { run, get, sql, all, any, list } = (await TestConnection.new([Post])).raw;

    expect(await run`INSERT INTO post (author) VALUES (${"ann"}), (${"bob"})`).toBe(2);

    const query = get`
      SELECT author FROM post
      WHERE ${all(sql`author <> ${"zed"}`, any(sql`author IN ${list(["bob", "cat"])}`))}`;

    expect(await query).toEqual([{ author: "bob" }]);
    expect(String(query).replace(/\s+/g, " ")).toContain("( author <> $1 AND (author IN ($2, $3)) )");
    expect(await get`SELECT author FROM post WHERE ${all()} AND author NOT IN ${list([])} AND NOT ${any()}`).toHaveLength(2);
  })
})

describe("raw table, select and returning", () => {
  it("will select and return decoded rows", async () => {
    class Author extends Type {
      name = str();
    }

    class Article extends Type {
      title = str();
      author = one(Author);
      published = date(orNull);
    }

    const db = await TestConnection.new([Author, Article]);
    const { table, select, returning } = db.raw;
    const ann = await Author.new({ name: "Ann" });

    await Article.new({ title: "One", author: ann, published: new Date("2026-01-02T03:04:05.000Z") });

    const article = table(Article);
    const author = table(Author);
    const query = select({ title: article.title, published: article.published, writer: author.name });

    expect(await query`
      FROM ${article}
      JOIN ${author} ON ${article.author} = ${author.id}
      WHERE ${article.title} = ${"One"}`
    ).toEqual([
      { title: "One", published: new Date("2026-01-02T03:04:05.000Z"), writer: "Ann" }
    ]);

    const update = returning({ title: article.title, published: article.published });

    expect(await update`
      UPDATE ${article}
      SET title = ${"Uno"}
      WHERE ${article.title} = ${"One"}`
    ).toEqual([{ title: "Uno", published: new Date("2026-01-02T03:04:05.000Z") }]);
    expect(String(update`DELETE FROM ${article}`).replace(/\s+/g, " ")).toContain('RETURNING "a"."title" AS "title"');
  })
})

describe("session", () => {
  it("will hold statements outside a session for a transaction on its own PGlite", async () => {
    class Item extends Type {
      name = str();
    }

    const lite = new PGlite();
    const db = await PGLiteConnection.new([Item], lite);
    const log: string[] = [];
    const exec = lite.exec.bind(lite);
    const query = lite.query.bind(lite);
    let release!: () => void;
    const held = new Promise<void>(resolve => release = resolve);
    let entered!: () => void;
    const inside = new Promise<void>(resolve => entered = resolve);

    vi.spyOn(lite, "exec").mockImplementation(async (sql, ...rest) => {
      log.push(sql);
      return exec(sql, ...rest);
    });

    vi.spyOn(lite, "query").mockImplementation(async (sql, ...rest) => {
      log.push(sql);
      return query(sql, ...rest) as never;
    });

    const transaction = db.session(() => db.transaction(async () => {
      entered();
      await held;
    }), lite);

    await inside;

    const outside = db.prepare('SELECT 1').all();

    await new Promise(res => setTimeout(res, 20));
    release();
    await Promise.all([transaction, outside]);

    expect(log).toEqual(["BEGIN", "COMMIT", "SELECT 1"]);

    await db.close();
    await lite.close();
  })

  it("will join a transaction another connection opened on the same PGlite", async () => {
    class A extends Type {
      name = str();
    }

    class B extends Type {
      name = str();
    }

    const lite = new PGlite();
    const a = await PGLiteConnection.new([A], lite);
    const b = await PGLiteConnection.new([B], lite);

    await expect(a.transaction(async () => {
      await A.new({ name: "a" });
      await B.new({ name: "b" });
      throw new Error("nope");
    })).rejects.toThrow("nope");

    expect(await A.count()).toBe(0);
    expect(await B.count()).toBe(0);

    await a.close();
    await b.close();
    await lite.close();
  })

  it("will rejoin its own PGlite's transaction from a nested session on it", async () => {
    class Item extends Type {
      name = str();
    }

    const lite = new PGlite();
    const other = new PGlite();
    const db = await PGLiteConnection.new([Item], lite);

    await other.exec(db.schema);

    await expect(db.transaction(async () => {
      const outer = db._journal();

      await db.session(() => db.session(async () => {
        expect(db._journal()).toBe(outer);
        await Item.insert({ name: "inner" });
      }, lite), other);

      throw new Error("nope");
    })).rejects.toThrow("nope");

    expect(await Item.count()).toBe(0);

    await db.close();
    await lite.close();
    await other.close();
  })

  it("will refuse a session client that isn't a PGlite", async () => {
    class User extends Type {
      name = str();
    }

    const db = PGLiteConnection.new([User], shared);
    const fn = vi.fn();

    await expect(db.session(fn, { query(){} })).rejects.toThrow("PGLiteConnection runs a session on a PGlite - this has no query() and exec().");
    await expect(db.session(fn, {})).rejects.toThrow("PGLiteConnection runs a session on a PGlite");
    expect(fn).not.toHaveBeenCalled();

    await db.close();
  })

  it("will refuse to sync inside a session with a client", async () => {
    class User extends Type {
      name = str();
    }

    const db = PGLiteConnection.new([User], shared);
    const other = new PGlite();

    await expect(db.session(() => db.sync(), other)).rejects.toThrow("PGLiteConnection can't sync inside a session - sync outside one, or from a deploy step.");
    await expect(db.session(async () => { await db }, other)).rejects.toThrow("PGLiteConnection can't sync inside a session - await it outside one, or sync from a deploy step.");

    await db.close();
    await other.close();
    await shared.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  })

  it("will refuse to sync inside a transaction on its PGlite", async () => {
    class A extends Type {
      name = str();
    }

    class B extends Type {
      name = str();
    }

    const a = await TestConnection.new([A]);
    const b = PGLiteConnection.new([B], shared);

    await expect(a.transaction(() => b.sync())).rejects.toThrow("PGLiteConnection can't sync inside a transaction - sync before one, or from a deploy step.");
    await expect(a.transaction(async () => { await b })).rejects.toThrow("PGLiteConnection can't sync inside a transaction - await it before one, or sync from a deploy step.");
    expect(b.ready).toBe(false);

    await b;

    expect(await B.count()).toBe(0);

    await b.close();
    await a.close();
  })

  it("will refuse to wait inside a transaction for a sync started outside", async () => {
    class A extends Type {
      name = str();
    }

    class B extends Type {
      name = str();
    }

    const a = await TestConnection.new([A]);
    const b = PGLiteConnection.new([B], shared);
    let enter!: () => void;
    let proceed!: () => void;
    const entered = new Promise<void>(res => enter = res);
    const gate = new Promise<void>(res => proceed = res);

    const transaction = a.transaction(async () => {
      enter();
      await gate;
      await b;
    });

    await entered;

    const outside = Promise.resolve(b);

    await new Promise(res => setTimeout(res));
    proceed();

    await expect(transaction).rejects.toThrow("PGLiteConnection can't sync inside a transaction - await it before one, or sync from a deploy step.");
    await outside;

    expect(b.ready).toBe(true);
    expect(await B.count()).toBe(0);

    await b.close();
    await a.close();
  })

  it("will refuse to wait for a sync started outside from a session on another PGlite inside a transaction", async () => {
    class A extends Type {
      name = str();
    }

    class B extends Type {
      name = str();
    }

    const a = await TestConnection.new([A]);
    const b = PGLiteConnection.new([B], shared);
    const other = new PGlite();
    let enter!: () => void;
    let proceed!: () => void;
    const entered = new Promise<void>(res => enter = res);
    const gate = new Promise<void>(res => proceed = res);

    const transaction = a.transaction(async () => {
      enter();
      await gate;
      await b.session(async () => { await b }, other);
    });

    await entered;

    const outside = Promise.resolve(b);

    await new Promise(res => setTimeout(res));
    proceed();

    await expect(transaction).rejects.toThrow("PGLiteConnection can't sync inside a transaction - await it before one, or sync from a deploy step.");
    await outside;

    expect(b.ready).toBe(true);
    expect(await B.count()).toBe(0);

    await b.close();
    await a.close();
    await other.close();
  })

  it("will run statements on the session's PGlite", async () => {
    class User extends Type {
      name = str();
    }

    const db = await TestConnection.new([User]);
    const other = new PGlite();

    await other.exec(db.schema);
    await db.session(() => User.insert({ name: "Gabe" }), other);

    expect(await User.count()).toBe(0);
    expect(await db.session(() => User.count(), other)).toBe(1);

    await other.close();
  })
})

describe("persistence", () => {
  // Expensive so do not run in watch mode
  const it = isWatchMode ? test.skip : test;

  it('will not try to recreate database tables', async () => {
    class Users extends Type {
      name = str();
    }
    
    const pg = new PGlite();

    await PGLiteConnection.new([ Users ], pg);
    await Users.insert({ name: "Gabe" });

    Reflect.deleteProperty(Users, "connection");
    await PGLiteConnection.new([ Users ], pg);

    const user = await Users.one();

    expect(user).toEqual({ id: 1, name: "Gabe" });
  });

  it('will throw if missing table', async () => {
    class User extends Type {
      name = str();
    }
    
    class FooBar extends Type {
      name = str();
    }
    
    const pg = new PGlite();

    await PGLiteConnection.new([ User ], pg).sync(true);

    await expect((async () => {
      Reflect.deleteProperty(User, "connection");
      return PGLiteConnection.new([ User, FooBar ], pg).sync(false);
    })()).rejects.toThrow("Table foo_bar is expected but does not exist.");
  });

  it('will throw if table missing column', async () => {
    const User1 = class User extends Type {
      name = str();
    }
    
    const User2 = class User extends Type {
      name = str();
      rank = num();
    }
    
    const pg = new PGlite();

    await PGLiteConnection.new([ User1 ], pg);

    await expect(PGLiteConnection.new([ User2 ], pg).sync(false)).rejects.toThrow(
      'Column "rank" does not exist in table user'
    );

    const { rows } = await pg.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'user'`);

    expect(rows).toHaveLength(2);
  });

  it('will add missing columns', async () => {
    class Author extends Type {
      name = str();
    }

    const Before = class Post extends Type {
      title = str();
    }

    const After = class Post extends Type {
      title = str();
      note = str({ nullable: true });
      rank = num({ fallback: 3 });
      author = one(Author, { nullable: true, onDelete: "CASCADE" });
    }

    const pg = new PGlite();

    const first = await PGLiteConnection.new([ Author, Before ], pg);

    await Before.insert({ title: "Old" });
    await first.close();
    await PGLiteConnection.new([ Author, After ], pg);

    const author = await Author.insert({ name: "Gabe" });

    await After.insert({ title: "New", note: "hi", rank: 1, author: author.id });

    expect((await After.one({ id: 1 })).columns).toEqual({ id: 1, title: "Old", note: undefined, rank: 3, author: undefined });
    expect((await After.one({ id: 2 })).columns).toEqual({ id: 2, title: "New", note: "hi", rank: 1, author: 1 });

    await expect(pg.query(`INSERT INTO "post" ("title", "author_id") VALUES ('x', 99)`)).rejects.toThrow(/foreign key/);

    await pg.query(`DELETE FROM "author"`);

    expect((await pg.query(`SELECT * FROM "post"`)).rows).toHaveLength(1);
  });

  it('will report columns it cannot add and change nothing', async () => {
    class Post extends Type {
      title = str();
      note = str({ nullable: true });
      email = str();
      code = str({ unique: true, fallback: "a" });
      key = str({ nullable: true, unique: true });
      seq = num({ optional: true });
    }

    const pg = new PGlite();

    await pg.exec('CREATE TABLE "post" ("id" INTEGER NOT NULL PRIMARY KEY, "title" TEXT NOT NULL);');

    await expect(PGLiteConnection.new([ Post ], pg).sync()).rejects.toThrow(
      'Schema verification failed:\n' +
      'Column "email" in table post is NOT NULL without a default and cannot be added to existing rows.\n' +
      'Column "code" in table post is UNIQUE with a default and cannot be added to existing rows.'
    );

    const { rows } = await pg.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'post'`);

    expect(rows).toHaveLength(2);
  });

  it('will report a missing primary key', async () => {
    class Post extends Type {
      title = str();
    }

    const pg = new PGlite();

    await pg.exec('CREATE TABLE "post" ("title" TEXT NOT NULL);');

    await expect(PGLiteConnection.new([ Post ], pg).sync()).rejects.toThrow(
      'Column "id" in table post is a primary key and cannot be added to an existing table.'
    );
  });

  it('will ignore columns not on the class', async () => {
    class Post extends Type {
      title = str();
    }

    const pg = new PGlite();

    await pg.exec(`CREATE TABLE "post" ("id" INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, "title" TEXT NOT NULL, "legacy" TEXT NOT NULL DEFAULT 'x');`);
    await PGLiteConnection.new([ Post ], pg);
    await Post.insert({ title: "Hi" });

    expect(await Post.one()).toEqual({ id: 1, title: "Hi" });
  });

  it('will leave an optional column absent if it cannot be added', async () => {
    class Item extends Type {
      name = str();
      note = str({ optional: true });
    }

    const pg = new PGlite();

    await pg.exec('CREATE TABLE "item" ("id" INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, "name" TEXT NOT NULL);');
    await PGLiteConnection.new([ Item ], pg);

    expect(Item.fields.get("note")!.absent).toBe(true);
  });
  
  it('will ignore type mismatch if synonomous', async () => {
    class Item extends Type {
      name = str({ datatype: "varchar" });
    }

    const pg = new PGlite();

    await pg.exec('CREATE TABLE "item" ("id" INTEGER NOT NULL PRIMARY KEY, "name" VARCHAR NOT NULL);');

    await expect(PGLiteConnection.new([ Item ], pg).sync(false)).resolves.toBeDefined();
  });

  it('will reopen parameterized types', async () => {
    const define = () => class Item extends Type {
      code = str({ datatype: "char", length: 3 });
      name = str({ datatype: "varchar", length: 255 });
      price = num({ datatype: "numeric", precision: 10, scale: 2 });
      seq = num({ datatype: "bigint" });
      ratio = num({ datatype: "real" });
      score = num({ datatype: "double" });
      at = date({ precision: 3 });
    }

    const pg = new PGlite();

    await PGLiteConnection.new([ define() ], pg);
    await expect(PGLiteConnection.new([ define() ], pg).sync(false)).resolves.toBeDefined();
  });

  it('will ignore missing column if marked as optional', async () => {
    class Item extends Type {
      name = str();
      note = str({ optional: true });
    }

    const pg = new PGlite();

    await pg.exec('CREATE TABLE "item" ("id" INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "name" TEXT NOT NULL);');
    await PGLiteConnection.new([ Item ], pg).sync(false);

    const field = Item.fields.get("note")!;

    expect(field.absent).toBe(true);
    expect(field.get("x")).toBeUndefined();
  });

  it('will throw for each mismatched column', async () => {
    class Author extends Type {
      name = str();
    }

    class Post extends Type {
      title = str();
      rank = num();
      author = one(Author);
      editor = one(Author, { column: "editor_id" });
    }

    const pg = new PGlite();

    await pg.exec(`
      CREATE TABLE "author" ("other" INTEGER NOT NULL PRIMARY KEY, "name" TEXT NOT NULL);
      CREATE TABLE "post" (
        "id" INTEGER NOT NULL PRIMARY KEY,
        "title" TEXT,
        "rank" TEXT NOT NULL,
        "author_id" INTEGER NOT NULL,
        "editor_id" INTEGER NOT NULL
      );
    `);

    await expect(PGLiteConnection.new([ Post, Author ], pg).sync(false)).rejects.toThrow(
      'Schema verification failed:\n' +
      'Column "title" in table post allows NULL, but Post.title is required\n' +
      'Column "rank" in table post has type "text", expected "integer"\n' +
      'Referenced column id does not exist in table author\n' +
      'Referenced column id does not exist in table author\n' +
      'Column "id" does not exist in table author'
    );
  });

  it('will throw for a reference to another connection', async () => {
    class Author extends Type {
      name = str();
    }

    class Post extends Type {
      author = one(Author);
    }

    const pg = new PGlite();

    await pg.exec('CREATE TABLE "post" ("id" INTEGER NOT NULL PRIMARY KEY, "author_id" INTEGER NOT NULL);');

    await expect(PGLiteConnection.new([ Post ], pg).sync(false)).rejects.toThrow(
      'Column "author_id" in table post references a foreign connection'
    );
  });

  it('will throw for a missing referenced table', async () => {
    class Author extends Type {
      name = str();
    }

    class Post extends Type {
      author = one(Author);
    }

    const pg = new PGlite();

    await pg.exec('CREATE TABLE "post" ("id" INTEGER NOT NULL PRIMARY KEY, "author_id" INTEGER NOT NULL);');

    await expect(PGLiteConnection.new([ Post, Author ], pg).sync(false)).rejects.toThrow(
      'Referenced table author does not exist'
    );
  });

  it('will throw for several missing tables', async () => {
    class Foo extends Type {}
    class Bar extends Type {}

    await expect(PGLiteConnection.new([ Foo, Bar ], new PGlite()).sync(false)).rejects.toThrow(
      'Tables foo, bar are expected but do not exist.'
    );
  });

  it('will throw for a class with a schema', async () => {
    class Foo extends Type {
      static schema = "app";
    }

    await expect(PGLiteConnection.new([ Foo ], new PGlite()).sync()).rejects.toThrow(
      "static schema is not supported by PGLiteConnection."
    );
  });

  it('will throw if already active', async () => {
    class Foo extends Type {}

    const conn = await PGLiteConnection.new([ Foo ], new PGlite());

    await expect(conn.sync()).rejects.toThrow('Connection is already active.');
  });
});

describe("plan", () => {
  it("will list what sync would change", async () => {
    class Author extends Type {
      name = str();
    }

    class Post extends Type {
      title = str();
      note = str(null);
      slug = str(index);
      author = one(Author);
    }

    const pg = new PGlite();

    await pg.exec('CREATE TABLE "post" ("id" INTEGER NOT NULL PRIMARY KEY, "title" TEXT NOT NULL, "slug" TEXT NOT NULL, "author_id" INTEGER NOT NULL);');

    const conn = PGLiteConnection.new([Author, Post], pg);
    const { steps, problems } = await conn.plan();

    expect(problems).toEqual([]);
    expect(steps.map(({ action, reason }) => [action, reason])).toEqual([
      ["create table author", "Table author does not exist."],
      ["add column note to post", 'Column "note" does not exist in table post'],
      ["create index post_slug on post", "Index post_slug does not exist on post"]
    ]);

    await expect(conn.sync(false)).rejects.toThrow('Column "note" does not exist in table post');
    await conn.sync();

    const { rows } = await pg.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE indexname = 'post_slug'");

    expect(rows).toHaveLength(1);
  })

  it("will create constraints after every new table", async () => {
    class Author extends Type {
      name = str();
    }

    class Post extends Type {
      author = one(Author);
    }

    const pg = new PGlite();
    const { steps } = await PGLiteConnection.new([Post, Author], pg).plan();

    expect(steps.map(step => step.sql.length)).toEqual([1, 2]);
    expect(steps[1].sql[1]).toContain('FOREIGN KEY ("author_id")');
  })

  it("will not move a relation off its old column", async () => {
    class User extends Type {
      name = str();
    }

    class Post extends Type {
      author = one(User);
    }

    const pg = new PGlite();

    await pg.exec('CREATE TABLE "user" ("id" INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, "name" TEXT NOT NULL);');
    await pg.exec('CREATE TABLE "post" ("id" INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, "user_id" INTEGER NOT NULL REFERENCES "user" ("id"));');

    expect((await PGLiteConnection.new([Post, User], pg).plan()).problems).toEqual([
      'Column "author_id" in table post is missing but user_id exists; add { column: "user_id" } to Post.author to keep it.'
    ]);
  })

  it("will report a missing index without fix", async () => {
    class Post extends Type {
      slug = str(index);
    }

    const pg = new PGlite();

    await pg.exec('CREATE TABLE "post" ("id" INTEGER NOT NULL PRIMARY KEY, "slug" TEXT NOT NULL);');
    await expect(PGLiteConnection.new([Post], pg).sync(false)).rejects.toThrow("Index post_slug does not exist on post");
  })

  it("will report a class with a schema", async () => {
    class Foo extends Type {
      static schema = "app";
    }

    expect(await PGLiteConnection.new([Foo], new PGlite()).plan()).toEqual({
      steps: [],
      problems: ["static schema is not supported by PGLiteConnection."]
    });
  })

  it("will alter drifted columns when forced", async () => {
    class Post extends Type {
      title = str();
      rank = num(null);
      note = str(null);
    }

    const pg = new PGlite();

    await pg.exec(`
      CREATE TABLE "post" ("id" INTEGER NOT NULL PRIMARY KEY, "title" TEXT, "rank" TEXT NOT NULL, "note" TEXT NOT NULL);
      INSERT INTO "post" VALUES (1, 'a', '42', 'n');
    `);

    const conn = PGLiteConnection.new([Post], pg);

    expect((await conn.plan()).problems).toEqual([
      'Column "title" in table post allows NULL, but Post.title is required',
      'Column "rank" in table post is NOT NULL, but Post.rank is nullable',
      'Column "rank" in table post has type "text", expected "integer"',
      'Column "note" in table post is NOT NULL, but Post.note is nullable'
    ]);

    await conn.sync(true, true);

    const { rows } = await pg.query<{ column_name: string, data_type: string, is_nullable: string }>(
      "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'post' ORDER BY column_name"
    );

    expect(rows).toEqual([
      { column_name: "id", data_type: "integer", is_nullable: "NO" },
      { column_name: "note", data_type: "text", is_nullable: "YES" },
      { column_name: "rank", data_type: "integer", is_nullable: "YES" },
      { column_name: "title", data_type: "text", is_nullable: "NO" }
    ]);
    expect((await pg.query('SELECT "rank" FROM "post"')).rows).toEqual([{ rank: 42 }]);
  })

  it("will refuse NOT NULL over NULL rows", async () => {
    class Post extends Type {
      title = str();
    }

    const pg = new PGlite();

    await pg.exec(`
      CREATE TABLE "post" ("id" INTEGER NOT NULL PRIMARY KEY, "title" TEXT);
      INSERT INTO "post" VALUES (1, NULL), (2, NULL);
    `);

    const conn = PGLiteConnection.new([Post], pg);

    expect((await conn.plan(true)).problems).toEqual(['Column "title" in table post cannot be rebuilt: 2 rows are NULL.']);

    await pg.exec(`DELETE FROM "post" WHERE "id" = 2`);

    expect((await conn.plan(true)).problems).toEqual(['Column "title" in table post cannot be rebuilt: 1 row is NULL.']);
  })
})

describe("schema", () => {
  it("will create indexes", async () => {
    class Post extends Type {
      slug = str(index);
      author = num({ index: "by_author" });
      code = str({ unique: true, index: true });
    }

    await TestConnection.new([Post]);

    const { rows } = await shared.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'post' AND indexname NOT LIKE '%_pkey' AND indexname NOT LIKE '%_key' ORDER BY indexname"
    );

    expect(rows.map(row => row.indexname)).toEqual(["by_author", "post_slug"]);
  })

  it("will fill created and updated from the database", async () => {
    class Post extends Type {
      title = str();
      created = date.created();
      updated = date.updated();
    }

    await TestConnection.new([Post]);

    const before = Date.now();
    const post = await Post.insert({ title: "a" });

    expect(post.created.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(Math.abs(post.updated.getTime() - Date.now())).toBeLessThan(5000);

    await Post.update(post.id, { title: "b" });

    expect((await Post.one({ id: post.id })).created).toEqual(post.created);
  })

  it("will compare and write the database time", async () => {
    class Session extends Type {
      expires = date();
    }

    await TestConnection.new([Session]);
    await Session.insert({ expires: new Date(1) });
    await Session.insert({ expires: new Date(Date.now() + 60000) });

    expect(await Session.delete({ expires: lessThan(now) })).toBe(1);

    await Query(where => {
      const session = where(Session);

      where(session.expires).over(now);
      where(session).update({ expires: now });
    });

    expect((await Session.one()).expires.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  })

  it("will round trip a timestamp to the millisecond", async () => {
    class Event extends Type {
      at = date();
    }

    const at = new Date(1793845205641);

    await TestConnection.new([Event]);
    await Event.insert({ at });

    expect((await Event.one({ id: 1 })).at).toEqual(at);
  })

  it("will create a table", async () => {
    class Users extends Type {
      name = str();
      email = str();
      age = num();
    }
  
    await TestConnection.new([ Users ]);
  
    await Users.insert({
      name: "Gabe",
      email: "gabe@email.org",
      age: 25
    });
  })
  
  it("will insert a row of defaults", async () => {
    class Tick extends Type {
      note = str(orNull);
    }

    await TestConnection.new([Tick]);

    const first = await Tick.insert({});
    const second = await Tick.insert({});

    expect([first.id, second.id]).toEqual([1, 2]);
  })

  it("will convert camelCase names to underscore", async () => {
    class FooBar extends Type {
      fooBar = bool();
    }
  
    const conn = TestConnection.new({ FooBar });
  
    expect(String(conn.schema)).toMatchInlineSnapshot(`
      "CREATE TABLE
        "foo_bar" (
          "id" INTEGER NOT NULL GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
          "foo_bar" BOOLEAN NOT NULL
        );"
    `);
  });
  
  it("will create FK constraints", async () => {
    class Foo extends Type {
      bar = one(Bar);
    }
  
    class Bar extends Type {
      value = num();
    }
  
    const conn = await TestConnection.new({ Foo, Bar });
  
    expect(String(conn.schema)).toMatchInlineSnapshot(`
      "CREATE TABLE
        "foo" (
          "id" INTEGER NOT NULL GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
          "bar_id" INTEGER NOT NULL
        );

      CREATE TABLE
        "bar" (
          "id" INTEGER NOT NULL GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
          "value" INTEGER NOT NULL
        );

      ALTER TABLE
        "foo" ADD CONSTRAINT "foo_bar_id_fk" FOREIGN KEY ("bar_id") REFERENCES "bar" ("id");"
    `);
  });
});

describe("types", () => {
  it("will insert and retrieve a Bool", async () => {
    class Test extends Type {
      value1 = bool();
    }

    const conn = await TestConnection.new({ Test });

    expect(String(conn.schema)).toMatchInlineSnapshot(`
      "CREATE TABLE
        "test" (
          "id" INTEGER NOT NULL GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
          "value1" BOOLEAN NOT NULL
        );"
    `);

    const insert = Query(where => {
      where(Test, { value1: true });
    });

    expect(String(insert)).toMatchInlineSnapshot(`
      "INSERT INTO
        "test" ("value1")
      SELECT
        TRUE"
    `);

    await insert;

    const test = await Test.one();

    expect(test).toEqual({
      id: 1, value1: true
    });
  });

  it("will insert and retrieve a Date", async () => {
    class Test extends Type {
      date = date();
    }

    const conn = await TestConnection.new([ Test ]);

    expect(String(conn.schema)).toMatchInlineSnapshot(`
      "CREATE TABLE
        "test" (
          "id" INTEGER NOT NULL GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
          "date" TIMESTAMP NOT NULL
        );"
    `);

    const now = new Date();

    now.setMilliseconds(0);

    await Test.insert({ date: now })

    const value = await Test.query((foo, where) => {
      where(foo.id).equal(1);

      return foo.date;
    }).one(true);

    expect<Date>(value).toBeInstanceOf(Date);
    expect<Date>(value).toEqual(now);
  })

  it("will keep milliseconds of a timestamp", async () => {
    class Test extends Type {
      date = date();
    }

    await TestConnection.new([ Test ]);

    const at = new Date("2024-01-02T03:04:05.789Z");
    const { id } = await Test.insert({ date: at });

    const value = await Test.query((foo, where) => {
      where(foo.id).equal(id);

      return foo.date;
    }).one(true);

    expect<Date>(value).toEqual(at);
  })

  it("will insert and retrieve a time with timezone", async () => {
    class Test extends Type {
      at = date({ datatype: "time", timezone: true });
    }

    await TestConnection.new([Test]);
    await Test.insert({ at: new Date("1970-01-01T12:34:56Z") });

    const test = await Test.one({ id: 1 }, true);

    expect(test.at).toEqual(new Date("1970-01-01T12:34:56Z"));
  })

  it("will insert and retrieve json", async () => {
    class Test extends Type {
      data = json<{ tags: string[] }>();
    }

    const conn = await TestConnection.new([Test]);

    expect(String(conn.schema)).toMatchInlineSnapshot(`
      "CREATE TABLE
        "test" (
          "id" INTEGER NOT NULL GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
          "data" TEXT NOT NULL
        );"
    `);

    await Test.insert({ data: { tags: ["a"] } });

    const test = await Test.one({ id: 1 }, true);

    expect(test.data).toEqual({ tags: ["a"] });
  })
})

describe("select", () => {
  class Foo extends Type {
    bar = str();
    baz = str();
  }

  async function prepare(){
    await TestConnection.new({ Foo });
    await Foo.insert({ bar: "hello", baz: "world" });
  }

  it("will select via object", async () => {
    await prepare();
    
    const query = Query(where => {
      const { bar, baz } = where(Foo);
      return { bar, baz }
    })
  
    expect(await query).toEqual([
      { bar: "hello", baz: "world" }
    ]);
  })
  
  it("will output nested object", async () => {
    await prepare();
    
    const query = Query(where => {
      const { bar, baz } = where(Foo);
  
      return {
        bar: { value: bar },
        baz: { value: baz }
      }
    })
  
    expect(await query).toEqual([{
      bar: { value: "hello" }, 
      baz: { value: "world" }
    }]);
  })
  
  it("will count rows", async () => {
    await prepare();
    await Foo.insert({ bar: "goodbye", baz: "world" });

    const all = Query(where => void where(Foo));
    const some = Query(where => {
      const foo = where(Foo);
      where(foo.bar).equal("goodbye");
    });

    expect(await all).toBe(2);
    expect(await some).toBe(1);
  })

  it("will select a field directly", async () => {
    await prepare();
    
    const query = Query(where => {
      return where(Foo).bar;
    })

    expect(await query).toEqual(["hello"]);
  })
  
  it("will select a entire entity", async () => {
    await prepare();
    
    const query = Query(where => {
      return where(Foo);
    })

    const [foo] = await query;

    expect(foo).not.toBeInstanceOf(Foo);
    expect(foo).toEqual({ id: 1, bar: "hello", baz: "world" });
    expect(Object.isFrozen(foo)).toBe(true);
  })

  it("will select without tables", async () => {
    const conn = await TestConnection.new([]);
    const query = Query(where => {
      where.connection = conn;

      return {
        foo: 5,
        bar: "hello",
      }
    });
    
    // TODO: Query has no fallback connection without tables.
    expect(await query).toEqual([{ foo: 5, bar: "hello" }]);
  })
})

describe("template", () => {
  class Foo extends Type {
    first = str();
    last = str();
    color = str();
  }

  async function prepare(){
    await TestConnection.new([Foo]);
    await Query(where => {
      where(Foo,
        { first: "John", last: "Doe",   color: "red" },
        { first: "Jane", last: "Smith", color: "blue" }
      );
    });
  }

  it("will create a template", async () => {
    await prepare();

    const query = Query(where => (color: string) => {
      const foo = where(Foo);
      where(foo.color).equal(color);
      return foo.first;
    });
  
    expect(String(query)).toMatchInlineSnapshot(`
      "SELECT
        "foo"."first"
      FROM
        "foo"
      WHERE
        "foo"."color" = $1"
    `);
  
    expect(await query("red")).toEqual(["John"]);
    expect(await query("blue")).toEqual(["Jane"]);
  })
  
  it("will preserve params order", async () => {
    await prepare();

    const query = Query(where => (
      color: string, firstname: string
    ) => {
      const foo = where(Foo);
  
      // Should sorts parameters by order of
      // usage despite the order of arguments.
      where(foo.first).equal(firstname);
      where(foo.color).equal(color);
      
      return foo.last;
    });
  
    expect(String(query)).toMatchInlineSnapshot(`
      "SELECT
        "foo"."last"
      FROM
        "foo"
      WHERE
        "foo"."first" = $1
        AND "foo"."color" = $2"
    `);

    const getJohn = query("red", "John");

    expect(getJohn.params).toEqual([ "John", "red"]);
  
    expect(await getJohn).toEqual(["Doe"]);

    expect(await query("blue", "Jane")).toEqual(["Smith"]);
  })
  
  it("will select a parameter value", async () => {
    const conn = await TestConnection.new([]);
    const query = Query(where => {
      where.connection = conn;
      return (color: string) => color;
    });
  
    expect(String(query)).toMatchInlineSnapshot(`
      "SELECT
        $1"
    `);

    expect(await query("red")).toEqual(["red"]);
  });

  it("will select a parameter in property", async () => {
    const conn = await TestConnection.new([]);
    const query = Query(where => {
      where.connection = conn;
      return (color: string) => ({ color });
    });
  
    expect(String(query)).toMatchInlineSnapshot(`
      "SELECT
        $1 AS "color""
    `);
  });
})

describe("insert", () => {
  class Foo extends Type {
    name = str();
    color = str();
  }
  
  it("will throw for bad value", async () => {
    const insert = () => Query(where => {
      // @ts-expect-error
      where(Foo, {
        name: "foobar",
        color: 3
      });
    });
  
    expect(insert).toThrowErrorMatchingInlineSnapshot(`
      [Error: Provided value for foo.color is not acceptable.
      Value must be a string.]
    `);
  })
  
  it("will throw for no value non-nullable", async () => {
    const insert = () => Query(where => {
      // @ts-expect-error
      where(Foo, { name: "foobar" });
    });
  
    expect(insert).toThrowErrorMatchingInlineSnapshot(
      `[Error: Can't assign to \`foo.color\`. A value is required but got undefined.]`);
  })
  
  it("will add index to specify error", async () => {
    const insert = () => Query(where => {
      // @ts-expect-error
      where(Foo,
        { name: "foo", color: "red" },
        { name: "bar" }
      );
    });
  
    expect(insert).toThrowErrorMatchingInlineSnapshot(`
      [Error: A provided value at \`color\` at index [1] is not acceptable.
      Can't assign to \`foo.color\`. A value is required but got undefined.]
    `);
  })

  it("will insert procedurally generated rows", async () => {
    class Users extends Type {
      name = str();
      email = str();
      age = num();
    }
    
    await TestConnection.new({ Users });
  
    const names = ["john", "jane", "bob", "alice"];
    const insert = Query(where => {
      where(Users, ...names.map((name, i) => ({
        name,
        age: i + 25,
        email: `${name.toLowerCase()}@email.org`
      })));
    });
  
    expect(String(insert)).toMatchInlineSnapshot(`
      "INSERT INTO
        "users" ("name", "email", "age")
      SELECT
        "input"."name",
        "input"."email",
        "input"."age"
      FROM
        JSON_TO_RECORDSET($1) AS "input" ("name" TEXT, "email" TEXT, "age" INTEGER)"
    `);
  
    expect<unknown>(insert.params).toEqual([
      [
        {"name": "john",  "email": "john@email.org",  "age": 25 },
        {"name": "jane",  "email": "jane@email.org",  "age": 26 },
        {"name": "bob",   "email": "bob@email.org",   "age": 27 },
        {"name": "alice", "email": "alice@email.org", "age": 28 }
      ]
    ])
  
    await insert;
  
    const results = await Users.query(() => {});

    expect(results).toEqual([
      { "id": 1, "name": "john",  "email": "john@email.org",  "age": 25 },
      { "id": 2, "name": "jane",  "email": "jane@email.org",  "age": 26 },
      { "id": 3, "name": "bob",   "email": "bob@email.org",   "age": 27 },
      { "id": 4, "name": "alice", "email": "alice@email.org", "age": 28 }
    ]);
  })
});

describe("query", () => {
  class User extends Type {
    name = str();
  }

  it("will insert a single row", async () => {
    await TestConnection.new([User]);
    
    const query = Query(where => {
      return where(User, { name: "John" }).id;
    });

    expect(String(query)).toMatchInlineSnapshot(`
      "INSERT INTO
        "user" ("name")
      SELECT
        'John'
      RETURNING
        "user"."id""
    `);

    expect(await query).toEqual([1]);
  });

  it.skip("will chain inserts", async () => {
    class Info extends Type {
      user = one(User);
      color = str();
    }

    await TestConnection.new([User, Info]);
    
    const query = Query(where => {
      const user = where(User, { name: "John" });
      const info = where(Info, { user: user.id, color: "blue" });

      return {
        user: user.id,
        info: info.id
      }
    });

    expect(String(query)).toMatchInlineSnapshot(`
      WITH new_user AS (
        INSERT INTO "user" ("name")
        VALUES ('John')
        RETURNING "id"
      ),
      new_info AS (
        INSERT INTO "info" ("user_id", "color")
        SELECT "id", 'blue'
        FROM new_user
        RETURNING "id"
      )
      SELECT 
        new_user.id AS "user",
        new_info.id AS "info"
      FROM new_user, new_info;
    `);
  });
  
  it("will insert", async () => {
    class Info extends Type {
      user = one(User);
      color = str();
    }
  
    await TestConnection.new([User, Info]);
  
    await Query(where => {
      where(User, { name: "John" }, { name: "Jane" }, { name: "Joe" });
    });

    const query = Query(where => {
      const user = where(User);
      const info = where(Info, {
        user: user.id,
        color: "blue",
      });
  
      return info.id;
    });
  
    expect(String(query)).toMatchInlineSnapshot(`
      "INSERT INTO
        "info" ("user_id", "color")
      SELECT
        "user"."id",
        'blue'
      FROM
        "user"
      RETURNING
        "info"."id""
    `);

    expect(await query).toEqual([1, 2, 3]);
  });

  it("will insert iterable data", async () => {
    await TestConnection.new([User]);
  
    const data = [
      { name: "John" },
      { name: "Jane" },
      { name: "Joe" },
    ]
  
    const query = Query(where => {
      where(User, ...data);
    });

    expect(String(query)).toMatchInlineSnapshot(`
      "INSERT INTO
        "user" ("name")
      SELECT
        "input"."name"
      FROM
        JSON_TO_RECORDSET($1) AS "input" ("name" TEXT)"
    `);

    expect(await query).toBe(3);

    const users = await User.query(() => {});

    expect(users).toEqual([
      { id: 1, name: "John" },
      { id: 2, name: "Jane" },
      { id: 3, name: "Joe" },
    ]);
  });
})

it("will update from data", async () => {
  class Users extends Type {
    name = str();
    age = num();
  }

  await TestConnection.new([Users]);

  await Query(where => {
    where(Users,
      { name: "John", age: 0 },
      { name: "Jane", age: 0 },
      { name: "Joe", age: 0 },
    );
  });

  const data = [
    { name: "John", age: 30 },
    { name: "Jane", age: 25 },
  ];

  const query = Query(where => {
    const { age, name } = where(data);
    const user = where(Users);

    where(user.name).equal(name);
    where(user).update({ age });
  });

  expect(String(query)).toMatchInlineSnapshot(`
    "WITH
      "input" AS (
        SELECT
          *
        FROM
          JSON_TO_RECORDSET($1) AS x ("age" INTEGER, "name" TEXT)
      )
    UPDATE
      "users"
    SET
      "age" = "input"."age"
    FROM
      "input"
    WHERE
      "users"."name" = "input"."name""
  `);

  expect(await query).toBe(2);
  const users = await Users.query({ id: asc() });

  expect(users).toEqual([
    { id: 1, name: "John", age: 30 },
    { id: 2, name: "Jane", age: 25 },
    { id: 3, name: "Joe", age: 0 },
  ]);
})

describe("floor", () => {
  class Author extends Type {
    name = str();
  }

  class Post extends Type {
    author = one(Author, { onDelete: "CASCADE" });
    title = str();
    views = num({ fallback: 0 });
    draft = bool();
    published = date({ nullable: true, timezone: true });
  }

  it("will match an empty list", async () => {
    await TestConnection.new([Author]);

    const gabe = await Author.insert({ name: "Gabe" });

    expect(await Author.query({ id: isIn([]) })).toEqual([]);
    expect(await Author.query({ id: notIn([]) })).toEqual([gabe]);
  })

  it("will round trip entities", async () => {
    await TestConnection.new([Author, Post]);

    const gabe = await Author.insert({ name: "Gabe" });
    const first = await Post.insert({ author: gabe, title: "First", draft: false, published: new Date("2024-01-01T00:00:00Z") });
    const second = await Post.insert({ author: gabe.id, title: "Second", draft: true });

    expect(first).toEqual({ id: 1, author: 1, title: "First", views: 0, draft: false, published: new Date("2024-01-01T00:00:00Z") });
    expect(second).toEqual({ id: 2, author: 1, title: "Second", views: 0, draft: true, published: undefined });
    expect(Object.isFrozen(second)).toBe(true);

    expect(await Post.query({ draft: true })).toEqual([second]);

    const found = await Post.query({
      title: [isLike("%S%"), notNull()],
      views: greaterThan(-1),
      id: [isIn([1, 2]), asc()]
    }, 1);

    expect(found).toEqual([second]);
    expect(await Post.query({ published: isNull() })).toEqual([second]);
    expect(await Post.query({ id: desc() }, undefined, 1)).toEqual([first]);
    expect((await Post.one({ id: 1 })).columns).toEqual(first);

    const post = await Post.get(2);

    await post.set({ title: "Second!", draft: false, views: 10 });

    const titles = await Post.query((post, where) => {
      where(post.views).over(5);

      return { title: post.title, author: post.author.name };
    });

    expect(titles).toEqual([{ title: "Second!", author: "Gabe" }]);

    await post.set({ published: new Date("2024-02-01T00:00:00Z") });

    const [reloaded] = await Post.query((post, where) => {
      where(post.id).equal(2);

      return { published: post.published, draft: post.draft };
    });

    expect(reloaded).toEqual({ published: new Date("2024-02-01T00:00:00Z"), draft: false });

    await Post.delete(first.id);

    expect(await Post.query()).toEqual([post.columns]);
    expect(await Post.one({ id: 1 }, false)).toBeUndefined();

    await Author.update(gabe.id, { name: "Bob" });

    const [renamed] = await Query(where => where(Author).name);

    expect(renamed).toBe("Bob");
  })

  it("will create an entity with new", async () => {
    await TestConnection.new([Author, Post]);

    const gabe = await Author.new({ name: "Gabe" });
    const post = await Post.new({ author: gabe, title: "Hello", draft: false });

    expect(post.columns).toEqual({ id: 1, author: gabe.id, title: "Hello", views: 0, draft: false, published: undefined });
    expect(post.author).toBe(gabe);
    expect(Post.get(post.id)).toBe(post);
  })

  it("will reject new on a constraint violation", async () => {
    class Tag extends Type {
      name = str({ unique: true });
    }

    await TestConnection.new([Tag]);
    await Tag.insert({ name: "a" });

    const didCatch = vi.fn();
    const release = Tag.on({ catch: didCatch });
    const tag = Tag.new({ name: "a" });

    try {
      await expect(tag).rejects.toThrow(/unique/);
    }
    finally {
      release();
    }

    expect(tag.get(null)).toBe(true);
    expect(didCatch).toHaveBeenCalledWith(expect.any(Error), "setup", undefined);
    await expect(Tag.query()).resolves.toHaveLength(1);
  })
})

describe("live rows", () => {
  it("will update a loaded entity", async () => {
    class User extends Type {
      name = str();
    }

    await TestConnection.new([User]);

    const user = await User.new({ name: "Gabe" });
    const names: string[] = [];

    user.get(current => {
      names.push(current.name);
    });

    await shared.query(`UPDATE "user" SET name = 'Bob' WHERE id = $1`, [user.id]);
    await vi.waitFor(() => expect(user.name).toBe("Bob"));

    expect(names).toEqual(["Gabe", "Bob"]);
  })

  it("will include an added column", async () => {
    class User extends Type {
      name = str();
      age = num({ nullable: true });
    }

    await shared.exec('CREATE TABLE "user" ("id" INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, "name" TEXT NOT NULL);');
    await TestConnection.new([User]);

    const user = await User.new({ name: "Gabe" });

    await shared.query(`UPDATE "user" SET age = 30 WHERE id = $1`, [user.id]);
    await vi.waitFor(() => expect(user.age).toBe(30));
  })

  it("will destroy a deleted entity", async () => {
    class User extends Type {
      name = str();
    }

    await TestConnection.new([User]);

    const user = await User.new({ name: "Gabe" });

    await shared.query(`DELETE FROM "user" WHERE id = $1`, [user.id]);
    await vi.waitFor(() => expect(user.get(null)).toBe(true));

    expect(User.loaded.has(user.id)).toBe(false);
  })

  it("will settle every changed field", async () => {
    class User extends Type {
      name = str();
      age = num();
    }

    await TestConnection.new([User]);

    const user = await User.new({ name: "Gabe", age: 1 });

    await shared.query(`UPDATE "user" SET name = 'Remote', age = 30 WHERE id = $1`, [user.id]);
    await vi.waitFor(() => expect(user.age).toBe(30));

    expect(user.name).toBe("Remote");
  })

  it("will notify set once beside its live update", async () => {
    class Event extends Type {
      name = str();
      at = date();
    }

    await TestConnection.new([Event]);

    const event = await Event.new({ name: "Launch", at: new Date("2024-01-01T00:00:00Z") });
    const effect = vi.fn();

    event.get($ => void effect($.name, $.at));

    await event.set({ name: "Landing", at: new Date("2024-06-01T00:00:00Z") });
    await new Promise(res => setTimeout(res, 50));

    expect(effect).toHaveBeenCalledTimes(2);
    expect(effect).toHaveBeenLastCalledWith("Landing", new Date("2024-06-01T00:00:00Z"));
  })

  it("will decode a timestamp", async () => {
    class Event extends Type {
      at = date();
    }

    await TestConnection.new([Event]);

    const event = await Event.new({ at: new Date("2024-01-01T00:00:00Z") });

    await shared.query(`UPDATE "event" SET at = '2024-06-01 12:00:00' WHERE id = $1`, [event.id]);
    await vi.waitFor(() => expect(event.at).toEqual(new Date("2024-06-01T12:00:00Z")));
  })

  it("will reload a row too large to notify", async () => {
    class Doc extends Type {
      body = str();
    }

    await TestConnection.new([Doc]);

    const doc = await Doc.new({ body: "short" });
    const body = "x".repeat(9000);

    await shared.query(`UPDATE "doc" SET body = $1 WHERE id = $2`, [body, doc.id]);
    await vi.waitFor(() => expect(doc.body).toBe(body));
  })

  it("will follow a renamed key column", async () => {
    class User extends Type {
      id = num({ column: "user_id", primary: true });
      name = str();
    }

    await TestConnection.new([User]);

    await User.insert({ id: 7, name: "Gabe" });

    const user = await User.get(7);

    await shared.query(`UPDATE "user" SET name = 'Bob' WHERE user_id = 7`);
    await vi.waitFor(() => expect(user.name).toBe("Bob"));
  })

  it("will settle a loaded entity on update by id", async () => {
    class User extends Type {
      name = str();
    }

    await TestConnection.new([User]);

    const user = await User.new({ name: "Gabe" });
    const names: string[] = [];

    user.get(current => {
      names.push(current.name);
    });

    await User.update(user.id, { name: "Bob" });

    expect(user.name).toBe("Bob");

    await new Promise(res => setTimeout(res, 50));

    expect(names).toEqual(["Gabe", "Bob"]);
  })

  it("will evict and destroy a loaded entity on delete by id", async () => {
    class User extends Type {
      name = str();
    }

    await TestConnection.new([User]);

    const user = await User.new({ name: "Gabe" });
    const destroyed = vi.fn();

    user.set(null, destroyed);
    await User.delete(user.id);
    await new Promise(res => setTimeout(res, 50));

    expect(destroyed).toHaveBeenCalledTimes(1);
    expect(User.loaded.has(user.id)).toBe(false);
    await expect(User.query()).resolves.toEqual([]);
  })

  it("will not listen with live off", async () => {
    class User extends Type {
      name = str();
    }

    const pglite = new PGlite();
    const listen = vi.spyOn(pglite, "listen");
    const db = await PGLiteConnection.new([User], pglite, { live: false });

    expect(db.subscribe).toBeUndefined();

    const user = await User.new({ name: "Gabe" });

    await pglite.query(`UPDATE "user" SET name = 'Bob' WHERE id = $1`, [user.id]);
    await new Promise(res => setTimeout(res, 50));

    expect(user.name).toBe("Gabe");
    expect(listen).not.toHaveBeenCalled();

    await db.close();
    await pglite.close();
  })

  it("will pass PGlite options through without live", async () => {
    class User extends Type {
      name = str();
    }

    const db = await PGLiteConnection.new([User], undefined, { live: false, debug: 0 });

    await User.insert({ name: "Gabe" });
    expect(await User.count()).toBe(1);

    await db.close();
  })

  it("will ignore tables not used", async () => {
    class User extends Type {
      name = str();
    }

    const db = await TestConnection.new([User]);
    const listener = vi.fn();
    const stop = db.subscribe!(listener);

    await shared.query(`SELECT pg_notify('expressive_orm', '{"table":"other","op":"delete","id":1}')`);
    await shared.query(`SELECT pg_notify('expressive_orm', '{"table":"user","op":"delete","id":1}')`);
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));

    stop();

    expect(listener).toHaveBeenCalledWith({ table: "user", op: "delete", id: 1 });
  })
})

describe("conflict", () => {
  class Asset extends Type {
    id = str({ primary: true });
    file = str({ unique: true });
    made = num();
  }

  it("will update a conflicting row", async () => {
    const db = await TestConnection.new([Asset]);
    void db.prepare;
    const prepare = vi.spyOn(db, "prepare");

    await Asset.insert({ id: "a", file: "one", made: 1 });
    await expect(Asset.insert({ id: "a", file: "two", made: 2 }, { conflict: "update", keep: ["made"] }))
      .resolves.toEqual({ id: "a", file: "two", made: 1 });

    expect(String(prepare.mock.results[1].value)).toMatchInlineSnapshot(`
      "INSERT INTO
        "asset" ("id", "file", "made")
      SELECT
        $1,
        $2,
        $3 ON CONFLICT ("id")
      DO
      UPDATE
      SET
        "file" = excluded."file"
      RETURNING
        "asset"."id" AS "id",
        "asset"."file" AS "file",
        "asset"."made" AS "made""
    `);
  })

  it("will ignore a conflicting row", async () => {
    await TestConnection.new([Asset]);
    await Asset.insert({ id: "a", file: "one", made: 1 });

    await expect(Asset.insert({ id: "b", file: "one", made: 2 }, { conflict: "ignore", on: "file" }))
      .resolves.toBeUndefined();
    await expect(Asset.query()).resolves.toEqual([{ id: "a", file: "one", made: 1 }]);
  })
})

describe("composite key", () => {
  class Account extends Type {
    name = str();
  }

  class Pick extends Type {
    id = key(() => [this.account, this.kind]);
    account = one(Account);
    kind = str();
    note = str(orNull);
  }

  it("will create a composite primary key", () => {
    const db = TestConnection.new([Account, Pick]);

    expect(db.schema).toMatchInlineSnapshot(`
      "CREATE TABLE
        "account" (
          "id" INTEGER NOT NULL GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
          "name" TEXT NOT NULL
        );

      CREATE TABLE
        "pick" (
          "account_id" INTEGER NOT NULL,
          "kind" TEXT NOT NULL,
          "note" TEXT,
          PRIMARY KEY ("account_id", "kind")
        );

      ALTER TABLE
        "pick" ADD CONSTRAINT "pick_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "account" ("id");"
    `);
  })

  it("will round trip by tuple", async () => {
    await TestConnection.new([Account, Pick]);
    await Account.insert({ name: "Gabe" });
    await Pick.insert({ account: 1, kind: "a", note: "first" });

    const pick = await Pick.get([1, "a"]);

    await pick.set({ note: "second" });
    await expect(Pick.query({ id: pick.id })).resolves.toEqual([{ id: '[1,"a"]', account: 1, kind: "a", note: "second" }]);

    await expect(Pick.insert({ account: 1, kind: "a", note: "third" }, { conflict: "update" }))
      .resolves.toMatchObject({ note: "third" });
    expect(pick.note).toBe("third");

    await pick.delete();
    await expect(Pick.query()).resolves.toEqual([]);
  })

  it("will settle a live change", async () => {
    await TestConnection.new([Account, Pick]);
    await Account.insert({ name: "Gabe" });
    await Pick.insert({ account: 1, kind: "a" });

    const pick = await Pick.get([1, "a"]);

    await shared.query(`UPDATE "pick" SET note = 'remote' WHERE account_id = 1 AND kind = 'a'`);
    await vi.waitFor(() => expect(pick.note).toBe("remote"));

    const note = "x".repeat(9000);

    await shared.query(`UPDATE "pick" SET note = $1 WHERE account_id = 1 AND kind = 'a'`, [note]);
    await vi.waitFor(() => expect(pick.note).toBe(note));

    await shared.query(`DELETE FROM "pick" WHERE account_id = 1 AND kind = 'a'`);
    await vi.waitFor(() => expect(pick.get(null)).toBe(true));
  })
})

describe("transaction", () => {
  class Item extends Type {
    label = str();
  }

  it("will commit and notify live rows", async () => {
    const db = await TestConnection.new([Item]);
    const item = await Item.new({ label: "one" });

    await db.transaction(async () => {
      await Item.insert({ label: "two" });
      await shared.query(`UPDATE "item" SET label = 'remote' WHERE id = $1`, [item.id]);
    });

    await vi.waitFor(() => expect(item.label).toBe("remote"));
    await expect(Item.query()).resolves.toHaveLength(2);
  })

  it("will roll back and restore instances", async () => {
    const db = await TestConnection.new([Item]);
    const item = await Item.new({ label: "one" });

    await expect(db.transaction(async () => {
      await item.set({ label: "changed" });
      await Item.insert({ label: "two" });
      throw new Error("nope");
    })).rejects.toThrow("nope");

    expect(item.label).toBe("one");
    await expect(Item.query()).resolves.toEqual([{ id: item.id, label: "one" }]);
  })
})

describe("renamed key column", () => {
  it("will round trip a numeric key", async () => {
    class User extends Type {
      id = num({ column: "user_id", primary: true });
      name = str();
    }

    const db = await TestConnection.new([User]);
    await expect(User.insert({ id: 1, name: "Gabe" })).resolves.toEqual({ id: 1, name: "Gabe" });
    await expect(db.select("user", [])).resolves.toEqual([{ user_id: 1, name: "Gabe" }]);
    await expect(User.one({ id: 1 })).resolves.toEqual({ id: 1, name: "Gabe" });

    const user = await User.get(1);

    await user.set({ name: "Bob" });
    await User.update(1, { name: "Ann" });
    await expect(db.select("user", [])).resolves.toEqual([{ user_id: 1, name: "Ann" }]);
    expect(user.name).toBe("Ann");

    await user.delete();
    await expect(db.select("user", [])).resolves.toEqual([]);
  })

  it("will round trip a string key", async () => {
    class Doc extends Type {
      id = uuid({ column: "doc_id", primary: true });
      title = str();
    }

    const db = await TestConnection.new([Doc]);
    await Doc.insert({ id: "a1", title: "Hello" });
    await expect(Doc.one({ id: "a1" })).resolves.toEqual({ id: "a1", title: "Hello" });

    const doc = await Doc.get("a1");

    await doc.set({ title: "Bye" });
    await expect(db.select("doc", [])).resolves.toEqual([{ doc_id: "a1", title: "Bye" }]);

    await doc.delete();
    await expect(Doc.one({ id: "a1" }, false)).resolves.toBeUndefined();
  })

  it("will accept an explicit generated id", async () => {
    class User extends Type {
      name = str();
    }

    await TestConnection.new([User]);

    const user = await User.insert({ id: 5, name: "Gabe" });

    expect(user).toEqual({ id: 5, name: "Gabe" });
    await expect(User.one({ id: 5 })).resolves.toEqual(user);
  })
})

it.todo("will prevent reserved words as table names", () => {});
it.todo("will handle type synonyms", () => {});

describe("quoting", () => {
  const values = ["it's", 'say "hi"', "back\\slash \\'", "x\\' OR 1=1 --"];

  it("will round trip quotes and backslashes", async () => {
    class User extends Type {
      name = str();
      note = str({ nullable: true });
    }

    await TestConnection.new([User]);

    for (const name of values)
      await Query(where => void where(User, { name }));

    await Query(where => {
      const user = where(User);

      where(user.id).equal(1);
      where(user).update({ note: values[2] });
    });

    for (const name of values) {
      const found = await Query(where => {
        const user = where(User);

        where(user.name).equal(name);

        return user.name;
      });

      expect(found).toEqual([name]);
    }

    const [note] = await Query(where => {
      const user = where(User);

      where(user.id).equal(1);

      return user.note;
    });

    expect(note).toBe(values[2]);
  })

  it("will not inject through a string literal", async () => {
    class User extends Type {
      name = str();
    }

    await TestConnection.new([User]);
    await User.insert({ name: "Gabe" });

    const found = await Query(where => {
      const user = where(User);

      where(user.name).equal("x\\' OR 1=1 --");

      return user.name;
    });

    expect(found).toEqual([]);
  })
})

describe("prepare", () => {
  it("will report a syntax error with the query", async () => {
    const conn = await TestConnection.new([]);

    await expect(conn.prepare("SELEC 1").all()).rejects.toThrow("Syntax error in query: SELEC 1");
  })

  it("will rethrow other errors", async () => {
    const conn = await TestConnection.new([]);

    await expect(conn.prepare("SELECT * FROM missing").run()).rejects.toThrow('relation "missing" does not exist');
  })
})

describe("close", () => {
  it("will not close a borrowed PGlite", async () => {
    class Foo extends Type {}

    const pg = new PGlite();
    const conn = await PGLiteConnection.new([Foo], pg);

    await conn.close();

    expect(pg.closed).toBe(false);
    await pg.close();
  })

  it("will close a PGlite it created", async () => {
    class Foo extends Type {}

    const conn = await PGLiteConnection.new([Foo]);
    const pg = await (conn as any).engine as PGlite;

    await conn.close();

    expect(pg.closed).toBe(true);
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
    await TestConnection.new([NullRef, NullRow]);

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
    await TestConnection.new([NullRef, NullRow]);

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

describe("recency", () => {
  it("will take the newest by a created column", async () => {
    class Note extends Type {
      id = key({ datatype: "uuid" });
      text = str();
      made = date.created();
    }

    await TestConnection.new([Note]);

    for (const [text, at] of [["b", 2], ["c", 3], ["a", 1]] as const)
      await Note.insert({ text, made: new Date(at) });

    const newest = await Note.one();

    expect(newest).toBeInstanceOf(Note);
    expect(newest.text).toBe("c");
    expect(Note.get(newest.id)).toBe(newest);
    expect((await Note.query()).map(x => x.text)).toEqual(["c", "b", "a"]);
    expect((await Note.query({ made: asc() })).map(x => x.text)).toEqual(["a", "b", "c"]);
    await expect(Note.one({ text: "a" })).resolves.toMatchObject({ text: "a" });
  })

  it("will read a filter in batches, newest first", async () => {
    class Item extends Type {
      id = key({ datatype: "text" });
      group = num();
      made = date.created();
    }

    await TestConnection.new([Item]);

    for (const [id, at] of [["b", 1], ["a", 2], ["d", 2], ["c", 3], ["e", 4]] as const)
      await Item.insert({ id, group: 1, made: new Date(at) });

    const batches: string[][] = [];

    for await (const batch of Item.query({ group: 1 }, 2))
      batches.push(batch.map(x => x.id));

    expect(batches).toEqual([["e", "c"], ["d", "a"], ["b"]]);
    expect((await Item.query({ group: 1 }, 2, 1)).map(x => x.id)).toEqual(["c", "d"]);
  })
})
