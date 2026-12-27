import { useState } from "react";
import { usePrimaryEnvironmentId } from "../../state/environments";

function read(key: string) {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(value) && value.every((i) => typeof i === "string"))
      return new Set<string>(value);
  } catch {}
  return new Set<string>();
}
export function useCollection(name: string) {
  const env = usePrimaryEnvironmentId();
  const key = JSON.stringify(["orbit.collections.v1", env, name]);
  const [entry, store] = useState(() => ({ key, ids: read(key), session: false }));
  const ids = entry.key === key ? entry.ids : read(key);
  function save(next: Set<string>) {
    let session = !env;
    if (env)
      try {
        localStorage.setItem(key, JSON.stringify([...next]));
      } catch {
        session = true;
      }
    store({ key, ids: next, session });
  }
  function toggle(id: string) {
    const next = new Set(ids);
    if (!next.delete(id)) next.add(id);
    save(next);
  }
  return { ids, toggle, save, session: entry.key === key && entry.session };
}
