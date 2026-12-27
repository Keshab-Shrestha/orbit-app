import { createInterface } from "node:readline/promises";
import { installation } from "./lib/orbit-install.mjs";
import { seal, pointTo, supervise } from "./lib/studio-recovery.mjs";
import { renameSync } from "node:fs";
// Local developer launcher. Run from a trusted checkout with installed dependencies.
// Only the named shader preset can be built. No archive, source or command is accepted from Studio.
import { createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import {
  existsSync,
  statfsSync,
  lstatSync,
  copyFileSync,
  constants,
  readFileSync,
  writeFileSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readdirSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  originalOrbShader,
  quietOrbShader,
  compatible,
} from "../web/src/orbit/knowledge/orbShader.ts";
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sha = (s) => createHash("sha256").update(s).digest("hex");
const revision = [originalOrbShader, quietOrbShader].map(sha).join(" → ");
const [request, mode] = process.argv.slice(2);
const recipe = "memory.quiet.v1";
if (!compatible) throw Error("Shader baseline changed. Review the recipe.");
if (request === "describe") {
  console.log(JSON.stringify({ recipe, revision }));
  process.exit(0);
}
if (!request || (mode && !["--launch", "--trial", "--native-trial"].includes(mode)))
  throw Error("Supply an exported orbit-preview.json and optional --launch or --trial.");
if (!lstatSync(request).isFile() || lstatSync(request).size > 1024)
  throw Error("Invalid proposal file.");
const proposal = JSON.parse(readFileSync(request, "utf8"));
if (
  proposal?.recipe !== recipe ||
  proposal.revision !== revision ||
  Object.keys(proposal).length !== 2
)
  throw Error("Unsupported or stale proposal. Compare again.");
// The development shell must have its own compiled single-instance identifier.
// Changing the label on a normal application bundle is insufficient.
const lab = process.env.ORBIT_LAB_EXECUTABLE ?? join(root, "core/target/studio/debug/orbit");
const nativeTrial = mode === "--native-trial";
const upgrade = nativeTrial ? process.env.ORBIT_LAB_CANDIDATE : lab;
for (const path of mode ? new Set([lab, upgrade]) : []) {
  if (!path || process.platform !== "darwin" || !existsSync(path))
    throw Error("Build the dedicated Lab shell first.");
  const executable = readFileSync(path);
  if (
    !executable.includes("Studio requires a dedicated Lab shell.") ||
    !executable.includes("dev.orbit.lab") ||
    !executable.includes("workspace.sock")
  )
    throw Error("A separate dev.orbit.lab shell with engine support is required.");
  if (
    execFileSync("/bin/ps", ["-axo", "comm="], { encoding: "utf8" })
      .split("\n")
      .some((name) => name === path || name.endsWith("/OrbitLab"))
  )
    throw Error("Close the existing Lab preview before starting another.");
}
const temp = process.platform === "darwin" ? "/tmp" : tmpdir();
const MiB = 1024 * 1024;
function space(minimum = 384) {
  const fs = statfsSync(temp);
  if (fs.bavail * fs.bsize < minimum * MiB)
    throw Error("Insufficient temporary storage. Preview stopped.");
}
space(mode ? 1900 : 550);
const lock = join(temp, "orbit-studio-" + process.getuid() + ".lock");
mkdirSync(lock, { mode: 0o700 });
let dir, child, engine;
const signal = () => {
  process.exitCode = 130;
  child?.kill("SIGTERM");
};
process.on("SIGINT", signal);
process.on("SIGTERM", signal);
function run(exe, args, cwd, env, timeout) {
  return new Promise((resolve, reject) => {
    const proc = spawn(exe, args, { cwd, env, stdio: ["ignore", "ignore", "pipe"], timeout });
    child = proc;
    let log = "";
    proc.stderr.on("data", (data) => {
      log = (log + data).slice(0, 20000);
    });
    proc.once("error", reject);
    proc.once("close", (code) => {
      child = undefined;
      if (code === 0 && !process.exitCode) resolve();
      else
        reject(
          Error(
            "Stage failed or canceled. " +
              (mode
                ? ""
                : log
                    .split("\n")
                    .filter(
                      (l) =>
                        l.includes("resolve") ||
                        l.includes("not found") ||
                        l.includes("error during"),
                    )
                    .join("\n")
                    .slice(0, 800)),
          ),
        );
    });
  });
}
try {
  dir = mkdtempSync(join(temp, "orbit-studio-"));
  const cwd = join(dir, "web");
  const env = {
    PATH: dirname(process.execPath) + ":/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: dir,
    TMPDIR: dir,
    ORBIT_HOME: join(dir, "profile"),
    ORBIT_NODE_BIN: process.execPath,
    ORBIT_SIDECAR_DIR: join(dir, "server"),
    ORBIT_WEB_SOURCEMAP: "0",
    ORBIT_TELEMETRY_ENABLED: "false",
  };
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  console.log(
    "Baseline",
    git("rev-parse", "HEAD"),
    git("status", "--porcelain", "--", "web", "packages") ? "including local changes" : "clean",
    revision,
  );
  let bytes = 0;
  function copy(src, dest) {
    const meta = lstatSync(src);
    if (meta.isSymbolicLink()) throw Error("Unexpected link in source snapshot.");
    if (meta.isDirectory()) {
      mkdirSync(dest, { recursive: true });
      for (const item of readdirSync(src).sort()) {
        if (item.startsWith(".") || item.endsWith(".map") || item === "node_modules") continue;
        copy(join(src, item), join(dest, item));
      }
    } else if (meta.isFile()) {
      bytes += meta.size;
      if (bytes > 160 * MiB) throw Error("Snapshot size limit reached.");
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(src, dest, constants.COPYFILE_FICLONE);
    }
  }
  for (const name of [
    "web/src",
    "web/public",
    "web/vite",
    "web/package.json",
    "web/vite.config.ts",
    "web/index.html",
    "web/gt.config.json",
    "web/tsconfig.json",
    "tsconfig.base.json",
    "tsconfig.effect.json",
    "LICENSE",
    "NOTICE",
  ])
    copy(join(root, name), join(dir, name));
  // Installed dependencies are shared. Public config and all build output are private to this copy.
  for (const path of ["node_modules", "web/node_modules"])
    symlinkSync(join(root, path), join(dir, path), "dir");
  mkdirSync(join(dir, "tools/lib"), { recursive: true });
  writeFileSync(join(dir, "tools/lib/public-config.ts"), "export const loadRepoEnv=()=>({});");
  const file = "src/orbit/pages/MemoryGraph.tsx";
  const source = readFileSync(join(cwd, file), "utf8");
  const marker = "<UltraOrbView";
  if (source.split(marker).length !== 2)
    throw Error("Memory view changed. Review the proposed edit.");
  const edited = source.replace(marker, marker + ' studioVariant="quiet"');
  let baseline;
  if (mode) {
    console.log("Building unchanged baseline in the private copy");
    await run(join(root, "web/node_modules/.bin/vp"), ["build"], cwd, env, 120000);
    renameSync(join(cwd, "dist"), join(dir, "baseline"));
    baseline = seal(join(dir, "baseline"), "Baseline");
  }
  writeFileSync(join(cwd, file), edited);
  console.log("Change", file, sha(source), "→", sha(edited), "No dependency changes.");
  space();
  console.log("Building isolated web app · 120 second limit");
  await run(join(root, "web/node_modules/.bin/vp"), ["build"], cwd, env, 120000);
  const dist = join(cwd, "dist");
  const candidate = seal(dist, "Preview");
  console.log(
    "Preview built",
    candidate.id,
    Math.ceil(candidate.total / MiB),
    "MiB · activation disabled",
  );
  if (mode) {
    space();
    env.ORBIT_STUDIO_RUN = "1";
    if (process.env.ORBIT_STUDIO_PEER === "1") env.ORBIT_STUDIO_PEER = "1";
    const bundle = join(dir, "Orbit Lab.app");
    const shell = join(bundle, "Contents/MacOS/OrbitLab");
    mkdirSync(dirname(shell), { recursive: true });
    copyFileSync(lab, shell, constants.COPYFILE_FICLONE);
    writeFileSync(
      join(bundle, "Contents/Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
    <plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>OrbitLab</string>
    <key>CFBundleIdentifier</key><string>dev.orbit.lab</string>
    <key>CFBundleName</key><string>Orbit Lab</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>NSHighResolutionCapable</key><true/>
    <key>NSMicrophoneUsageDescription</key><string>Voice commands in the preview</string>
    </dict></plist>`,
    );
    const proposed = join(dir, "Proposed.app");
    const client = "Contents/Resources/sidecar/dist/client";
    execFileSync("/usr/bin/ditto", [bundle, proposed]);
    if (nativeTrial) copyFileSync(upgrade, join(proposed, "Contents/MacOS/OrbitLab"));
    for (const [app, build] of [
      [bundle, baseline],
      [proposed, candidate],
    ]) {
      execFileSync("/usr/bin/ditto", [build.dir, join(app, client)]);
      execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", app], { env, stdio: "pipe" });
    }
    const manager = installation(bundle, true);
    const review = manager.review(proposed, nativeTrial);
    console.log("Verified compatible Lab bundles", review.before, "→", review.after);
    let attempted = false;
    const activate = (build) => {
      if (build === candidate) {
        attempted = true;
        manager.install(proposed, review.after, nativeTrial ? review.before : undefined);
      } else if (attempted && existsSync(join(dir, ".Orbit Lab.app.recovery/receipt.json"))) {
        manager.restore("Lab return to known-good build");
        console.log("Restored signed bundle", manager.status().current);
        attempted = false;
      }
      pointTo(env.ORBIT_SIDECAR_DIR, { ...build, dir: join(bundle, client) });
    };
    const server = env.ORBIT_SIDECAR_DIR;
    const sidecar = join(root, "sidecar/dist");
    mkdirSync(join(server, "dist"), { recursive: true });
    for (const file of readdirSync(sidecar))
      if (file.endsWith(".mjs")) copy(join(sidecar, file), join(server, "dist", file));
    symlinkSync(
      join(root, "desktop/src-tauri/resources/sidecar/node_modules"),
      join(server, "node_modules"),
      "dir",
    );
    copy(join(sidecar, "speech"), join(server, "dist/speech"));
    mkdirSync(env.ORBIT_HOME, { mode: 0o700 });
    if (process.env.ORBIT_STUDIO_ADAPTER_FILE) {
      const source = process.env.ORBIT_STUDIO_ADAPTER_FILE;
      const stat = lstatSync(source);
      if (!stat.isFile() || stat.size > 65536 || stat.uid !== process.getuid() || stat.mode & 0o077)
        throw Error("Expected a private disposable adapter configuration.");
      const jobs = JSON.parse(readFileSync(source, "utf8"));
      if (
        !Array.isArray(jobs) ||
        jobs.some((job) => !/^http:\/\/127\.0\.0\.1:\d+\/v1\/jobs$/.test(job.endpoint))
      )
        throw Error("Only disposable loopback adapters are supported in Lab.");
      const userdata = join(env.ORBIT_HOME, "userdata");
      mkdirSync(userdata, { mode: 0o700 });
      writeFileSync(join(userdata, "remote-plugins.json"), JSON.stringify(jobs), {
        mode: 0o600,
        flag: "wx",
      });
    }
    if (nativeTrial || mode === "--trial") {
      const input = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await input.question(
        "Enter install " +
          review.after.slice(0, 12) +
          " for an isolated installed startup trial, or cancel. ",
      );
      input.close();
      if (answer.trim() === "install " + review.after.slice(0, 12)) {
        activate(candidate);
        await manager.launch(review.after, env);
        console.log("Trial outcome", manager.status());
      }
    } else {
      activate(baseline);
      console.log("Starting isolated engine with a new profile. Quit Orbit Lab to discard.");
      engine = spawn(shell, ["--engine"], { cwd: dir, env, stdio: "ignore" });
      const socket = join(env.ORBIT_HOME, "workspace.sock");
      let failed = false;
      engine.once("error", () => {
        failed = true;
      });
      for (
        let i = 0;
        i < 100 && !existsSync(socket) && !failed && !process.exitCode && engine.exitCode === null;
        i++
      )
        await new Promise((resolve) => setTimeout(resolve, 200));
      if (!existsSync(socket) || !lstatSync(socket).isSocket())
        throw Error("Isolated engine did not become ready.");
      if (!process.exitCode)
        await supervise({
          shell,
          dir,
          env,
          engine,
          baseline,
          candidate,
          activate,
          approval: review.after,
        });
    }
  }
} finally {
  if (engine?.pid && engine.exitCode === null && engine.signalCode === null) {
    await new Promise((resolve) => {
      engine.once("close", resolve);
      engine.kill("SIGTERM");
    });
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
  rmSync(lock, { recursive: true, force: true });
  console.log("Discarded private build and profile.");
}
