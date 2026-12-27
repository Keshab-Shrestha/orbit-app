// macOS only. An independent operator tool. Never take paths from the web client.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  readdirSync,
  openSync,
  fsyncSync,
  closeSync,
  writeFileSync,
  renameSync,
  statfsSync,
  mkdirSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { join, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const run = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const check = (ok, message) => {
  if (!ok) throw Error(message);
};
const mac = () => check(process.platform === "darwin", "Requires macOS.");
function inspect(path, lab) {
  mac();
  check(
    path.endsWith(".app") && lstatSync(path).isDirectory(),
    "Expected a regular application directory.",
  );
  const plist = join(path, "Contents/Info.plist");
  const field = (name) => run("/usr/bin/plutil", ["-extract", name, "raw", plist]);
  const id = field("CFBundleIdentifier");
  check(
    id === (lab ? "dev.orbit.lab" : "dev.orbit.app") &&
      field("CFBundleExecutable") === (lab ? "OrbitLab" : "orbit"),
    "Unexpected bundle identity.",
  );
  run("/usr/bin/codesign", ["--verify", "--strict", "-R", '=identifier "' + id + '"', path]);
  // Re-signing after changing sealed resources changes the embedded signature.
  // Compare executable code separately. Only local ad-hoc Orbit builds are supported.
  const executable = join(path, "Contents/MacOS", field("CFBundleExecutable"));
  const signature = execFileSync(
    "/bin/sh",
    ["-c", 'exec /usr/bin/codesign -dv --verbose=4 "$1" 2>&1', "codesign", path],
    { encoding: "utf8" },
  );
  check(
    signature.includes("Signature=adhoc"),
    "This installer supports local ad-hoc Orbit builds only.",
  );
  const headers = run("/usr/bin/otool", ["-l", executable]);
  const abi = headers.match(
    /sectname __orbit_abi\s+segname __TEXT\s+addr \S+\s+size 0x0*40\s+offset (\d+)/,
  );
  const storage =
    abi &&
    readFileSync(executable)
      .subarray(Number(abi[1]), Number(abi[1]) + 64)
      .toString("latin1");
  const offset = headers.match(/cmd LC_CODE_SIGNATURE\s+cmdsize \d+\s+dataoff (\d+)/g);
  check(offset?.length === 1, "Expected one signed architecture.");
  const codeEnd = Number(offset[0].split(" ").at(-1));
  const full = createHash("sha256"),
    runtime = createHash("sha256");
  let bytes = 0;
  const resources = createHash("sha256");
  const rights = run("/usr/bin/codesign", ["-d", "--entitlements", ":-", path]);
  resources.update(rights);
  runtime.update(rights);
  function visit(dir) {
    for (const name of readdirSync(dir).sort()) {
      const file = join(dir, name),
        key = relative(path, file),
        stat = lstatSync(file);
      if (stat.isDirectory()) {
        visit(file);
        continue;
      }
      check(stat.isFile() || stat.isSymbolicLink(), "Unexpected bundle entry.");
      if (stat.isSymbolicLink())
        check(
          !readlinkSync(file).startsWith("/") &&
            realpathSync(file).startsWith(realpathSync(path) + "/"),
          "External link in bundle.",
        );
      bytes += stat.size;
      const hash = createHash("sha256")
        .update(stat.isSymbolicLink() ? readlinkSync(file) : readFileSync(file))
        .digest("hex");
      const record = JSON.stringify([key, stat.mode, hash]);
      full.update(record);
      if (file === executable) {
        check(codeEnd > 0 && codeEnd < stat.size, "Unexpected signature offset.");
        runtime.update(readFileSync(file).subarray(0, codeEnd));
      } else if (
        !key.startsWith("Contents/Resources/sidecar/dist/client/") &&
        !key.startsWith("Contents/_CodeSignature/")
      ) {
        runtime.update(record);
        resources.update(record);
      }
    }
  }
  visit(path);
  return {
    storage,
    resources: resources.digest("hex"),
    id: full.digest("hex"),
    runtime: runtime.digest("hex"),
    bytes,
  };
}
function save(file, state) {
  const tmp = file + "." + process.pid + ".new";
  const fd = openSync(tmp, "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(state) + "\n");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
  const directory = openSync(dirname(file), "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}
// Both complete bundles stay on disk even if the operator or machine stops
// mid-exchange. No delete-and-copy fallback on volumes without RENAME_SWAP.
function swap(a, b) {
  run("/usr/bin/swift", [
    "-e",
    'import Darwin; if renamex_np(CommandLine.arguments[1],CommandLine.arguments[2],UInt32(RENAME_SWAP)) != 0 { perror("renamex_np"); exit(1) }',
    a,
    b,
  ]);
}
export function installation(target, lab = false) {
  mac();
  const root = dirname(target),
    store = join(root, "." + target.split("/").pop() + ".recovery");
  if (!existsSync(store)) mkdirSync(store, { mode: 0o700 });
  const info = lstatSync(store);
  check(
    info.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o077),
    "Expected private recovery directory.",
  );
  const prior = join(store, "Previous.app"),
    file = join(store, "receipt.json");
  const load = () => JSON.parse(readFileSync(file, "utf8"));
  const view = (path) => inspect(path, lab);
  function locked(fn) {
    const lock = join(store, "busy");
    if (lstatSync(lock, { throwIfNoEntry: false })) {
      const owner = Number(readlinkSync(lock));
      check(Number.isSafeInteger(owner) && owner > 0, "Invalid installer lock.");
      try {
        process.kill(owner, 0);
        throw Error("A switch is already in progress.");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
      // Keep a stale lock for diagnosis. A competing recoverer must not take
      // ownership of a different, newly created lock.
      renameSync(lock, join(store, "interrupted-" + owner + "-" + Date.now()));
    }
    symlinkSync(String(process.pid), lock);
    try {
      return fn();
    } finally {
      if (readlinkSync(lock) === String(process.pid)) unlinkSync(lock);
    }
  }
  function idle() {
    if (lab) return;
    const procs = run("/bin/ps", ["-axo", "comm="]).split("\n");
    check(
      !procs.some((s) => s.startsWith(target + "/Contents/") || s.startsWith(prior + "/Contents/")),
      "Quit Orbit and its engine before switching. No jobs were stopped.",
    );
  }
  function exchange(state, next, reason) {
    const current = view(target),
      other = view(prior);
    check(
      current.runtime ===
        (current.id === state.before ? state.runtime : (state.nextRuntime ?? state.runtime)) &&
        other.runtime ===
          (other.id === state.before ? state.runtime : (state.nextRuntime ?? state.runtime)) &&
        [state.before, state.after].includes(current.id) &&
        [state.before, state.after].includes(other.id) &&
        current.id !== other.id,
      "Bundle changed. Recovery refused.",
    );
    if (current.id !== next) {
      idle();
      save(file, { ...state, phase: "switching", next, reason, at: new Date().toISOString() });
      swap(target, prior);
      check(
        view(target).id === next,
        "Installed digest mismatch. Inspect recovery before continuing.",
      );
    }
    save(file, {
      ...state,
      phase: next === state.before ? "restored" : "installed",
      next,
      reason,
      at: new Date().toISOString(),
    });
  }
  function review(candidate, native = false) {
    const before = view(target),
      after = view(candidate);
    if (native) {
      check(
        before.runtime !== after.runtime &&
          before.resources === after.resources &&
          before.storage &&
          /^[a-f0-9]{64}$/.test(before.storage) &&
          before.storage === after.storage,
        "Native updates require identical storage markers, entitlements, engine resources and helpers.",
      );
    } else
      check(
        before.runtime === after.runtime && before.id !== after.id,
        "Only distinct interfaces with identical native code, engine, helpers and data runtime are supported.",
      );
    return {
      target,
      before: before.id,
      after: after.id,
      runtime: before.runtime,
      ...(native ? { nextRuntime: after.runtime, storage: before.storage, native: true } : {}),
      bytes: after.bytes,
    };
  }
  function install(candidate, approval, nativeBefore) {
    return locked(() => {
      idle();
      const state = review(candidate, nativeBefore !== undefined);
      if (state.native)
        check(
          nativeBefore === state.before,
          "Installed version changed. Review both digests again.",
        );
      check(approval === state.after, "Review the exact candidate digest first.");
      if (existsSync(file)) {
        const old = load();
        check(
          old.target === target && old.before === state.before && old.after === state.after,
          "A different rollback is retained. Preserve it before staging another release.",
        );
      } else {
        check(!existsSync(prior), "Unrecognized recovery copy. No changes made.");
        const fs = statfsSync(root);
        check(
          fs.bavail * fs.bsize > state.bytes + 256 * 1024 * 1024,
          "Insufficient recovery space.",
        );
        const stage = join(store, "Staging.app");
        check(!existsSync(stage), "Previous staging incomplete. Inspect it before continuing.");
        run("/usr/bin/ditto", [candidate, stage]);
        check(view(stage).id === state.after, "Candidate copy failed verification.");
        renameSync(stage, prior);
        save(file, { ...state, phase: "staged" });
      }
      exchange(state, state.after, "Explicit install");
    });
  }
  function restore(reason, expected) {
    return locked(() => {
      const state = load();
      check(
        state.target === target && (lab || expected === state.before),
        "Review the exact rollback digest first.",
      );
      exchange(state, state.before, reason);
    });
  }
  async function launch(expected, labEnv) {
    const env = lab ? labEnv : process.env;
    const home = env.ORBIT_HOME || join(env.HOME, ".orbit");
    check(home.startsWith("/"), "Expected an absolute data directory.");
    const executable = join(target, "Contents/MacOS", lab ? "OrbitLab" : "orbit");
    const trial = randomBytes(16).toString("hex");
    const marker = join(home, "install-ready-" + trial);
    const state = locked(() => {
      idle();
      const state = load();
      check(
        state.target === target &&
          state.after === expected &&
          view(target).id === expected &&
          view(prior).id === state.before,
        "Review the installed and retained versions first.",
      );
      check(
        readFileSync(executable).includes("ORBIT_INSTALL_TRIAL") &&
          readFileSync(join(target, "Contents/Resources/sidecar/dist/client/index.html")).length >
            0,
        "This build does not support supervised startup.",
      );
      if (!lab) {
        check(
          !env.ORBIT_SIDECAR_DIR &&
            !env.ORBIT_NODE_BIN &&
            !env.ORBIT_STUDIO_RUN &&
            !env.ORBIT_HEADLESS_SMOKE,
          "Launch with the installed runtime.",
        );
        check(
          !run("/bin/ps", ["-axo", "comm="]).includes("/Orbit.app/Contents/MacOS/orbit"),
          "Quit the other Orbit instance first.",
        );
      }
      save(file, { ...state, phase: "starting", at: new Date().toISOString() });
      return state;
    });
    const app = spawn(executable, [], {
      env: { ...env, ORBIT_INSTALL_TRIAL: trial },
      cwd: dirname(target),
      stdio: "ignore",
    });
    console.log("Watching installed startup. Waiting for the primary workspace to render.");
    let rendered = false,
      late = false;
    const timer = setInterval(() => {
      if (!rendered && existsSync(marker)) {
        rendered = true;
        console.log("Installed workspace rendered", expected);
      }
    }, 250);
    const deadline = setTimeout(() => {
      if (rendered) return;
      late = true;
      console.warn(
        "Startup still unconfirmed. Rollback deferred until the application exits to protect active work.",
      );
    }, 45000);
    const code = await new Promise((resolve) => {
      app.once("error", () => resolve(1));
      app.once("exit", resolve);
    });
    clearTimeout(deadline);
    clearInterval(timer);
    if (existsSync(marker)) {
      rendered = true;
      unlinkSync(marker);
    }
    if (!rendered || code !== 0) {
      const reason = !rendered
        ? late
          ? "Startup timed out"
          : "Exited before rendering"
        : "Abnormal exit after rendering";
      console.warn(reason + ". Restoring previous bundle.");
      restore(reason, state.before);
    } else {
      locked(() => {
        check(view(target).id === expected, "Installation changed during trial.");
        save(file, {
          ...state,
          phase: "verified",
          reason: "Rendered and quit normally",
          at: new Date().toISOString(),
        });
      });
    }
  }
  return {
    launch,
    review,
    install,
    restore,
    status: () => ({ ...load(), current: view(target).id, retained: view(prior).id }),
  };
}
if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const [action, dest, source, approval] = process.argv.slice(2);
  check(
    dest &&
      [
        "review-native",
        "install-native",
        "review",
        "install",
        "status",
        "restore",
        "launch",
      ].includes(action),
    "Use review/install or review-native/install-native <Orbit.app> <candidate.app> [after] [before], or status/launch/restore <Orbit.app> [digest]",
  );
  check(!lstatSync(dest).isSymbolicLink(), "Choose a real application bundle.");
  const op = installation(realpathSync(dest));
  if (action.startsWith("review"))
    console.log(op.review(resolve(source), action === "review-native"));
  else {
    if (action === "install-native") {
      check(process.argv[6], "Supply both reviewed digests, candidate then installed.");
      op.install(resolve(source), approval, process.argv[6]);
    }
    if (action === "install") op.install(resolve(source), approval);
    if (action === "launch") await op.launch(source);
    if (action === "restore") op.restore("Explicit rollback", source);
    console.log(op.status());
  }
}
