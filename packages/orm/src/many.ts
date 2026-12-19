import { def } from "@expressive/mvc";

import { getRelated } from "./one";
import Type from "./Type";

type Related<T> = {
  [K in Exclude<keyof T, keyof Type>]-?: T[K] extends Type | undefined ? K : never;
}[Exclude<keyof T, keyof Type>];

/** A `many()` field - a `Type.Query` of the rows relating to the entity, its `insert` filling the relation. */
interface Many<T extends Type, K extends keyof T> extends Type.Query<T, K> {}

/**
 * The rows of another class that relate to this entity - a query scoped to it.
 *
 * Finds the `one()` on `Class` pointing here; name it with `field` when there is more than one.
 * Not a column - nothing is selected until it is awaited, iterated or read through `load()`, `one()` or `count()`. Awaited, it resolves rows; `insert()` fills the relation.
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

        return handle = (Class.query as Function).call(Class, { [fk]: subject.id }) as Many<T, K>;
      }
    };
  }) as Many<T, K>;
}

export { many };
export type { Many };
