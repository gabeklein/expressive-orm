import { Model, set } from '@expressive/mvc';
import { describe, expect, expectTypeOf, it } from 'vitest';

import { num, str } from './fields';
import { list } from './list';
import { many } from './many';
import { Memory } from './memory';
import { one } from './one';
import { Type } from './Type';
import { asc } from './where';

function tables(){
  class Table extends Type {
    static connection = Memory.new();
  }

  class Author extends Table {
    static table = "author";
    name = str();
    notes = many(Note);
  }

  class Note extends Table {
    static table = "note";
    author = one(Author);
    text = str();
    kind = str({ fallback: "memo" });
    rank = num({ fallback: 0 });
  }

  return { Author, Note };
}

async function seeded(){
  const { Author, Note } = tables();
  const ann = await Author.new({ name: "Ann" });
  const bob = await Author.new({ name: "Bob" });

  for (const [text, author, kind] of [["A", ann, "memo"], ["B", ann, "todo"], ["C", ann, "memo"], ["D", bob, "memo"]] as const)
    await Note.insert({ text, author: author.id, kind });

  return { Author, Note, ann, bob };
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

const tick = () => new Promise(resolve => setTimeout(resolve));
const texts = (notes: { text: string }[]) => notes.map(x => x.text);

describe("list", () => {
  it("will hold the entities of a query", async () => {
    const { Note, ann } = await seeded();

    class Page extends Model {
      notes = list(() => ann.notes.query({ id: asc() }));
    }

    const page = Page.new();
    const notes = await settled(() => page.notes);

    expectTypeOf(notes).toEqualTypeOf<Type.List<InstanceType<typeof Note>, "author">>();
    expect(texts(notes)).toEqual(["A", "B", "C"]);
    expect(notes[0]).toBe(await Note.get(notes[0].id));
    expect(page.notes).toBe(notes);
  })

  it("will be shaped as an array", async () => {
    const { ann } = await seeded();

    class Page extends Model {
      notes = list(() => ann.notes.query({ id: asc() }));
    }

    const page = Page.new();
    const notes = await settled(() => page.notes);
    const mapped = notes.map(x => x.text);

    expect(Array.isArray(notes)).toBe(true);
    expect(notes.length).toBe(3);
    expect(notes.reduce((all, x) => all + x.text, "")).toBe("ABC");
    expect(mapped.constructor).toBe(Array);
    expect(notes.filter(x => x.kind == "memo").constructor).toBe(Array);
    expect([...notes]).toHaveLength(3);
  })

  it("will hold the entities of a class", async () => {
    const { Author } = await seeded();

    class Page extends Model {
      authors = list(() => Author);
    }

    const page = Page.new();
    const authors = await settled(() => page.authors);
    const cat = await authors.insert({ name: "Cat" });

    expectTypeOf(authors).toEqualTypeOf<Type.List<InstanceType<typeof Author>, never>>();
    expect(authors.map(x => x.name)).toEqual(["Cat", "Bob", "Ann"]);
    expect(cat).toBeInstanceOf(Author);
  })

  it("will be null without a source", async () => {
    const { Author } = await seeded();

    class Page extends Model {
      author?: InstanceType<typeof Author> = undefined;
      notes = list(() => this.author && this.author.notes);
    }

    const page = Page.new();

    expectTypeOf(page.notes).toBeNullable();
    expect(page.notes).toBeNull();
  })

  it("will read the instance when it loads", async () => {
    const { ann } = await seeded();

    class Page extends Model {
      kind = "memo";
      notes = list(() => ann.notes.query({ kind: this.kind, id: asc() }));
    }

    class Todos extends Page {
      kind = "todo";
    }

    const page = Page.new();
    const todos = Todos.new();

    expect(texts(await settled(() => page.notes))).toEqual(["A", "C"]);
    expect(texts(await settled(() => todos.notes))).toEqual(["B"]);
  })

  it("will wait for a field its factory reads", async () => {
    const { Author } = await seeded();

    class Page extends Model {
      author = set(() => Author.one({ name: "Bob" }));
      notes = list(() => this.author.notes);
    }

    const page = Page.new();

    expect(texts(await settled(() => page.notes))).toEqual(["D"]);
  })

  it("will reject as its load does", async () => {
    const { Note } = await seeded();

    class Page extends Model {
      // @ts-expect-error
      notes = list(() => Note.query({ nope: 1 }, 2, { id: 1 }));
    }

    const page = Page.new();

    await expect(settled(() => page.notes)).rejects.toThrow("resumed after a row needs an offset to load");
  })
})

describe("updates", () => {
  async function watched(){
    const { Note, ann, bob } = await seeded();

    class Page extends Model {
      notes = list(() => ann.notes.query({ id: asc() }));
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

    return { Note, ann, bob, page, seen, first };
  }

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
    expect(page.notes.length).toBe(2);
  })

  it("will not follow a row written elsewhere", async () => {
    const { Note, ann, page, seen } = await watched();

    await Note.new({ text: "E", author: ann.id });
    await tick();

    expect(seen).toEqual([["A", "B", "C"]]);
    expect(page.notes.length).toBe(3);
  })

  it("will stop following once its model is destroyed", async () => {
    const { page } = await watched();
    const { notes } = page;
    const [first] = notes;

    page.set(null);
    await first.delete();

    expect(notes).toHaveLength(3);
  })
})

describe("insert", () => {
  async function setup(){
    const all = await seeded();
    const { ann } = all;

    class Page extends Model {
      notes = list(() => ann.notes.query({ kind: "todo" }));
    }

    const page = Page.new();
    const seen: string[][] = [];

    await settled(() => page.notes);

    page.get(current => {
      seen.push(texts(current.notes));
    });

    return { ...all, page, seen };
  }

  it("will insert values through the query", async () => {
    const { Note, ann, page, seen } = await setup();
    const note = await page.notes.insert({ text: "E" });

    await tick();

    expect(note).toBeInstanceOf(Note);
    expect(note.columns).toMatchObject({ text: "E", author: ann.id, kind: "todo" });
    expect(seen).toEqual([["B"], ["E", "B"]]);
  })

  it("will add an entity as it is", async () => {
    const { Note, bob, page, seen } = await setup();
    const other = await Note.new({ text: "F", author: bob.id });

    expect(await page.notes.insert(other)).toBe(other);
    expect(await page.notes.insert(other)).toBe(other);
    await tick();

    expect(seen).toEqual([["B"], ["F", "B"]]);

    await other.delete();
    await tick();

    expect(seen).toEqual([["B"], ["F", "B"], ["B"]]);
  })

  it("will leave the list as it was when an insert fails", async () => {
    const { page, seen } = await setup();

    // @ts-expect-error
    await expect(page.notes.insert({})).rejects.toThrow("Missing required field: text");
    await tick();

    expect(seen).toEqual([["B"]]);
  })
})
