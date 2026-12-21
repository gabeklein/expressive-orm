import { def } from "@expressive/mvc";

import { getRelated } from "./one";
import Type, { type Fills, held, narrow } from "./Type";

type Related<T> = {
  [K in Exclude<keyof T, keyof Type>]-?: T[K] extends Type | undefined ? K : never;
}[Exclude<keyof T, keyof Type>];

/**
 * A `many()` field - the `Type.List` of the entities relating to this one, loaded on first use.
 *
 * Awaitable until loaded, resolving the list itself.
 */
interface Many<T extends Type, K extends PropertyKey> extends Type.List<T, K>, PromiseLike<Type.List<T, K>> {
  /** @deprecated Await the relation, or `where()` on it, for its entities. */
  load(where?: Type.Filter<T>, limit?: number, offset?: number): Promise<T[]>;
}

/**
 * The entities of another class that relate to this one - a list kept for the entity's life.
 *
 * Finds the `one()` on `Class` pointing here; name it with `field` when there is more than one.
 * Not a column - nothing is selected until the list is awaited or read. `where`, `query`, `one` and `count` read without loading it; `insert()` fills the relation.
 *
 * @example
 * posts = many(Post);
 */
function many<T extends Type, K extends keyof T = Related<T>>(Class: Type.Class<T>, field?: K): Many<T, K>;
/**
 * The related entities a filter narrows and orders - the list, and everything read through it.
 *
 * `insert()` fills the filter's plain values beside the relation.
 *
 * @example
 * posts = many(Post, { id: asc() });
 */
function many<T extends Type, F extends Type.Filter<T>, K extends keyof T = Related<T>>(Class: Type.Class<T>, where: F & Type.Filter<T>): Many<T, K | Fills<F>>;
/** The related entities through a named relation, narrowed and ordered by a filter. */
function many<T extends Type, F extends Type.Filter<T>, K extends keyof T = Related<T>>(Class: Type.Class<T>, field: K, where: F & Type.Filter<T>): Many<T, K | Fills<F>>;
function many<T extends Type>(Class: Type.Class<T>, field?: PropertyKey | Type.Filter<T>, where?: Type.Filter<T>){
  if (typeof field == "object") {
    where = field;
    field = undefined;
  }

  return def((key, subject: Type) => {
    let handle: Many<T, any> | undefined;

    return {
      enumerable: false,
      set: false,
      get() {
        if (handle)
          return handle;

        const { fields } = Class;
        const fk = String(field || getRelated(Class, subject.constructor as Type.Class));

        if (!fields.has(fk))
          throw new Error(`Field ${fk} does not exist on ${Class.name}`);

        const scope = narrow({ [fk]: subject.id }, where);
        const list = held(Class, scope, undefined, true) as unknown as Many<T, any>;

        Object.defineProperty(list, "load", {
          value: (more?: Type.Filter<T>, limit?: number, offset?: number) =>
            (Class.load as Function).call(Class, narrow(scope, more), limit, offset)
        });

        return handle = list;
      }
    };
  });
}

export { many };
export type { Many };
