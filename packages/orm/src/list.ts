import { Model, set } from "@expressive/mvc";
import { event, listener, observer, touch } from "@expressive/mvc/observable";

import Type from "./Type";

type Source<T extends Type, K extends PropertyKey> = Type.Query<T, K> | Type.Class<T>;

class Entities<T> extends Array<T> {
  static get [Symbol.species](){
    return Array;
  }
}

function collect<T extends Type>(source: Source<T, any>, items: T[], owner: Model): Type.List<T, any> {
  const raw = new Entities<T>();
  const stops = new Map<T, () => boolean>();

  const changed = (from: number) => {
    for (let index = from; index <= raw.length; index++)
      event(raw, String(index));

    event(raw, "length");
  };

  const link = (item: T) => {
    stops.set(item, listener(item, key => {
      const index = raw.indexOf(item);

      if (key === null) {
        stops.delete(item);
        raw.splice(index, 1);
        changed(index);
      }
      else if (typeof key == "string")
        event(raw, String(index));
    }));
  };

  const insert = async (entry: T | Type.Insert<T>) => {
    const item: T = entry instanceof Type ? entry : await (
      typeof source == "function" ? (source.new as Function).call(source, entry) : source.insert(entry)
    );

    if (!stops.has(item)) {
      raw.unshift(item);
      link(item);
      changed(0);
    }

    return item;
  };

  raw.push(...items);
  items.forEach(link);
  observer(raw, true);
  Object.defineProperty(raw, "insert", { value: insert });

  listener(owner, key => {
    if (key === null)
      stops.forEach(stop => stop());
  });

  return new Proxy(raw, {
    get(target, key, receiver){
      const value = Reflect.get(target, key, receiver);

      return typeof key == "symbol" ? value : touch(receiver, key, value);
    }
  }) as unknown as Type.List<T, any>;
}

/**
 * A field holding the entities of a query or a class, as an array that follows them.
 *
 * The factory runs once, on first read, and the field suspends until its entities load - `this` is the instance.
 * It returns a `Type.Query` or a class; with a falsy result the field is `null` and stays so. A factory that suspends on a pending field runs again once it resolves.
 * The value is one array for the life of the field: a change to a member updates readers of its slot, and a deleted member leaves.
 * A row written elsewhere does not join - only `insert` adds. Call in a field initializer of any Model.
 *
 * @example
 * posts = list(() => this.author.posts.query({ draft: true }));
 * users = list(() => User);
 */
function list<T extends Type, K extends PropertyKey = never>(factory: () => Source<T, K>): Type.List<T, K>;
/** A list field whose factory may have no source - `null` when it returns a falsy value. */
function list<T extends Type, K extends PropertyKey = never>(factory: () => Source<T, K> | null | undefined | false | 0 | ""): Type.List<T, K> | null;
function list<T extends Type>(factory: () => Source<T, any> | null | undefined | false | 0 | ""){
  return set(function (this: Model) {
    const source = factory.call(this);

    return source
      ? (source as Type.Query<T>).load().then(items => collect(source, items, this))
      : null;
  });
}

export { list };
