import type { GoalPortion } from "@orbit/contracts";
import type { OperationSpec, OutputSources, ProjectImpact } from "@orbit/shared/operation";
import { permitted, projectFiles, type Entry, type ProjectFiles } from "./ProjectFiles.ts";

type Link = { path: string; via: string; inferred: boolean };
export type ProjectMap = ProjectFiles & {
  forward: Map<string, Link[]>;
  reverse: Map<string, Link[]>;
  incomplete: Set<string>;
  checks: ProjectImpact["checks"];
  names: string[];
};
const declaration =
  /^\s*(?:[-*]\s+)?(?:source|input|depends on|uses)\s*:\s*["'`<]?([^"'`<>\r\n]+?)["'`>]?\s*$/i;
const code = /\.(?:[mc]?[jt]sx?|svelte|vue|py|rs|css|scss|c|h|cpp|hpp)$/i;
function parse(name: string, body: string) {
  const refs: Entry["refs"] = [],
    checks: string[] = [];
  const base = name.split("/").at(-1);
  let partial = false;
  if (base === "package.json") {
    try {
      const manifest = JSON.parse(body);
      const scripts = manifest?.scripts;
      const manager = /^(pnpm|yarn|bun|npm)@/.exec(String(manifest?.packageManager))?.[1] ?? "npm";
      for (const script of Object.keys(scripts ?? {}))
        if (
          /^(?:test|lint|typecheck|type-check|check|build|validate)(?:[:_-][a-z0-9_-]+)*$/i.test(
            script,
          ) &&
          typeof scripts[script] === "string"
        )
          checks.push(manager + " run " + script);
    } catch {
      partial = true;
    }
  }
  if (base === "Cargo.toml") checks.push("cargo check", "cargo test");
  if (base === "Package.swift") checks.push("swift test");
  if (base === "pyproject.toml" && /^\[tool.pytest/m.test(body)) checks.push("python -m pytest");
  const lines = body.split("\n");
  const symbols: string[] = [];
  for (let n = 0; n < lines.length; n++) {
    const text = lines[n]!;
    if (refs.length >= 96 || n >= 12000) {
      partial = true;
      break;
    }
    if (text.length > 4096) {
      partial = true;
      continue;
    }
    const add = (path: string, inferred = false) => {
      if (path.length <= 400 && refs.length < 96) refs.push({ path, line: n + 1, inferred });
      else partial = true;
    };
    const declared = declaration.exec(text)?.[1];
    if (declared && !declared.includes(" -> ")) add(declared);
    if (code.test(name) || name.endsWith(".swift") || name.endsWith(".go")) {
      if (symbols.length < 20) {
        const symbol =
          /^\s*(?:(?:export|default|pub(?:\(crate\))?|public|private|internal|async|open|abstract|final|static)\s+)*(?:class|def|function|fn|func|const|interface|type|enum|struct|trait|protocol|actor)\s+([A-Za-z_]\w{0,60})\b/.exec(
            text,
          )?.[1];
        if (symbol) symbols.push(symbol + "@" + (n + 1));
      }
      for (const m of text.matchAll(
        /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*|#include\s*|@import\s*)["']([^"']+)["']/g,
      )) {
        if (m[1]!.startsWith(".") || text.includes("#include")) add(m[1]!);
        else if (m[1]!.startsWith("@/") || m[1]!.startsWith("~/")) partial = true;
      }
      if (/\b(?:import|require)\s*\(\s*[^"'\s]/.test(text)) partial = true;
      if (name.endsWith(".rs")) {
        const mod = /^\s*(?:pub\s+)?mod\s+(\w+)\s*;/.exec(text);
        if (mod) add(mod[1] + ".rs", true);
      }
      if (name.endsWith(".py")) {
        const mod = /^\s*(?:from|import)\s+(\.*)([\w.]+)/.exec(text);
        if (mod)
          add(
            "../".repeat(Math.max(0, mod[1]!.length - 1)) + mod[2]!.replaceAll(".", "/") + ".py",
            true,
          );
      }
    } else if (/\.(mdx?|txt|rst)$/i.test(name)) {
      for (const m of text.matchAll(/\]\(\s*<?([^)>#]+)[^)]*\)/g)) {
        if (!/^(?:\w+:|\/)/.test(m[1]!)) add(m[1]!.replaceAll("%20", " ").trim());
      }
    }
  }
  return { refs, checks: checks.slice(0, 16), partial, ...(symbols.length ? { symbols } : {}) };
}
function resolvePath(name: string, raw: string) {
  const parts = name.split("/").slice(0, -1);
  for (const p of raw.split("/")) {
    if (p === "..") {
      if (!parts.length) return "";
      parts.pop();
    } else if (p !== ".") parts.push(p);
  }
  return parts.join("/");
}
function link(list: Map<string, Link[]>, key: string, edge: Link) {
  const edges = list.get(key);
  if (edges) edges.push(edge);
  else list.set(key, [edge]);
}
function resolution(name: string, raw: string, names: { has: (path: string) => boolean }) {
  const candidate = resolvePath(name, raw);
  const base = !names.has(candidate) && !raw.startsWith(".") && names.has(raw) ? raw : candidate;
  if (!base || !permitted(base)) {
    return { candidate, base: "", found: [] as string[] };
  }
  const candidates = [
    base,
    ...(/\.[cm]?js$/.test(base)
      ? [base.replace(/\.[cm]?js$/, ".ts"), base.replace(/\.[cm]?js$/, ".tsx")]
      : []),
    ...[
      ".ts",
      ".tsx",
      ".js",
      ".jsx",
      ".mjs",
      ".py",
      "/index.ts",
      "/index.tsx",
      "/index.js",
      "/mod.rs",
    ].map((s) => base + s),
  ];
  const found = candidates.filter((path) => names.has(path));
  return { candidate, base, found };
}
const graphs = new WeakMap<ProjectFiles, ProjectMap>();
export async function projectMap(
  root: string,
  focus?: { seeds: readonly string[]; names: ReadonlySet<string> },
) {
  const files = await projectFiles(
    root,
    parse,
    focus
      ? {
          ...focus,
          related: (path, entry, names) =>
            entry.refs.flatMap((ref) => resolution(path, ref.path, names).found),
        }
      : undefined,
  );
  const cached = graphs.get(files);
  if (cached) return cached;
  const map: ProjectMap = {
    ...files,
    forward: new Map(),
    reverse: new Map(),
    checks: [],
    incomplete: new Set(),
    names: [...files.entries.keys()].sort(),
  };
  let count = 0;
  for (const name of map.names) {
    const entry = map.entries.get(name)!;
    if (entry.partial) map.incomplete.add(name);
    for (const command of entry.checks)
      map.checks.push({ command, via: name, inferred: !name.endsWith("package.json") });
    for (const ref of entry.refs) {
      if (++count > 30000) {
        map.partial = true;
        break;
      }
      const { candidate, base, found } = resolution(name, ref.path, map.entries);
      if (!base) {
        map.incomplete.add(name);
        continue;
      }
      if (!found.length) map.incomplete.add(name);
      for (const path of found.length ? found : [base]) {
        const via = name + ":" + ref.line;
        const inferred = ref.inferred || base !== candidate || base !== path || found.length !== 1;
        link(map.forward, name, { path, via, inferred });
        link(map.reverse, path, { path: name, via, inferred });
      }
    }
  }
  graphs.set(files, map);
  return map;
}

export function sources(
  map: ProjectMap,
  output: string,
  instructions: string,
  folder?: string,
  dependencies: readonly string[] = [],
): OutputSources {
  const inputs: OutputSources["inputs"][number][] = [];
  const seen = new Set([output]);
  let partial = map.partial || map.incomplete.has(output);
  const add = (path: string, via: string, inferred: boolean) => {
    if (seen.has(path)) return;
    if (!permitted(path) || inputs.length >= 64) {
      partial = true;
      return;
    }
    seen.add(path);
    const digest = map.entries.get(path)?.digest ?? "";
    if (!digest || map.incomplete.has(path)) partial = true;
    inputs.push({ path, digest, via, inferred });
  };
  for (const name of dependencies) add(name, "Assignment dependency", false);
  const lines = instructions.split("\n");
  for (const [i, line] of lines.entries()) {
    const name = declaration.exec(line)?.[1];
    if (name) {
      const [input, target] = name.split(/\s+->\s+/);
      if (!target || target.replace(/^\.\//, "") === output)
        add(input!.replace(/^\.\//, ""), "Instructions · line " + (i + 1), false);
    } else
      for (const m of line.matchAll(
        /(?:^|[\s"'`(])((?:[\w.-]+\/)*[\w.-]+\.[a-zA-Z0-9]{1,8})(?=$|[\s"'`),.;])/g,
      )) {
        if (map.entries.has(m[1]!)) add(m[1]!, "Instructions · line " + (i + 1), true);
      }
  }
  if (!folder && output.includes("/")) {
    const dir = output.slice(0, output.lastIndexOf("/"));
    const local = map.names.filter(
      (name) =>
        name.startsWith(dir + "/") &&
        /^(?:source|input|terms|glossary)\.(?:md|csv|json|txt|tsv|yaml|yml)$/i.test(
          name.slice(dir.length + 1),
        ),
    );
    for (const path of local) add(path, dir + "/ · adjacent source", true);
  }
  if (folder) {
    for (const path of map.names) if (path.startsWith(folder + "/")) add(path, folder + "/", true);
  }
  for (const ref of map.forward.get(output) ?? []) add(ref.path, ref.via, ref.inferred);
  for (const current of inputs)
    for (const ref of map.forward.get(current.path) ?? [])
      add(ref.path, ref.via, current.inferred || ref.inferred);
  return { output, inputs, partial: partial || !inputs.length, ...(folder ? { folder } : {}) };
}
export const teamSources = (map: ProjectMap, part: GoalPortion, parts: readonly GoalPortion[]) =>
  (part.outputs ?? []).map((output) =>
    sources(
      map,
      output,
      [part.instructions, ...(part.criteria ?? [])].join("\n"),
      undefined,
      (part.dependsOn ?? []).flatMap((i) => parts[i]?.outputs ?? []),
    ),
  );
export const batchSources = (map: ProjectMap, spec: OperationSpec, item: string, output: string) =>
  sources(
    map,
    output,
    (spec.instruction + "\n" + spec.criteria).replaceAll("{item}", () => item),
    spec.folder ? item : undefined,
  );
export function staleInputs(map: ProjectMap, proof?: OutputSources) {
  if (!proof) return [];
  const changed = proof.inputs
    .filter((input) => (map.entries.get(input.path)?.digest ?? "") !== input.digest)
    .map((input) => input.path);
  if (proof.folder && proof.inputs.length < 64) {
    const saved = new Set(proof.inputs.map((i) => i.path));
    for (const path of map.names)
      if (path !== proof.output && path.startsWith(proof.folder + "/") && !saved.has(path))
        changed.push(path);
  }
  return changed;
}
export type Claim = {
  output: string;
  owner: string;
  active: boolean;
  proof?: OutputSources | undefined;
  depends?: readonly string[];
  digest?: string | undefined;
  stale?: boolean;
};
export function impact(map: ProjectMap, edits: readonly string[], claims: Claim[]): ProjectImpact {
  const reverse = new Map(map.reverse);
  const owned = new Map<string, Claim[]>();
  const append = (input: string, edge: Link) => {
    if (!reverse.has(input) || reverse.get(input) === map.reverse.get(input))
      reverse.set(input, [...(reverse.get(input) ?? [])]);
    reverse.get(input)!.push(edge);
  };
  const seeds = new Set(edits);
  for (const claim of claims) {
    const { proof, output } = claim;
    const list = owned.get(output) ?? [];
    list.push(claim);
    owned.set(output, list);
    for (const ref of proof?.inputs ?? [])
      append(ref.path, { path: output, via: ref.via, inferred: ref.inferred });
    for (const dep of claim.depends ?? [])
      append(dep, { path: output, via: "Assignment dependency", inferred: false });
    if (!edits.length) {
      if (claim.stale || (claim.digest && map.entries.get(output)?.digest !== claim.digest))
        seeds.add(output);
      for (const path of staleInputs(map, proof)) {
        seeds.add(path);
        if (proof?.folder && path.startsWith(proof.folder + "/"))
          append(path, { path: output, via: proof.folder + "/", inferred: true });
      }
    }
    if (proof?.folder)
      for (const path of edits)
        if (path.startsWith(proof.folder + "/"))
          append(path, { path: output, via: proof.folder + "/", inferred: true });
  }
  const reached = new Map<string, Link>();
  const keys = new Map(
    [...map.names, ...map.folders, ...owned.keys(), ...reverse.keys()].map((name) => [
      name.normalize("NFC").toLowerCase(),
      name,
    ]),
  );
  for (const value of seeds) {
    const canonical = keys.get(value.normalize("NFC").toLowerCase());
    if (canonical && canonical !== value) seeds.add(canonical);
  }
  for (const path of seeds) {
    reached.set(path, {
      path,
      via: edits.length ? "Selected file" : "Saved evidence changed or unavailable",
      inferred: false,
    });
    if (map.folders.has(path))
      for (const child of [...map.names, ...owned.keys()])
        if (child.startsWith(path + "/"))
          reached.set(child, { path: child, via: path + "/", inferred: false });
  }
  let partial = map.partial;
  const writers = new Set<string>();
  const affected: ProjectImpact["affected"] = [];
  for (const ref of reached.values()) {
    const owners = owned.get(ref.path) ?? [];
    if (
      map.incomplete.has(ref.path) ||
      (!map.entries.has(ref.path) && !owners.length && !map.folders.has(ref.path))
    )
      partial = true;
    if (!owners.length)
      affected.push({ ...ref, inputs: map.forward.get(ref.path)?.slice(0, 5) ?? [] });
    for (const claim of owners) {
      if (claim.active) writers.add(claim.owner + " · " + ref.path);
      if (claim.proof?.partial) partial = true;
      affected.push({
        ...ref,
        owner: claim.owner,
        active: claim.active,
        ...(claim.proof
          ? {
              inputs: claim.proof.inputs
                .slice(0, 5)
                .map(({ path, via, inferred }) => ({ path, via, inferred })),
            }
          : {}),
        stale:
          !!claim.stale ||
          !!staleInputs(map, claim.proof).length ||
          (!!claim.digest && claim.digest !== map.entries.get(ref.path)?.digest),
      });
    }
    for (const child of reverse.get(ref.path) ?? [])
      if (!reached.has(child.path))
        reached.set(child.path, {
          path: child.path,
          via: ref.path + " → " + child.via,
          inferred: ref.inferred || child.inferred,
        });
  }
  const known = [...owned.keys()];
  const unaffected = map.partial
    ? 0
    : known.filter(
        (path) =>
          !reached.has(path) &&
          owned
            .get(path)!
            .every(
              (c) =>
                c.proof &&
                !c.proof.partial &&
                !c.stale &&
                c.digest &&
                map.entries.get(path)?.digest === c.digest &&
                !staleInputs(map, c.proof).length,
            ),
      ).length;
  if (unaffected + known.filter((p) => reached.has(p)).length < known.length) partial = true;
  const locations = new Set<string>();
  for (const path of reached.keys()) {
    const segments = path.split("/");
    while (segments.length > 1) {
      segments.pop();
      locations.add(segments.join("/"));
    }
  }
  const checks = map.checks.filter(
    (check) =>
      partial ||
      !reached.size ||
      !check.via.includes("/") ||
      locations.has(check.via.slice(0, check.via.lastIndexOf("/"))),
  );
  affected.sort((a, b) => Number(!!b.owner) - Number(!!a.owner));
  return {
    files: map.entries.size,
    folders: map.folders.size,
    paths: map.names.slice(0, 6000),
    total: known.length,
    unaffected,
    partial,
    affected: affected.slice(0, 100),
    writers: [...writers].slice(0, 20),
    checks: checks.slice(0, 40),
    truncated: affected.length > 100 || checks.length > 40 || writers.size > 20,
    ...(map.unavailable ? { unavailable: map.unavailable } : {}),
  };
}
