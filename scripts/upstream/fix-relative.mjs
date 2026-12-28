// Layout fix: apps/web -> web, apps/server -> sidecar, scripts/lib -> tools/lib.
// With AREA "web": packages -> web/packages, and tsconfig.base.json -> web/tsconfig.base.json.
// Rewrites relative path literals ("../..") whose target moved. usage: node fix-relative.mjs STAGE [AREA]
import fs from "node:fs";
import path from "node:path";

const stage = process.argv[2];
const isWeb = process.argv[3] === "web";
const packagesDir = isWeb ? "web/packages" : "packages";
const toOld = (p) => isWeb && p.startsWith("web/packages/") ? p.slice("web/".length) : p.replace(/^web(?=\/|$)/, "apps/web").replace(/^sidecar(?=\/|$)/, "apps/server");
const toNew = (p) => p.replace(/^apps\/web(?=\/|$)/, "web").replace(/^apps\/server(?=\/|$)/, "sidecar").replace(/^scripts\/lib(?=\/|$)/, "tools/lib")
  .replace(/^packages(?=\/|$)/, packagesDir).replace(/^tsconfig\.base\.json$/, isWeb ? "web/tsconfig.base.json" : "$&");
const SKIP = /\.(png|glb|wasm|woff2|mp3|ndjson|ico|webp)$/;
let changed = 0;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (!SKIP.test(e.name)) out.push(p);
  }
  return out;
}

for (const top of ["web", "sidecar"]) {
  for (const file of walk(path.join(stage, top))) {
    const rel = path.relative(stage, file);
    const text = fs.readFileSync(file, "utf8");
    const oldDir = path.posix.dirname(toOld(rel));
    const newDir = path.posix.dirname(rel);
    const next = text.replace(/(["'`])((?:\.\.\/)+[^"'`\s)]*)/g, (m, q, lit) => {
      const suffix = lit.replace(/^(?:\.\.\/)+/, "");
      const oldTarget = path.posix.normalize(path.posix.join(oldDir, lit));
      const pkgOld = oldDir.startsWith("packages/") ? "packages/" : toOld(top) + "/";
      const inside = oldTarget.startsWith(pkgOld) || oldTarget === pkgOld.slice(0, -1);
      if (inside) return m;
      const newTarget = toNew(oldTarget);
      let r = path.posix.relative(newDir, newTarget) || ".";
      if (lit.endsWith("/") && !r.endsWith("/")) r += "/";
      if (!r.startsWith(".")) r = "./" + r;
      if (suffix === "" && !lit.endsWith("/")) r = r.replace(/\/$/, "");
      return q + r;
    });
    if (next !== text) { fs.writeFileSync(file, next); changed++; }
  }
}
console.error(`fix-relative: ${changed} file(s)`);
