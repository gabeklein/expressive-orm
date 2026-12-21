import { Model, set } from '@expressive/mvc';
import { event } from '@expressive/mvc/observable';
import v8 from 'node:v8';
import vm from 'node:vm';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import { num, str } from './fields';
import { Memory } from './memory';
import { one } from './one';
import { Type } from './Type';
import { asc, desc, isLike } from './where';

function tables(){
  const select = vi.fn();

  class Counted extends Memory {
    select(...args: Parameters<Memory["select"]>){
      return select() || super.select(...args);
    }
  }

  class Table extends Type {
    static connection = Counted.new();
  }

  class Author extends Table {
    static table = "author";
    name = str();
  }

  class Note extends Table {
    static table = "note";
    author = one(Author);
    text = str();
    kind = str({ fallback: "memo" });
    rank = num({ fallback: 0 });
  }

  return { Author, Note, select };
}

async function seeded(){
  const { Author, Note, select } = tables();
  const ann = await Author.new({ name: "Ann" });
  const bob = await Author.new({ name: "Bob" });
  const rows = [["A", ann, "memo", 10], ["B", ann, "todo", 20], ["C", ann, "memo", 30], ["D", bob, "memo", 40]] as const;

  for (const [text, author, kind, rank] of rows)
    await Note.insert({ text, author: author.id, kind, rank });

  select.mockClear();

  return { Author, Note, ann, bob, select };
}

async function settled<T>(read: () => T): Promise<T> {
  for (let tries = 0;; tries++)
    try {
      return read();
    }
    catch (thrown) {
      if (!(thrown instanceof Promise) || tries > 5)
        throw thrown;

      await thrown;
    }
}

const tick = (ms?: number) => new Promise(resolve => setTimeout(resolve, ms));
const texts = (notes: { text: string }[]) => notes.map(x => x.text);

describe("where", () => {
  it("will select nothing until it is read", async () => {
    const { Note, ann, select } = await seeded();
    const notes = Note.where({ author: ann, id: asc() });

    expect(Array.isArray(notes)).toBe(true);
    expect(select).not.toHaveBeenCalled();

    expect(await notes.count()).toBe(3);
    expect((await notes.one({ kind: "todo" })).text).toBe("B");
    expect(await notes.one({ kind: "none" }, false)).toBeUndefined();
    expect(await notes.one(false)).toBe(await notes.one());
    expect(await notes.where({ kind: "none" }).one(false)).toBeUndefined();
    expect(() => notes.length).toThrow(Promise);
  })

  it("will resolve the loaded list when awaited", async () => {
    const { Note, ann, select } = await seeded();
    const lazy = Note.where({ author: ann, id: asc() });
    const notes = await lazy;

    expectTypeOf(notes).toEqualTypeOf<Type.List<InstanceType<typeof Note>, "author">>();
    expect(notes).toBe(lazy);
    expect(texts(notes)).toEqual(["A", "B", "C"]);
    expect(notes[0]).toBe(await Note.get(notes[0].id));
    expect(await lazy).toBe(lazy);
    expect("then" in lazy).toBe(false);
    expect(select).toHaveBeenCalledTimes(1);
  })

  it("will suspend a read until it loads", async () => {
    const { Note, ann, select } = await seeded();
    const notes = Note.where({ author: ann, id: asc() });

    expect(() => notes[0]).toThrow(Promise);
    expect(await settled(() => notes.length)).toBe(3);
    expect(notes[0].text).toBe("A");
    expect(select).toHaveBeenCalledTimes(1);
  })

  it("will be shaped as an array", async () => {
    const { Note, ann } = await seeded();
    const notes = await Note.where({ author: ann, id: asc() });

    expect(notes.length).toBe(3);
    expect(notes.reduce((all, x) => all + x.text, "")).toBe("ABC");
    expect(notes.map(x => x.text).constructor).toBe(Array);
    expect(notes.filter(x => x.kind == "memo").constructor).toBe(Array);
    expect([...notes]).toHaveLength(3);
  })

  it("will match every row for true", async () => {
    const { Note } = await seeded();

    expect(await Note.where(true)).toHaveLength(4);
    expect(await Note.where({})).toHaveLength(4);
    expectTypeOf(Note.where(true)).toMatchTypeOf<Type.List<InstanceType<typeof Note>>>();
  })

  it("will throw without a filter", async () => {
    const { Note } = await seeded();

    // @ts-expect-error
    expect(() => Note.where()).toThrow("Note.where() needs a filter - pass true for every row.");
    // @ts-expect-error
    expect(() => Note.where(true).where(undefined)).toThrow("Note.where() needs a filter");
  })

  it("will load no more than its limit", async () => {
    const { Note, select } = await seeded();

    expect(texts(await Note.where({ id: asc() }, 2))).toEqual(["A", "B"]);
    expect(texts(await Note.where(true, 1))).toEqual(["D"]);
    expect(select).toHaveBeenCalledTimes(2);
    expect(await Note.where(true, 0)).toHaveLength(0);
    expect(select).toHaveBeenCalledTimes(2);
  })

  it("will narrow to another list", async () => {
    const { Note, ann, bob, select } = await seeded();
    const notes = Note.where({ author: ann, id: asc() }, 2);
    const memos = notes.where({ kind: "memo" });

    expectTypeOf(memos).toMatchTypeOf<Type.List<InstanceType<typeof Note>, "author" | "kind">>();
    expect(select).not.toHaveBeenCalled();
    expect(texts(await memos)).toEqual(["A", "C"]);
    expect(texts(await notes.where(true))).toEqual(["A", "B"]);
    expect(texts(await notes.where({ author: bob }))).toEqual(["A", "B"]);
    expect(texts(await notes.where({ text: isLike("C%") }, 5))).toEqual(["C"]);
    expect(() => notes.length).toThrow(Promise);
  })

  it("will read its rows through query", async () => {
    const { Note, ann } = await seeded();
    const notes = Note.where({ author: ann, id: asc() }, 2);
    const rows = await notes.query();

    expect(rows.map(x => x.text)).toEqual(["A", "B"]);
    expect(Object.isFrozen(rows[0])).toBe(true);
    expect((await notes.query({ kind: "memo" }, 5)).map(x => x.text)).toEqual(["A", "C"]);
    expect((await notes.query({}, 5, rows[0])).map(x => x.text)).toEqual(["B", "C"]);
  })

  it("will read again after a failed load", async () => {
    const { Note, select } = await seeded();
    const notes = Note.where({ id: asc() });

    select.mockReturnValueOnce(Promise.reject(new Error("offline")));

    await expect(notes).rejects.toThrow("offline");
    expect(texts(await notes)).toEqual(["A", "B", "C", "D"]);
  })
})

describe("following", () => {
  async function watched(){
    const all = await seeded();
    const { Note, ann } = all;

    class Page extends Model {
      notes = set(() => Note.where({ author: ann, id: asc() }));
    }

    const page = Page.new();
    const seen: string[][] = [];
    const first: string[] = [];

    await settled(() => page.notes);

    page.get(current => {
      seen.push(texts(current.notes));
    });

    page.get(current => {
      first.push(current.notes[0].text);
    });

    return { ...all, page, seen, first };
  }

  it("will hold the list in a field", async () => {
    const { Note, page } = await watched();

    expectTypeOf(page.notes).toEqualTypeOf<Type.List<InstanceType<typeof Note>, "author">>();
    expect(texts(page.notes)).toEqual(["A", "B", "C"]);
  })

  it("will update readers of a changed member", async () => {
    const { page, seen, first } = await watched();

    await page.notes[1].set({ text: "B2" });
    await tick();

    expect(seen).toEqual([["A", "B", "C"], ["A", "B2", "C"]]);
    expect(first).toEqual(["A"]);
  })

  it("will drop a deleted member", async () => {
    const { page, seen, first } = await watched();

    await page.notes[0].delete();
    await tick();

    expect(seen).toEqual([["A", "B", "C"], ["B", "C"]]);
    expect(first).toEqual(["A", "B"]);
  })

  it("will not follow a row written elsewhere", async () => {
    const { Note, ann, seen } = await watched();

    await Note.new({ text: "E", author: ann.id });
    await tick();

    expect(seen).toEqual([["A", "B", "C"]]);
  })

  it("will let go of a list nothing holds", async () => {
    const { Note, ann } = await seeded();
    const [first, second] = await Note.load({ author: ann, id: asc() });

    v8.setFlagsFromString("--expose-gc");

    const collect = vm.runInNewContext("gc") as () => void;
    const listeners = (entity: object) => {
      const key = Object.getOwnPropertySymbols(entity).find(x => x.description == "Observer")!;
      return (entity as any)[key].listeners.size as number;
    };
    const before = [listeners(first), listeners(second)];

    await (async () => {
      for (let i = 0; i < 20; i++)
        await Note.where({ author: ann });
    })();

    expect(listeners(first)).toBe(before[0] + 20);

    await tick();
    collect();
    event(first, "text");

    expect(listeners(first)).toBe(before[0]);

    for (let i = 0; i < 20 && listeners(second) > before[1]; i++) {
      await tick(10);
      collect();
    }

    expect(listeners(second)).toBe(before[1]);
  })
})

describe("insert", () => {
  async function setup<L extends { text: string }[]>(where: (all: Awaited<ReturnType<typeof seeded>>) => L & PromiseLike<L>){
    const all = await seeded();

    class Page extends Model {
      notes = set(() => where(all));
    }

    const page = Page.new();
    const seen: string[][] = [];

    await settled(() => page.notes);

    page.get(current => {
      seen.push(texts(current.notes));
    });

    return { ...all, page, seen };
  }

  it("will insert values through the filter", async () => {
    const { Note, ann, page, seen } = await setup(({ Note, ann }) => Note.where({ author: ann, kind: "todo" }));
    const note = await page.notes.insert({ text: "E" });

    await tick();

    expect(note).toBeInstanceOf(Note);
    expect(note.columns).toMatchObject({ text: "E", author: ann.id, kind: "todo" });
    expect(seen).toEqual([["B"], ["E", "B"]]);
  })

  it("will place a member by an ascending order", async () => {
    const { page, seen } = await setup(({ Note, ann }) => Note.where({ author: ann, rank: asc() }));

    await page.notes.insert({ text: "E", rank: 20 });
    await page.notes.insert({ text: "F", rank: 99 });
    await tick();

    expect(seen.pop()).toEqual(["A", "B", "E", "C", "F"]);
  })

  it("will place a member by a descending order", async () => {
    const { page, seen } = await setup(({ Note, ann }) => Note.where({ author: ann, rank: desc() }));

    await page.notes.insert({ text: "E", rank: 20 });
    await page.notes.insert({ text: "F", rank: 1 });
    await tick();

    expect(seen.pop()).toEqual(["C", "E", "B", "A", "F"]);
  })

  it("will place a member first under more than one order", async () => {
    const { page, seen } = await setup(({ Note, ann }) => Note.where({ author: ann, kind: asc(), rank: asc() }));

    await page.notes.insert({ text: "E", rank: 99 });
    await tick();

    expect(seen.pop()).toEqual(["E", "A", "C", "B"]);
  })

  it("will add an entity as it is", async () => {
    const { Note, bob, page, seen } = await setup(({ Note, ann }) => Note.where({ author: ann, kind: "todo" }));
    const other = await Note.new({ text: "F", author: bob.id });

    expect(await page.notes.insert(other)).toBe(other);
    expect(await page.notes.insert(other)).toBe(other);
    await tick();

    expect(seen).toEqual([["B"], ["F", "B"]]);

    await other.delete();
    await tick();

    expect(seen).toEqual([["B"], ["F", "B"], ["B"]]);
  })

  it("will hold nothing to add to before it loads", async () => {
    const { Note, ann, select } = await seeded();
    const todos = Note.where({ author: ann, kind: "todo", id: asc() });
    const note = await todos.insert({ text: "E" });

    expect(note.kind).toBe("todo");
    expect(select).not.toHaveBeenCalled();
    expect(texts(await todos)).toEqual(["B", "E"]);
  })

  it("will add once when inserted while it loads", async () => {
    const { Note, ann } = await seeded();
    const todos = Note.where({ author: ann, kind: "todo", id: asc() });
    const loading = settled(() => todos.length);

    await todos.insert({ text: "E" });
    await loading;

    expect(texts(todos).sort()).toEqual(["B", "E"]);
  })

  it("will leave the list as it was when an insert fails", async () => {
    const { page, seen } = await setup(({ Note, ann }) => Note.where({ author: ann, kind: "todo" }));

    await expect(page.notes.insert({} as { text: string })).rejects.toThrow("Missing required field: text");
    await tick();

    expect(seen).toEqual([["B"]]);
  })
})
