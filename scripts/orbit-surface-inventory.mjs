// Collect candidate surfaces for the parity audit. A discovered operation is
// intentionally unverified until an interaction test demonstrates its behavior.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { auditShortcuts } from "./lib/orbit-shortcuts.mjs";
import { join } from "node:path";

const records = new Map();
function add(kind, id, source) {
  const key = kind + "." + id;
  if (!records.has(key)) records.set(key, { id: key, source });
}
function sources(dir) {
  return readdirSync(dir, { recursive: true }).sort()
    .filter(path => /\.(tsx?|rs|swift)$/.test(path) && !/test|fixture|node_modules|\.build/i.test(path))
    .map(path => join(dir, path));
}
for (const path of sources("web/src/routes")) add("route", path.split("/").pop().replace(/\.tsx?$/, ""), path);
for (const path of sources("web/src/orbit/api")) {
  const source = readFileSync(path, "utf8");
  for (const [, api, body] of source.matchAll(/interface (\w+Api)\b[^\n]*\{([\s\S]*?)\n\}/g)) {
    for (const [, method] of body.matchAll(/^\s+(\w+)\((?:[^;{}]|\{[^{}]*\})*?\): Promise</gm)) add("api", api + "." + method, path);
  }
}
for (const path of sources("packages/contracts/src")) {
  for (const [, method] of readFileSync(path, "utf8").matchAll(/Rpc\.make\(\s*([\w.]+)/g)) add("rpc", method, path);
}
for (const dir of ["core/orbit-store/src", "core/orbit-proxy/src", "mac-helpers/orbit-screen/Sources", "desktop/src-tauri/src", "mac-helpers/orbit-keys/Sources", "sidecar/src"]) {
  for (const path of sources(dir)) {
    if (dir === "sidecar/src") {
      const source = readFileSync(path, "utf8");
      if (source.includes("background/InternalWorkers.ts") || source.includes("scheduler.register(")) {
        for (const [, method, id] of source.matchAll(/\b(scheduler\.register|periodic|listen|monitor|protectedWork|pluginOperation)\(\s*"([a-z0-9-]+)"/g)) {
          const category = method === "pluginOperation" ? "pluginOperation" : method === "periodic" || method === "scheduler.register" ? "scheduledWorker" : "protectedWorker";
          add(category, id, path);
        }
      }
    }
    if (/Scheduler|Reactor|Worker|Watcher|Continuation|Recovery|Monitor|Bridge|Hotkey|menu\.rs|tray\.rs/i.test(path)) {
      add("producer", path, path);
    }
  }
}
for (const path of sources("web/src")) {
  const source = readFileSync(path, "utf8");
  for (const [, id] of source.matchAll(/useConfirmedAction\(\s*"([^"]+)"/g)) {
    add("confirmedVoice", path + "." + id, path);
  }
  for (const [, phrase] of source.matchAll(/phrases:\s*\[\s*(?:\.\.\.\([^)]*\),\s*)?"([^"]+)"/g)) {
    add("voice", path + "." + (phrase.endsWith(" ") ? phrase + "<value>" : phrase), path);
  }
  for (const [, id] of source.matchAll(/\b(?:commandId|actionId):\s*"([^"]+)"/g)) {
    add("action", path + "." + id, path);
  }
  if (!path.endsWith(".tsx")) continue;
  for (const [, yes, no] of source.matchAll(/aria-label=\{\s*[\w.]+\s*\?\s*"([^"]+)"\s*:\s*"([^"]+)"\s*\}/g)) {
    add("control", path + "." + yes, path);
    add("control", path + "." + no, path);
  }
  for (const [, label] of source.matchAll(/aria-label="([^"]+)"/g)) {
    add("control", path + "." + label, path);
  }
}
// The shortcuts that the web app offers come from its own copy of the contracts.
const bindings = "web/packages/contracts/src/keybindings.ts";
for (const [, id] of readFileSync(bindings, "utf8").matchAll(/^  "([a-zA-Z]+\.[\w.]+)",$/gm)) add("action", id, bindings);
const mapped = "web/src/orbit/voice/shortcutActions.ts";
for (const [, id] of readFileSync(mapped, "utf8").matchAll(/^  "([a-zA-Z]+\.[\w.]+)": \[/gm)) add("spokenShortcut", id, mapped);
const file = "scripts/orbit-surface-baseline.txt";
const ids = [...records.keys()].sort();
const corpus = readFileSync("web/src/orbit/voice/shortcutActions.test.ts", "utf8").split("const required = [")[1]?.split("] as const")[0] ?? "";
const audit = auditShortcuts(
  ids.filter(id => id.startsWith("action.")).map(id => id.slice("action.".length)),
  ids.filter(id => id.startsWith("spokenShortcut.")).map(id => id.slice("spokenShortcut.".length)),
  [...corpus.matchAll(/"([a-zA-Z]+\.[\w.]+)"/g)].map(match => match[1]),
);
if (audit.errors.length) {
  for (const problem of audit.errors) console.error(problem);
  process.exitCode = 1;
}
if (process.argv.includes("--shortcuts")) {
  console.log(JSON.stringify(audit, null, 2));
} else if (process.argv.includes("--write")) {
  writeFileSync(file, ids.join("\n") + "\n");
} else if (process.argv.includes("--check")) {
  const baseline = new Set(readFileSync(file, "utf8").trimEnd().split("\n"));
  const added = ids.filter(id => !baseline.has(id));
  const removed = [...baseline].filter(id => !records.has(id));
  for (const id of added) console.error("Unreviewed Orbit surface:", id);
  for (const id of removed) console.error("Removed Orbit surface:", id);
  if (added.length + removed.length) process.exitCode = 1;
  console.log("Discovery only. Review new surfaces and their regression tests before refreshing with --write.");
  for (const kind of ["api", "rpc", "producer", "scheduledWorker", "protectedWorker", "pluginOperation", "route", "control", "voice", "confirmedVoice", "action", "spokenShortcut"]) {
    console.log(kind, ids.filter(id => id.startsWith(kind + ".")).length);
  }
} else {
  console.log(JSON.stringify([...records.values()], null, 2));
}
