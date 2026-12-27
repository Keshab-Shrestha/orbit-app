import type { OrbitArea, CrudApi } from "./orbitApi";
import type { MockBus } from "./mockBus";
import type { Id } from "./types";

/** The error every OrbitApi call rejects with for an unknown id. */
export function orbitNotFound(area: OrbitArea, id: Id): Error {
  return new Error(`Orbit: no ${area} item with id "${id}".`);
}

export interface MockCollection<T extends { readonly id: Id }> {
  /** Current rows. Replaced, never mutated. */
  readonly rows: () => ReadonlyArray<T>;
  readonly replace: (id: Id, next: (row: T) => T) => T;
  readonly add: (row: T) => T;
  readonly drop: (id: Id) => void;
  readonly newId: () => Id;
}

/** A list in memory with immutable updates and change events. */
export function createMockCollection<T extends { readonly id: Id }>(
  area: OrbitArea,
  seed: ReadonlyArray<T>,
  bus: MockBus,
): MockCollection<T> {
  let rows: ReadonlyArray<T> = structuredClone([...seed]);
  let counter = rows.length;
  const find = (id: Id) => {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) throw orbitNotFound(area, id);
    return row;
  };
  return {
    rows: () => rows,
    replace(id, next) {
      const updated = next(find(id));
      rows = rows.map((row) => (row.id === id ? updated : row));
      bus.emit({ area, type: "updated", id });
      return updated;
    },
    add(row) {
      rows = [...rows, row];
      bus.emit({ area, type: "created", id: row.id });
      return row;
    },
    drop(id) {
      find(id);
      rows = rows.filter((row) => row.id !== id);
      bus.emit({ area, type: "deleted", id });
    },
    newId: () => `${area}-new-${++counter}`,
  };
}

/** The five CRUD calls on top of a collection. `build` makes a row from a create input. */
export function crudFor<T extends { readonly id: Id }, TNew>(
  collection: MockCollection<T>,
  build: (input: TNew, id: Id) => T,
): CrudApi<T, TNew> {
  return {
    list: async () => collection.rows(),
    get: async (id) => collection.rows().find((row) => row.id === id) ?? null,
    create: async (input) => collection.add(build(input, collection.newId())),
    update: async (id, patch) =>
      collection.replace(id, (row) => ({ ...row, ...patch, id: row.id })),
    remove: async (id) => collection.drop(id),
  };
}
