// The mock of the Apps area, for a plain browser tab. One small working app and one waiting proposal, so the page has something to show.
// The mock keeps the same rules as the Rust store for what a page may hold, so the demo refuses what the real service refuses.
import type { AppProposal, AppVersion, AppVersionPage, AppVersionSource, AppProposalPage, AppsApi, OrbitApp, OrbitAppPage } from "./appsTypes";
import type { MockBus } from "./mockBus";
import { OrbitApiError } from "./liveHttp";

const HTML_MAX = 200_000;
const VERSIONS_KEPT = 20;
const NOTES_MAX = 64;
const NOTE_VALUE_MAX = 16_000;
const NOTE_KEY_MAX = 100;

const COUNTER = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>:root{color-scheme:light dark}body{font:16px system-ui;margin:0;padding:24px;display:grid;gap:16px;justify-items:start}
button{font:inherit;padding:12px 20px;border-radius:10px;border:1px solid #8884;background:#8881;cursor:pointer}output{font-size:48px;font-weight:600}</style>
<h2>Counter</h2><output id="n">0</output><div><button id="up">Add one</button> <button id="zero">Reset</button></div>
<script>
const n=document.getElementById('n');let v=0;
const show=()=>{n.textContent=String(v)};
orbit.storage.get('count').then(s=>{v=Number(s)||0;show()});
document.getElementById('up').onclick=()=>{v++;show();orbit.storage.set('count',String(v))};
document.getElementById('zero').onclick=()=>{v=0;show();orbit.storage.remove('count')};
</script>`;

const TIMER = `<!doctype html><style>body{font:16px system-ui;padding:24px}</style><h2>Focus timer</h2><p>25:00</p>`;

const reaches = (html: string) => /fetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|importScripts|EventSource|@import|(?:src|href|data)\s*=\s*["']?\s*(?:https?:|\/\/)/i.test(html);

export function createAppsMock(bus: MockBus): AppsApi {
  const now = () => Date.now();
  let apps: OrbitAppPage[] = [{ id: "counter", name: "Counter", description: "Counts taps and keeps the number.", kind: "html", canAsk: false, version: 1, createdAt: now() - 86_400_000, updatedAt: now() - 86_400_000, html: COUNTER }];
  let proposals: AppProposalPage[] = [
    { id: "p-demo", action: "create", appId: null, appName: null, name: "Focus timer", description: "A 25 minute timer.", canAsk: false, createdAt: now(), html: TIMER },
  ];
  // Newest last. Every create, update and restore stores one; the oldest beyond 20 go (same rule as the Rust store).
  const versions = new Map<string, AppVersionPage[]>();
  const record = (app: OrbitAppPage, source: AppVersionSource) => {
    const kept = [...(versions.get(app.id) ?? []), { version: app.version, name: app.name, description: app.description, kind: app.kind, canAsk: app.canAsk, savedAt: now(), source, html: app.html }];
    versions.set(app.id, kept.slice(-VERSIONS_KEPT));
  };
  record(apps[0]!, "agent");
  const notes = new Map<string, Map<string, string>>();
  const emit = (type: "created" | "updated" | "deleted", id?: string) => bus.emit({ area: "apps", type, ...(id === undefined ? {} : { id }) });
  const strip = ({ html: _html, ...app }: OrbitAppPage): OrbitApp => app;
  const stripProposal = ({ html: _html, ...proposal }: AppProposalPage): AppProposal => proposal;
  const find = (id: string) => {
    const app = apps.find((a) => a.id === id);
    if (!app) throw new OrbitApiError(404, "not_found", "no such app");
    return app;
  };
  const findProposal = (id: string) => {
    const proposal = proposals.find((p) => p.id === id);
    if (!proposal) throw new OrbitApiError(404, "not_found", "no such proposal");
    return proposal;
  };
  const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "app";

  return {
    list: async () => [...apps].sort((a, b) => b.updatedAt - a.updatedAt).map(strip),
    page: async (id) => find(id),
    versions: async (id) => {
      const app = find(id);
      return [...(versions.get(id) ?? [])].reverse().map(({ html: _html, ...v }): AppVersion => ({ ...v, current: v.version === app.version }));
    },
    version: async (id, n) => {
      find(id);
      const found = versions.get(id)?.find((v) => v.version === n);
      if (!found) throw new OrbitApiError(404, "not_found", "no such version");
      return found;
    },
    async restore(id, n) {
      const old = find(id);
      const from = versions.get(id)?.find((v) => v.version === n);
      if (!from) throw new OrbitApiError(404, "not_found", "no such version");
      if (from.html.length > HTML_MAX || reaches(from.html)) throw new OrbitApiError(400, "app_reaches_outside", "the page reaches outside itself");
      const next: OrbitAppPage = { ...old, name: from.name, description: from.description, canAsk: from.canAsk, html: from.html, version: old.version + 1, updatedAt: now() };
      apps = apps.map((a) => (a.id === id ? next : a));
      record(next, "restore");
      emit("updated", id);
      return strip(next);
    },
    async remove(id) {
      find(id);
      apps = apps.filter((a) => a.id !== id);
      versions.delete(id);
      notes.delete(id);
      proposals = proposals.filter((p) => p.appId !== id);
      emit("deleted", id);
    },
    notes: {
      get: async (id, key) => (find(id), notes.get(id)?.get(key) ?? null),
      async set(id, key, value) {
        find(id);
        if (!key || key.length > NOTE_KEY_MAX) throw new OrbitApiError(400, "invalid_input", `key: must have 1 to ${NOTE_KEY_MAX} characters`);
        if (value.length > NOTE_VALUE_MAX) throw new OrbitApiError(400, "invalid_input", "value: must be at most 16 KB");
        const map = notes.get(id) ?? new Map<string, string>();
        if (!map.has(key) && map.size >= NOTES_MAX) throw new OrbitApiError(409, "too_many_notes", `an app keeps at most ${NOTES_MAX} notes`);
        map.set(key, value);
        notes.set(id, map);
      },
      async remove(id, key) {
        find(id);
        notes.get(id)?.delete(key);
      },
      keys: async (id) => (find(id), [...(notes.get(id)?.keys() ?? [])].sort()),
    },
    proposals: {
      list: async () => proposals.map(stripProposal),
      get: async (id) => findProposal(id),
      async approve(id) {
        const p = findProposal(id);
        proposals = proposals.filter((x) => x.id !== id);
        if (p.action === "remove") {
          apps = apps.filter((a) => a.id !== p.appId);
          emit("deleted", p.appId ?? undefined);
          return null;
        }
        const html = p.html ?? "";
        if (html.length > HTML_MAX || reaches(html)) throw new OrbitApiError(400, "app_reaches_outside", "the page reaches outside itself");
        const stamp = now();
        if (p.action === "update") {
          const old = find(p.appId ?? "");
          const next: OrbitAppPage = { ...old, name: p.name ?? old.name, description: p.description ?? old.description, canAsk: p.canAsk ?? false, html, version: old.version + 1, updatedAt: stamp };
          apps = apps.map((a) => (a.id === old.id ? next : a));
          record(next, "agent");
          emit("updated", old.id);
          return strip(next);
        }
        let id2 = slug(p.name ?? "app");
        for (let n = 2; apps.some((a) => a.id === id2); n++) id2 = `${slug(p.name ?? "app").slice(0, 36)}-${n}`;
        const made: OrbitAppPage = { id: id2, name: p.name ?? "App", description: p.description ?? "", kind: "html", canAsk: p.canAsk ?? false, version: 1, createdAt: stamp, updatedAt: stamp, html };
        apps = [made, ...apps];
        record(made, "agent");
        emit("created", id2);
        return strip(made);
      },
      async reject(id) {
        findProposal(id);
        proposals = proposals.filter((p) => p.id !== id);
        emit("deleted", id);
      },
    },
  };
}
