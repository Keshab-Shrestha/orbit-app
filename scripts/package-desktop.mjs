import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const desktop = join(root, "desktop");
const win = process.platform === "win32";
const stageOnly = process.argv[2] === "--stage-only";
if (!stageOnly && (!["win32", "linux"].includes(process.platform) || process.arch !== "x64")) {
  throw new Error("Package on Windows x64 or Linux x64. For macOS use sh scripts/build-app.sh.");
}
if (!/^22\./.test(process.versions.node) || Number(process.versions.node.split(".")[1]) < 23) {
  throw new Error("Use the official Node 22.23 distribution to bundle the runtime.");
}
const source = dirname(process.execPath);
const license = [join(source, "LICENSE"), join(source, "../LICENSE"), join(source, "LICENSE.txt")].find(existsSync);
if (!license) throw new Error("Missing Node license. Use the official nodejs.org distribution.");
const resources = join(desktop, "src-tauri", "portable-resources");
const node = join(resources, win ? "node.exe" : "node");
const sidecar = join(resources, "sidecar");
const options = { cwd: root, stdio: "inherit" };
rmSync(resources, { recursive: true, force: true });
mkdirSync(resources);
copyFileSync(process.execPath, node);
if (!win) chmodSync(node, 0o755);
copyFileSync(license, join(resources, "NODE-LICENSE.txt"));
for (const name of ["LICENSE", "NOTICE", "THIRD_PARTY.md"]) {
  copyFileSync(join(root, name), join(resources, name));
}
execFileSync(node, ["scripts/stage-sidecar.mjs", sidecar], options);
execFileSync(node, ["-e", `
  require("node:sqlite");
  const path = require("node:path");
  for (const name of ["node-pty", "onnxruntime-node"]) {
    const resolved = require.resolve(name);
    if (!resolved.startsWith(path.join(process.cwd(), "node_modules") + path.sep)) {
      throw new Error("Missing bundled module " + name);
    }
    require(resolved);
  }
`], {
  ...options, cwd: sidecar,
});
if (!stageOnly) {
  const config = { bundle: { resources: { "portable-resources": "engine" } } };
  execFileSync(process.execPath, [
    join(desktop, "node_modules/@tauri-apps/cli/tauri.js"),
    "build", "--config", JSON.stringify(config), "--", "--locked",
  ], {
    cwd: desktop, stdio: "inherit",
    env: { ...process.env, CARGO_TARGET_DIR: resolve(root, process.env.CARGO_TARGET_DIR || "core/target") },
  });
}
