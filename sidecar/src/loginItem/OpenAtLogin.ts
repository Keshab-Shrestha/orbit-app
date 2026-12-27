// @effect-diagnostics nodeBuiltinImport:off - one small LaunchAgent file and one `launchctl` call (ADR-106).
import { spawn } from "node:child_process";
import { mkdirSync, renameSync, rmSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

// ADR-106. "Open Orbit at login": one macOS LaunchAgent that runs `open` on the Orbit app at login.
// No shell runs: the bundle path is one array element. Enable writes the file and never calls `launchctl`.
// Disable deletes the file, then asks `launchctl` to unload it. That call may fail and Orbit ignores it.

export type OpenAtLoginState = "on" | "off" | "stale" | "unavailable";

export const LOGIN_LABEL = "dev.orbit.app.login";
export const OPEN_AT_LOGIN_UNAVAILABLE = "Open at login works only in the installed Orbit app.";
export const OPEN_AT_LOGIN_STALE = "Orbit moved. Turn the toggle off and on again.";
export const OPEN_AT_LOGIN_FOLDER_FAILED = "Orbit could not create the LaunchAgents folder.";
export const OPEN_AT_LOGIN_WRITE_FAILED = "Orbit could not write the login item.";
export const OPEN_AT_LOGIN_REMOVE_FAILED = "Orbit could not remove the login item.";

const BUNDLE_FROM_NODE = /^(.+\.app)\/Contents\/Resources\/node$/u;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u;
const XML_ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

const xmlEscape = (value: string): string => value.replace(/[&<>"']/gu, (char) => XML_ESCAPES[char] ?? char);

export type LaunchctlBootout = (target: string) => void;

/** Real runner: fire and forget. Any failure is ignored. */
export const spawnBootout: LaunchctlBootout = (target) => {
  const child = spawn("/bin/launchctl", ["bootout", target], { stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
};

export interface OpenAtLoginOptions {
  /** The home folder. Tests pass a temporary one. */
  readonly home: string;
  /** `process.execPath` of the sidecar. */
  readonly execPath: string;
  /** The user id for `gui/<uid>`. Null skips the unload call. */
  readonly uid: number | null;
  readonly bootout: LaunchctlBootout;
}

export interface OpenAtLogin {
  readonly status: () => OpenAtLoginState;
  /** Throws an Error with a fixed text when it cannot do it. */
  readonly set: (enabled: boolean) => OpenAtLoginState;
  readonly plistPath: string;
}

/** The app bundle that holds this `node`, or null when the sidecar runs from source. */
export const bundlePathFromExecPath = (execPath: string): string | null => {
  const bundle = BUNDLE_FROM_NODE.exec(execPath)?.[1];
  if (bundle === undefined || !isAbsolute(bundle) || CONTROL_CHARS.test(bundle)) return null;
  try {
    return statSync(bundle).isDirectory() ? bundle : null;
  } catch {
    return null;
  }
};

const argumentsBlock = (bundle: string): string =>
  ["/usr/bin/open", "-gj", "-a", bundle].map((arg) => `    <string>${xmlEscape(arg)}</string>`).join("\n");

export const renderPlist = (bundle: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LOGIN_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argumentsBlock(bundle)}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
</dict>
</plist>
`;

export const createOpenAtLogin = (options: OpenAtLoginOptions): OpenAtLogin => {
  const folder = join(options.home, "Library", "LaunchAgents");
  const plistPath = join(folder, `${LOGIN_LABEL}.plist`);
  const bundle = bundlePathFromExecPath(options.execPath);

  const readPlist = (): string | null => {
    try {
      return readFileSync(plistPath, "utf8");
    } catch {
      return null;
    }
  };

  const status = (): OpenAtLoginState => {
    if (bundle === null) return "unavailable";
    const text = readPlist();
    if (text === null) return "off";
    return text.includes(`<array>\n${argumentsBlock(bundle)}\n  </array>`) ? "on" : "stale";
  };

  const enable = (path: string) => {
    try {
      mkdirSync(folder, { recursive: true });
    } catch {
      throw new Error(OPEN_AT_LOGIN_FOLDER_FAILED);
    }
    const temp = `${plistPath}.${process.pid}.tmp`;
    try {
      writeFileSync(temp, renderPlist(path), { mode: 0o644 });
      renameSync(temp, plistPath);
    } catch {
      rmSync(temp, { force: true });
      throw new Error(OPEN_AT_LOGIN_WRITE_FAILED);
    }
  };

  const disable = () => {
    try {
      rmSync(plistPath, { force: true });
    } catch {
      throw new Error(OPEN_AT_LOGIN_REMOVE_FAILED);
    }
    if (options.uid === null) return;
    try {
      options.bootout(`gui/${options.uid}/${LOGIN_LABEL}`);
    } catch {
      // Best effort. The file is gone, so the next login does not open Orbit.
    }
  };

  const set = (enabled: boolean): OpenAtLoginState => {
    if (!enabled) disable();
    else if (bundle === null) throw new Error(OPEN_AT_LOGIN_UNAVAILABLE);
    else enable(bundle);
    return status();
  };

  return { status, set, plistPath };
};

/** The real thing for the running sidecar. */
export const defaultOpenAtLogin = (): OpenAtLogin =>
  createOpenAtLogin({
    home: homedir(),
    execPath: process.execPath,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    bootout: spawnBootout,
  });
