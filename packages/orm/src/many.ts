import { def } from "@expressive/mvc";

import { getRelated } from "./one";
import Type from "./Type";

type Related<T> = {
  [K in Exclude<keyof T, keyof Type>]-?: T[K] extends Type | undefined ? K : never;
}[Exclude<keyof T, keyof Type>];

/**
 * A `many()` field - the `Type.List` of the entities relating to this one, loaded on first use.
 *
 * Awaitable until loaded, resolving the list itself.
 */
interface Many<T extends Type, K extends keyof T> extends Type.List<T, K>, PromiseLike<Type.List<T, K>> {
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
function many<T extends Type, K extends keyof T = Related<T>>(Class: Type.Class<T>, field?: K){
  return def((key, subject: Type) => {
    let handle: Many<T, K> | undefined;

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

        const list = (Class.where as Function).call(Class, { [fk]: subject.id }) as Many<T, K>;

        Object.defineProperty(list, "load", {
          value: (where?: Type.Filter<T>, limit?: number, offset?: number) =>
            (Class.load as Function).call(Class, { ...where, [fk]: subject.id }, limit, offset)
        });

        return handle = list;
      }
    };
  }) as Many<T, K>;
}

export { many };
export type { Many };
