// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off globalFetch:off - a plain child process with a polled health check; the Effect layer wraps it.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import { promisify } from "node:util";

import { signalProcessGroup } from "@orbit/provider-core/server/processGroup";

// ADR-091. One local OmniRoute server, started only when the owner asks.
// The child has its own process group, a small environment and a log file with mode 0600.

export const OMNIROUTE_DEFAULT_PORT = 20128;
export const NOT_INSTALLED_MESSAGE = "OmniRoute is not installed. Run npm i -g omniroute.";
/** The only variables the child gets. No Orbit, Anthropic or Claude variable passes. */
export const CHILD_ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "TMPDIR"] as const;

const HEALTH_TIMEOUT_MS = 60_000;
const HEALTH_POLL_MS = 500;
const KILL_GRACE_MS = 5_000;
const execFileAsync = promisify(execFile);

export type OmniRouteProcessState = "stopped" | "starting" | "running" | "error";
export interface OmniRouteProcessStatus {
  readonly state: OmniRouteProcessState;
  readonly port: number | null;
  readonly pid: number | null;
  readonly message: string | null;
}

export interface OmniRouteProcessOptions {
  /** Folder for the log and the ledger. */
  readonly dir: string;
  /** Read at each start, so a changed setting applies at the next start. */
  readonly binaryPath: () => string;
  readonly port?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly healthTimeoutMs?: number;
  readonly healthPollMs?: number;
  readonly killGraceMs?: number;
}

interface LedgerEntry {
  readonly pid: number;
  readonly pgid: number;
  readonly startTime: string;
  readonly port: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const psField = async (field: "lstart" | "command", pid: number): Promise<string | null> => {
  try {
    const { stdout } = await execFileAsync("ps", ["-o", `${field}=`, "-p", String(pid)], {
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    });
    const text = stdout.trim();
    return text.length === 0 ? null : text;
  } catch {
    return null;
  }
};

/** Resolves `binaryPath` on `PATH`. Returns null when no executable file exists. */
export function resolveBinary(binaryPath: string, pathEnv: string | undefined): string | null {
  const candidates = binaryPath.includes("/")
    ? [binaryPath]
    : (pathEnv ?? "")
        .split(NodePath.delimiter)
        .filter((entry) => entry.length > 0)
        .map((entry) => NodePath.join(entry, binaryPath));
  for (const candidate of candidates) {
    try {
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
      if (NodeFS.statSync(candidate).isFile()) return candidate;
    } catch {
      // Try the next folder.
    }
  }
  return null;
}

/** True when nothing listens on the port. */
export const isPortFree = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const server = NodeNet.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });

export function minimalChildEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of CHILD_ENV_KEYS) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export function createOmniRouteProcess(options: OmniRouteProcessOptions) {
  const port = options.port ?? OMNIROUTE_DEFAULT_PORT;
  const healthTimeoutMs = options.healthTimeoutMs ?? HEALTH_TIMEOUT_MS;
  const healthPollMs = options.healthPollMs ?? HEALTH_POLL_MS;
  const killGraceMs = options.killGraceMs ?? KILL_GRACE_MS;
  const ledgerPath = NodePath.join(options.dir, "omniroute-ledger.json");
  const logPath = NodePath.join(options.dir, "omniroute.log");
  const sourceEnv = options.env ?? process.env;

  let status: OmniRouteProcessStatus = { state: "stopped", port: null, pid: null, message: null };
  let child: ChildProcess | null = null;
  let stopping = false;

  const set = (next: OmniRouteProcessStatus) => {
    status = next;
  };
  const fail = (message: string): never => {
    set({ state: "error", port: null, pid: null, message });
    throw new Error(message);
  };
  const forgetLedger = () => NodeFS.rmSync(ledgerPath, { force: true });

  /** Ends a process group: TERM, then KILL after the grace time. */
  const endGroup = async (pid: number) => {
    const signal = (name: NodeJS.Signals) => {
      try {
        signalProcessGroup(pid, name);
      } catch {
        // The group is gone.
      }
    };
    signal("SIGTERM");
    const deadline = Date.now() + killGraceMs;
    while (isAlive(pid) && Date.now() < deadline) await sleep(50);
    if (isAlive(pid)) signal("SIGKILL");
  };

  /** Kills a server that an earlier sidecar left. It checks the start time and the command, so a recycled pid is safe. */
  const reapOrphan = async () => {
    let entry: LedgerEntry;
    try {
      entry = JSON.parse(NodeFS.readFileSync(ledgerPath, "utf8")) as LedgerEntry;
    } catch {
      return;
    }
    const startTime = await psField("lstart", entry.pid);
    const command = await psField("command", entry.pid);
    if (startTime === entry.startTime && command !== null && command.includes("omniroute")) {
      await endGroup(entry.pgid);
    }
    forgetLedger();
  };

  const waitHealthy = async (running: ChildProcess): Promise<void> => {
    const deadline = Date.now() + healthTimeoutMs;
    while (Date.now() < deadline) {
      if (running.exitCode !== null || running.signalCode !== null) {
        fail(`OmniRoute stopped while it started. Read the log: ${logPath}`);
      }
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
          signal: AbortSignal.timeout(2_000),
        });
        if (response.status === 200) return;
      } catch {
        // Not ready yet.
      }
      await sleep(healthPollMs);
    }
    await endGroup(running.pid!);
    forgetLedger();
    fail("OmniRoute did not answer in time. Read the log: " + logPath);
  };

  const start = async (): Promise<OmniRouteProcessStatus> => {
    if (status.state === "starting") throw new Error("OmniRoute is already starting.");
    if (status.state === "running") return status;
    set({ state: "starting", port, pid: null, message: null });
    await reapOrphan();
    const binary = resolveBinary(options.binaryPath(), sourceEnv.PATH);
    if (binary === null) return fail(NOT_INSTALLED_MESSAGE);
    if (!(await isPortFree(port))) return fail(`Port ${port} is in use.`);

    NodeFS.mkdirSync(options.dir, { recursive: true, mode: 0o700 });
    const logFd = NodeFS.openSync(logPath, "a", 0o600);
    NodeFS.chmodSync(logPath, 0o600);
    let running: ChildProcess;
    try {
      running = spawn(binary, ["serve", "--port", String(port), "--no-open"], {
        detached: true,
        stdio: ["ignore", logFd, logFd],
        env: minimalChildEnv(sourceEnv),
      });
    } finally {
      NodeFS.closeSync(logFd);
    }
    const spawnError = new Promise<Error>((resolve) => running.once("error", resolve));
    const pid = running.pid;
    if (pid === undefined) return fail(`OmniRoute did not start: ${(await spawnError).message}`);
    child = running;
    stopping = false;
    running.once("exit", () => {
      if (child !== running) return;
      child = null;
      forgetLedger();
      if (!stopping) {
        set({ state: "error", port: null, pid: null, message: `OmniRoute stopped. Read the log: ${logPath}` });
      }
    });
    const startTime = (await psField("lstart", pid)) ?? "";
    const entry: LedgerEntry = { pid, pgid: pid, startTime, port };
    NodeFS.writeFileSync(ledgerPath, JSON.stringify(entry), { mode: 0o600 });
    set({ state: "starting", port, pid, message: null });

    await waitHealthy(running);
    set({ state: "running", port, pid, message: null });
    return status;
  };

  const stop = async (): Promise<OmniRouteProcessStatus> => {
    stopping = true;
    const current = child;
    if (current?.pid !== undefined) await endGroup(current.pid);
    else await reapOrphan();
    child = null;
    forgetLedger();
    set({ state: "stopped", port: null, pid: null, message: null });
    return status;
  };

  return { start, stop, reapOrphan, getStatus: () => status, logPath, ledgerPath };
}

export type OmniRouteProcess = ReturnType<typeof createOmniRouteProcess>;
