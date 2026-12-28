// Stage the sidecar for the app: the built bundle, the built web app and the runtime packages the bundle loads from disk.
// usage: node scripts/stage-sidecar.mjs OUT_DIR
// Needs: `pnpm --filter orbit run build:bundle` and `pnpm --dir web run build` done, `pnpm install` done here and in web/.
// Layout of OUT_DIR: dist/ (bundle, no source maps), dist/client/ (web app, no source maps), node_modules/ (flat, real files, no symlinks).
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { selectCliRuntimeExternalDependencies } from "../tools/lib/cli-external-packages.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("usage: stage-sidecar.mjs OUT_DIR");
const sidecar = path.join(root, "sidecar");
const dist = path.join(sidecar, "dist");
const webDist = path.join(root, "web/dist");
for (const [label, p] of [["sidecar bundle", path.join(dist, "bin.mjs")], ["web app", path.join(webDist, "index.html")]]) {
  if (!fs.existsSync(p)) throw new Error(`${label} is missing: ${p}`);
}

fs.cpSync(dist, path.join(out, "dist"), { recursive: true, filter: (src) => !src.endsWith(".map") });
fs.cpSync(webDist, path.join(out, "dist/client"), { recursive: true, filter: (src) => !src.endsWith(".map") });

{
  execFileSync(process.execPath, [path.join(root, "scripts/mac-notices.mjs"), path.join(out, "dist/client/third-party-licenses.json")], {stdio:"inherit"});
}

const pkg = JSON.parse(fs.readFileSync(path.join(sidecar, "package.json"), "utf8"));
const roots = Object.keys(selectCliRuntimeExternalDependencies({ ...pkg.dependencies }));
const nm = path.join(out, "node_modules");
const copied = new Map(); // name -> version
// Never staged: onnxruntime-web is the browser runtime; the Node entry of transformers.js does not load it (90 MB).
const NEVER_STAGE = new Set(["onnxruntime-web"]);
// onnxruntime-node ships binaries for every OS (208 MB). Only stage the native build target.
function stageFilter(name, real) {
  return (src) => {
    const base = path.basename(src);
    if (base === "node_modules") return false;
    // Not needed at runtime: kokoro-js bundles voices Orbit does not use (Orbit loads its own verified voice files),
    // and transformers.js ships browser wasm and source maps.
    if (name === "kokoro-js" && path.relative(real, src) === "voices") return false;
    if (name === "@huggingface/transformers" && (base.startsWith("ort-wasm") || base.endsWith(".map"))) return false;
    if (name !== "onnxruntime-node") return true;
    const rel = path.relative(path.join(real, "bin", "napi-v3"), src);
    if (rel.startsWith("..")) return true; // outside bin/napi-v3
    const parts = rel.split(path.sep).filter(Boolean);
    if (parts.length === 0) return true; // napi-v3 itself
    if (parts.length === 1) return parts[0] === process.platform; // the OS folder
    if (parts.length === 2) return parts[0] === process.platform && parts[1] === process.arch;
    return true;
  };
}
const missing = [];

// Find `name` as Node would from `fromDir` (walks up node_modules folders).
function find(name, fromDir) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    if (dir === path.dirname(dir)) return null;
  }
}

function add(name, fromDir, required) {
  if (NEVER_STAGE.has(name)) return;
  const real = find(name, fromDir);
  if (!real) {
    if (required) missing.push(`${name} (from ${path.relative(root, fromDir)})`);
    return;
  }
  const meta = JSON.parse(fs.readFileSync(path.join(real, "package.json"), "utf8"));
  if (copied.has(name)) {
    if (copied.get(name) !== meta.version) console.warn(`warn: ${name} ${meta.version} skipped, ${copied.get(name)} already staged`);
    return;
  }
  copied.set(name, meta.version);
  fs.cpSync(real, path.join(nm, name), { recursive: true, dereference: true, filter: stageFilter(name, real) });
  // optional dependencies are platform packages: stage the ones installed for this machine.
  for (const dep of Object.keys(meta.dependencies ?? {})) add(dep, real, true);
  for (const dep of Object.keys(meta.optionalDependencies ?? {})) add(dep, real, false);
}

for (const name of roots) add(name, sidecar, true);
if (missing.length) throw new Error(`missing packages: ${missing.join(", ")}`);
const requireFrom = createRequire(path.join(out, "x.js"));
console.log(`staged ${copied.size} packages for ${roots.length} runtime roots; ${requireFrom.resolve.paths("x")?.[0]}`);

if (process.platform !== "darwin" || process.arch === "arm64") {
  const {stageVoice}=await import("./stage-voice.mjs");
  await stageVoice(root,path.join(out,"dist","voice"));
}
