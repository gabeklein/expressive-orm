import { Model } from '@expressive/mvc';
import { describe, expect, expectTypeOf, it } from 'vitest';

import { str } from './fields';
import { Memory } from './memory';
import { one } from './one';
import { many } from './many';
import { Type } from './Type';

describe("many", () => {
  class Table extends Type {
    static connection = Memory.new();
  }

  class Profile extends Table {
    static table = "profile";
    user = one(User);
    bio = str();
  }

  class User extends Table {
    static table = "user";
    name = str();
    profiles = many(Profile);
  }

  const ready = (async () => {
    await Table.connection.insert("user", { name: "Gabe" });
    await Table.connection.insert("user", { name: "Alice" });
    await Table.connection.insert("profile", { user_id: 1, bio: "Dev" });
    await Table.connection.insert("profile", { user_id: 2, bio: "Designer" });
    await Table.connection.insert("profile", { user_id: 1, bio: "Writer" });
  })();

  it("will query related rows", async () => {
    await ready;
    const gabe = await User.get(1);
    const profiles = await gabe.profiles.query();

    expect(profiles.map(p => p.bio)).toEqual(["Writer", "Dev"]);
  });

  it("will apply foreign key over query", async () => {
    await ready;
    const gabe = await User.get(1);
    const found = await gabe.profiles.query({ bio: "Designer", user: 2 });

    expect(found).toEqual([]);
  });

  it("will page related rows", async () => {
    await ready;
    const gabe = await User.get(1);
    const [first] = await gabe.profiles.query({}, 1);
    const page = await gabe.profiles.query({}, 1, first);
    const batches = [];

    for await (const batch of gabe.profiles.query(undefined, 1))
      batches.push(batch.map(p => p.bio));

    expect(page.map(p => p.bio)).toEqual(["Dev"]);
    expect(batches).toEqual([["Writer"], ["Dev"]]);
  });

  it("will load related entities", async () => {
    await ready;
    const gabe = await User.get(1);
    const profiles = await gabe.profiles.load();
    const [writer] = await gabe.profiles.load({ bio: "Writer", user: 2 });

    expect(profiles.map(p => p.bio)).toEqual(["Writer", "Dev"]);
    expect(profiles[0]).toBeInstanceOf(Profile);
    expect(writer).toBe(profiles[0]);
    expect(await gabe.profiles.load(undefined, 1, 1)).toEqual([profiles[1]]);
  });

  it("will get one related entity", async () => {
    await ready;
    const alice = await User.get(2);

    expect((await alice.profiles.one()).bio).toBe("Designer");
    expect(await alice.profiles.one()).toBe(Profile.get(2));
    expect((await alice.profiles.one({ bio: "Designer" })).bio).toBe("Designer");
    await expect(alice.profiles.one({ bio: "Dev" }, false)).resolves.toBeUndefined();
    await expect(alice.profiles.one({ bio: "Dev" })).rejects.toThrow("No Profile found");
  });

  it("will insert with foreign key", async () => {
    await ready;
    const alice = await User.get(2);
    const profile = await alice.profiles.insert({ bio: "Manager" });

    expect(profile).toBeInstanceOf(Profile);
    expect(profile.columns).toEqual({ id: 4, user: 2, bio: "Manager" });
    expect(Profile.get(4)).toBe(profile);
    expect(profile.user).toBe(alice);
  });

  it("will be a list of the related entities", async () => {
    await ready;
    const gabe = await User.get(1);
    const { profiles } = gabe;

    expectTypeOf(profiles).toMatchTypeOf<Type.List<Profile, "user">>();
    expect(Array.isArray(profiles)).toBe(true);
    expect(await profiles.count()).toBe(2);
    expect(() => profiles.length).toThrow(Promise);

    const loaded = await profiles;

    expectTypeOf(loaded).toEqualTypeOf<Type.List<Profile, "user">>();
    expect(loaded).toBe(profiles);
    expect(loaded.map(p => p.bio)).toEqual(["Writer", "Dev"]);
    expect(loaded[0]).toBe(await Profile.get(loaded[0].id));
    expect(String(profiles.query())).toBe("from Profile\nwhere user = 1\norder id desc");
  });

  it("will follow an insert and a delete", async () => {
    await ready;
    const gabe = await User.get(1);
    const profiles = await gabe.profiles;
    const added = await profiles.insert({ bio: "Poet" });

    expect(added.user).toBe(gabe);
    expect(profiles.map(p => p.bio)).toEqual(["Poet", "Writer", "Dev"]);

    await added.delete();

    expect(profiles.map(p => p.bio)).toEqual(["Writer", "Dev"]);
  });

  it("will narrow to another list", async () => {
    await ready;
    const gabe = await User.get(1);
    const devs = await gabe.profiles.where({ bio: "Dev" });

    expect(devs.map(p => p.bio)).toEqual(["Dev"]);
    expect(devs).not.toBe(gabe.profiles);
  });

  it("will insert through a narrower query", async () => {
    await ready;
    const alice = await User.get(2);
    const drafts = alice.profiles.query({ bio: "Draft" });
    const profile = await drafts.insert({});

    expect(profile.columns).toMatchObject({ user: 2, bio: "Draft" });
    expect(await drafts.count()).toBe(1);

    await profile.delete();
  });

  it("will reuse handle", async () => {
    await ready;
    const gabe = await User.get(1);

    expect(gabe.profiles).toBe(gabe.profiles);
  });

  it("will not be a Model", async () => {
    await ready;
    const gabe = await User.get(1);

    expect(gabe.profiles).not.toBeInstanceOf(Model);
    expect(Object.keys(gabe)).not.toContain("profiles");
    expect(() => { (gabe as any).profiles = null }).toThrow("read-only");
  });

  it("will suspend until parent is inserted", async () => {
    await ready;
    const bob = User.new({ name: "Bob" });
    const pending = (() => { try { return bob.profiles } catch (e) { return e } })();

    expect(pending).toBeInstanceOf(Promise);

    await pending;

    await expect(bob.profiles.query()).resolves.toEqual([]);
  });
});

describe("explicit field", () => {
  class Table extends Type {
    static connection = Memory.new();
  }

  class User extends Table {
    static table = "user";
    name = str();
    authored = many(Post, "author");
    edited = many(Post, "editor");
  }

  class Post extends Table {
    static table = "post";
    author = one(User, { column: "author_id" });
    editor = one(User, { column: "editor_id" });
  }

  it("will use given field", async () => {
    const gabe = await User.new({ name: "Gabe" });
    const alice = await User.new({ name: "Alice" });

    await gabe.authored.insert({ editor: alice });

    const [authored] = await gabe.authored.query();
    const [edited] = await alice.edited.query();

    expect(authored).toEqual(edited);
    expect(authored.author).toBe(gabe.id);
    expect(authored.editor).toBe(alice.id);
    expect(await alice.authored.query()).toEqual([]);
  });
});

describe("errors", () => {
  class Table extends Type {
    static connection = Memory.new();
  }

  it("will throw if no relationship found", async () => {
    class User extends Table {
      static table = "user"
      articles = many(Article)
    }

    class Article extends Table {
      static table = "article"
    }

    const gabe = await User.new({});

    expect(() => gabe.articles).toThrow("Did you forget to use one(Article) in this model?");
  });

  it("will throw if relationship is ambiguous", async () => {
    class User extends Table {
      static table = "user";
      posts = many(Post);
    }

    class Post extends Table {
      static table = "post";
      author = one(User);
      editor = one(User);
    }

    const user = await User.new({});

    expect(() => user.posts).toThrow("There are multiple relationships, you will need to specify which one to use.");
  });

  it("will throw if bad property given", async () => {
    class User extends Table {
      static table = "user"
      // @ts-expect-error
      articles = many(Article, "foobar")
    }

    class Article extends Table {
      static table = "article"
    }

    const gabe = await User.new({});

    expect(() => gabe.articles).toThrow("Field foobar does not exist on Article");
  });
});
