import { Model } from '@expressive/mvc';
import { listener } from '@expressive/mvc/observable';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import { num, str } from './fields';
import { Memory } from './memory';
import { one } from './one';
import { many } from './many';
import { Type } from './Type';
import { asc, desc } from './where';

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
    expect(await alice.profiles.one(false)).toBe(Profile.get(2));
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

  it("will insert through a narrower list", async () => {
    await ready;
    const alice = await User.get(2);
    const drafts = alice.profiles.where({ bio: "Draft" });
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

describe("declared filter", () => {
  class Table extends Type {
    static connection = Memory.new();
  }

  class Payment extends Table {
    static table = "payment";
    attorney = one(Attorney);
    handler = one(Attorney, null);
    amount = num();
    kind = str({ fallback: "fee" });
  }

  class Attorney extends Table {
    static table = "attorney";
    name = str();
    payments = many(Payment, "attorney", { amount: desc() });
    refunds = many(Payment, "attorney", { kind: "refund", id: asc() });
    handled = many(Payment, "handler");
  }

  class Note extends Table {
    static table = "note";
    payment = one(Payment);
    text = str();
  }

  class Receipt extends Payment {
    notes = many(Note, { text: asc() });
  }

  const ready = (async () => {
    const ann = await Attorney.new({ name: "Ann" });
    const bob = await Attorney.new({ name: "Bob" });

    for (const [amount, kind, attorney] of [[20, "fee", ann], [50, "refund", ann], [30, "fee", ann], [10, "refund", ann], [99, "refund", bob]] as const)
      await Payment.insert({ amount, kind, attorney: attorney.id, handler: bob.id });

    return { ann, bob };
  })();

  const amounts = (list: { amount: number }[]) => list.map(x => x.amount);

  it("will order the relation", async () => {
    const { ann } = await ready;

    expectTypeOf(ann.payments).toMatchTypeOf<Type.List<Payment, "attorney">>();
    expect(amounts(await ann.payments)).toEqual([50, 30, 20, 10]);
    expect((await ann.payments.one()).amount).toBe(50);
    expect((await ann.payments.query({}, 2)).map(x => x.amount)).toEqual([50, 30]);
  });

  it("will narrow the relation", async () => {
    const { ann, bob } = await ready;

    expectTypeOf(ann.refunds).toMatchTypeOf<Type.List<Payment, "attorney" | "kind">>();
    expect(amounts(await ann.refunds)).toEqual([50, 10]);
    expect(await ann.refunds.count()).toBe(2);
    expect(amounts(await ann.refunds.load({ amount: 10 }))).toEqual([10]);
    expect(await bob.handled.count()).toBe(5);
  });

  it("will fill its plain values on insert", async () => {
    const { ann } = await ready;
    const refunds = await ann.refunds;
    const added = await refunds.insert({ amount: 5 });

    expect(added.columns).toMatchObject({ attorney: ann.id, kind: "refund", amount: 5 });
    expect(amounts(refunds)).toEqual([50, 10, 5]);
    await expect(refunds.insert({ amount: 1, kind: "fee" })).rejects.toThrow("Payment.insert() was given kind");

    await added.delete();
  });

  it("will place an insert by the declared order", async () => {
    const { ann } = await ready;
    const payments = await ann.payments;
    const added = await payments.insert({ amount: 25 });

    expect(amounts(payments)).toEqual([50, 30, 25, 20, 10]);

    await added.delete();
  });

  it("will take a filter without a field", async () => {
    const { ann } = await ready;
    const receipt = await Receipt.one({ attorney: ann.id, amount: 50 });

    await receipt.notes.insert({ text: "b" });
    await receipt.notes.insert({ text: "a" });

    expect((await receipt.notes).map(x => x.text)).toEqual(["a", "b"]);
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

describe("renewal", () => {
  async function seeded(){
    const select = vi.fn();

    class Counted extends Memory {
      select(...args: Parameters<Memory["select"]>){
        return select(args[0]) || super.select(...args);
      }
    }

    class Table extends Type {
      static connection = Counted.new();
    }

    class Note extends Table {
      static table = "note";
      author = one(Author);
      text = str();
    }

    class Author extends Table {
      static table = "author";
      name = str();
      notes = many(Note, { id: asc() });
    }

    const ann = await Author.new({ name: "Ann" });

    for (const text of ["A", "B"])
      await Note.insert({ text, author: ann.id });

    const seen: string[][] = [];
    const read = () => ann.get(current => {
      seen.push(current.notes.map(x => x.text));
    });

    select.mockClear();
    vi.useFakeTimers({ toFake: ["Date"] });

    return { Table, Note, ann, select, seen, read };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const tick = () => new Promise(resolve => setTimeout(resolve));
  const aged = () => vi.advanceTimersByTime(1000);

  it("will select again when a reader returns", async () => {
    const { Table, ann, select, seen, read } = await seeded();

    read()();
    await tick();
    read()();
    await tick();

    expect(select).toHaveBeenCalledTimes(1);

    await Table.connection.insert("note", { text: "C", author_id: ann.id });
    aged();
    read();

    expect(seen).toEqual([["A", "B"], ["A", "B"]]);

    await tick();

    expect(seen).toEqual([["A", "B"], ["A", "B"], ["A", "B", "C"]]);
    expect(select).toHaveBeenCalledTimes(2);
  });

  it("will not select again for the reader which loaded it", async () => {
    const { select, seen, read } = await seeded();

    read();
    await tick();

    expect(seen).toEqual([["A", "B"]]);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("will select again after a reader which stayed through the load", async () => {
    const { ann, select, read } = await seeded();
    const stop = listener(ann.notes, () => {});

    read()();
    await tick();
    stop();
    aged();
    read();
    await tick();

    expect(select).toHaveBeenCalledTimes(2);
  });

  it("will not select again for a reader arriving soon after it loads", async () => {
    const { ann, select, read } = await seeded();

    await ann.notes;
    vi.advanceTimersByTime(999);
    read();
    await tick();

    expect(select).toHaveBeenCalledTimes(1);
  });

  it("will not select again while a reader stays", async () => {
    const { ann, select, seen, read } = await seeded();

    read();
    await tick();
    read();
    await ann.notes[0].set({ text: "A2" });
    await tick();

    expect(seen).toEqual([["A", "B"], ["A", "B"], ["A2", "B"], ["A2", "B"]]);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("will not select again for a read nothing observes", async () => {
    const { ann, select } = await seeded();

    await ann.notes;
    aged();

    expect(ann.notes.length).toBe(2);
    expect(ann.notes[0].text).toBe("A");
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("will not select again for a reader which reads no member", async () => {
    const { ann, select } = await seeded();

    await ann.notes;
    aged();
    ann.get(current => void current.notes)();

    expect(ann.notes.length).toBe(2);

    ann.get(current => void current.notes.where({ text: "A" }));
    await tick();

    expect(select).toHaveBeenCalledTimes(1);
  });

  it("will select again if a write lands during the select", async () => {
    const { ann, select, read } = await seeded();
    const [first, second] = await ann.notes;

    aged();
    select.mockImplementationOnce(async () => {
      await first.set({ text: "A2" });

      return [
        { id: first.id, author_id: ann.id, text: "A" },
        { id: second.id, author_id: ann.id, text: "B" }
      ];
    });
    read();
    await tick();

    expect(first.text).toBe("A2");
    expect(select).toHaveBeenCalledTimes(3);
  });

  it("will report a reader which throws", async () => {
    const { Table, ann, read } = await seeded();
    const failed = vi.spyOn(console, "error").mockImplementation(() => {});

    await ann.notes;
    aged();
    await Table.connection.insert("note", { text: "C", author_id: ann.id });
    listener(ann.notes, key => {
      if (key === "length")
        throw new Error("reader failed");
    });
    read();
    await tick();

    expect(ann.notes.length).toBe(3);
    expect(failed).toHaveBeenCalledWith(new Error("reader failed"));
  });

  it("will select once for readers arriving together", async () => {
    const { ann, select, read } = await seeded();

    await ann.notes;
    aged();
    read()();
    read()();
    read();
    await tick();

    expect(select).toHaveBeenCalledTimes(2);
  });

  it("will not update a reader when nothing changed", async () => {
    const { ann, seen, read } = await seeded();

    await ann.notes;
    aged();
    read();
    await tick();

    expect(seen).toEqual([["A", "B"]]);
  });

  it("will drop a member no longer found", async () => {
    const { ann, select, seen, read } = await seeded();
    const [first, second] = await ann.notes;

    aged();

    select.mockResolvedValueOnce([{ id: second.id, author_id: ann.id, text: "B" }]);
    read();
    await tick();

    expect(seen).toEqual([["A", "B"], ["B"]]);

    await first.set({ text: "A2" });
    await tick();

    expect(seen).toEqual([["A", "B"], ["B"]]);
  });

  it("will load again if the select fails", async () => {
    const { ann, select, seen, read } = await seeded();

    await ann.notes;
    aged();
    select.mockRejectedValueOnce(new Error("offline"));
    read();
    await tick();

    expect(seen).toEqual([["A", "B"], ["A", "B"]]);
    expect(select).toHaveBeenCalledTimes(3);
  });

  it("will reject readers if the select keeps failing", async () => {
    const { ann, select, read } = await seeded();
    const [first] = await ann.notes;

    aged();
    select.mockRejectedValue(new Error("offline"));
    read()();
    await tick();

    expect(() => ann.notes.length).toThrow(expect.any(Promise));
    await expect(ann.notes).rejects.toThrow("offline");

    select.mockReset();
    await first.set({ text: "A2" });

    expect((await ann.notes).map(x => x.text)).toEqual(["A2", "B"]);
  });

  it("will wait for a select in flight to insert", async () => {
    const { Table, ann, read } = await seeded();

    await ann.notes;
    aged();
    await Table.connection.insert("note", { text: "C", author_id: ann.id });
    read();

    await ann.notes.insert({ text: "D" });

    expect(ann.notes.map(x => x.text)).toEqual(["A", "B", "C", "D"]);
  });

  it("will not select again for a list outside a relation", async () => {
    const { Note, ann, select } = await seeded();
    const notes = await Note.where({ author: ann });

    class Page extends Model {
      notes = notes;
    }

    const page = Page.new();

    page.get(current => void current.notes.length)();
    page.get(current => void current.notes.length);
    await tick();

    expect(select).toHaveBeenCalledTimes(1);
  });
});
