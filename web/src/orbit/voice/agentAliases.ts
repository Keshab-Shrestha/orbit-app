import { useSyncExternalStore } from "react";
import { normalizeSpeech } from "./voiceActions";

const change = "orbit-aliases";
function listen(refresh: () => void) {
  window.addEventListener(change, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(change, refresh);
    window.removeEventListener("storage", refresh);
  };
}

export function useAliases(environment: string | null) {
  const key = "orbit.voice.aliases." + environment;
  const get = () => {
    try {
      return environment ? localStorage.getItem(key) ?? "[]" : "[]";
    } catch {
      return "[]";
    }
  };
  const raw = useSyncExternalStore(listen, get, () => "[]");
  const aliases = new Map<string, string>();
  try {
    for (const entry of JSON.parse(raw)) {
      if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") {
        aliases.set(entry[0], entry[1]);
      }
    }
  } catch {
    aliases.clear();
  }
  function save(id: string, value: string, agents: readonly { id: string; name: string }[]) {
    const alias = value.trim();
    if (!environment || raw !== get()) return "Check the machine and try again.";
    if (alias && (!normalizeSpeech(alias) || alias.length > 48 || /[\r\n]/.test(alias))) return "Use a short name.";
    if (alias && agents.some(agent => agent.id !== id &&
        [agent.name, aliases.get(agent.id) ?? ""].some(name => normalizeSpeech(name) === normalizeSpeech(alias)))) {
      return "That name belongs to another teammate.";
    }
    const next = new Map(aliases);
    if (alias) next.set(id, alias);
    else next.delete(id);
    try {
      localStorage.setItem(key, JSON.stringify([...next]));
      window.dispatchEvent(new Event(change));
      return alias ? "Spoken name saved. " + alias : "Spoken name removed.";
    } catch {
      return "Could not save the spoken name.";
    }
  }
  return { aliases, save };
}
