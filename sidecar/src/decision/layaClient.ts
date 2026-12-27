// @effect-diagnostics nodeBuiltinImport:off globalTimers:off extendsNativeError:off - Laya is a local child process, spoken to with plain Node streams and timers. Errors are caught in the route.
import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// ADR-174. A small client for the local Laya model (convaiinnovations/laya). Laya runs as an MCP server over stdio: Orbit starts it on the first
// call, keeps it warm, and stops it after a quiet time (the model holds memory). Only `laya_predict` is called. Nothing is sent over the network:
// the child gets HF_HUB_OFFLINE=1, so the weights must already be in the cache. Laya only answers a question; it never acts.

const PROTOCOL_VERSION = "2025-06-18";
/** The first call loads the model. */
const FIRST_CALL_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 10_000;
/** Stop the child after this long without a call. */
const IDLE_MS = 10 * 60_000;
/** Where `laya-mcp-server` is when the owner follows the Laya install guide. `ORBIT_LAYA_MCP` overrides it. */
export const defaultLayaCommand = (): string => process.env.ORBIT_LAYA_MCP?.trim() || join(homedir(), "laya", ".venv", "bin", "laya-mcp-server");

export class LayaUnavailableError extends Error {
  override readonly name = "LayaUnavailableError";
}
export class LayaCallError extends Error {
  override readonly name = "LayaCallError";
}

export type SpawnLaya = (command: string, env: NodeJS.ProcessEnv) => ChildProcessWithoutNullStreams;

const spawnLaya: SpawnLaya = (command, env) => nodeSpawn(command, [], { env, stdio: ["pipe", "pipe", "pipe"] });

/** The few variables that the child needs. Provider keys of the sidecar are not passed on. */
function childEnv(): NodeJS.ProcessEnv {
  const keep = ["PATH", "HOME", "TMPDIR", "LANG", "HF_HOME", "XDG_CACHE_HOME"] as const;
  const env: NodeJS.ProcessEnv = { LAYA_DEVICE: "mps", LAYA_PRELOAD: "1", LAYA_MODELS: "english", HF_HUB_OFFLINE: "1" };
  for (const name of keep) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export interface LayaClient {
  /** Asks Laya the questions about the state. Returns `answers` of the result. */
  readonly predict: (state: Readonly<Record<string, unknown>>, questions: Readonly<Record<string, unknown>>) => Promise<Readonly<Record<string, unknown>>>;
  readonly close: () => void;
}

export function createLayaClient(options: { readonly command?: string; readonly spawn?: SpawnLaya; readonly idleMs?: number } = {}): LayaClient {
  const spawnChild = options.spawn ?? spawnLaya;
  const idleMs = options.idleMs ?? IDLE_MS;
  let child: ChildProcessWithoutNullStreams | null = null;
  let ready: Promise<void> | null = null;
  let warm = false;
  let nextId = 1;
  let buffer = "";
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const pending = new Map<number, Pending>();

  const failAll = (error: Error) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  };

  const stop = () => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
    const old = child;
    child = null;
    ready = null;
    warm = false;
    buffer = "";
    if (old !== null && !old.killed) old.kill();
  };

  const onLine = (line: string) => {
    let message: { id?: unknown; result?: unknown; error?: { message?: unknown } };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      return; // Not a protocol line.
    }
    if (typeof message.id !== "number") return;
    const entry = pending.get(message.id);
    if (entry === undefined) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error !== undefined) entry.reject(new LayaCallError(typeof message.error.message === "string" ? message.error.message : "Laya refused the call."));
    else entry.resolve(message.result);
  };

  const send = (payload: object) => child?.stdin.write(`${JSON.stringify(payload)}\n`);

  const request = (method: string, params: object, timeoutMs: number): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new LayaCallError(`Laya did not answer in ${Math.round(timeoutMs / 1000)} seconds.`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      send({ jsonrpc: "2.0", id, method, params });
    });

  const start = (): Promise<void> => {
    const command = options.command ?? defaultLayaCommand();
    if (options.spawn === undefined && !existsSync(command)) {
      return Promise.reject(new LayaUnavailableError(`Laya is not installed at ${command}. Install it, or set ORBIT_LAYA_MCP to its laya-mcp-server.`));
    }
    const spawned = spawnChild(command, childEnv());
    child = spawned;
    spawned.stdout.setEncoding("utf8");
    spawned.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        onLine(buffer.slice(0, newline).trim());
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    });
    spawned.stderr.resume(); // Laya logs a warning at load. Nothing reads it.
    spawned.on("error", (cause) => {
      failAll(new LayaUnavailableError(`Laya could not start: ${cause.message}`));
      stop();
    });
    spawned.on("exit", () => {
      failAll(new LayaCallError("Laya stopped."));
      if (child === spawned) stop();
    });
    return request("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "orbit", version: "0" } }, FIRST_CALL_TIMEOUT_MS).then(() => {
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
    });
  };

  const predictNow: LayaClient["predict"] = async (state, questions) => {
    if (ready === null) ready = start();
    try {
      await ready;
    } catch (cause) {
      stop();
      throw cause;
    }
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(stop, idleMs);
    idleTimer.unref?.();
    const result = (await request("tools/call", { name: "laya_predict", arguments: { state, questions, model: "auto" } }, warm ? CALL_TIMEOUT_MS : FIRST_CALL_TIMEOUT_MS)) as {
      readonly isError?: boolean;
      readonly content?: ReadonlyArray<{ readonly text?: unknown }>;
    };
    warm = true;
    const text = result.content?.[0]?.text;
    if (result.isError === true || typeof text !== "string") throw new LayaCallError("Laya gave no answer.");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new LayaCallError("Laya gave an answer that is not JSON.");
    }
    const answers = (parsed as { readonly answers?: unknown } | null)?.answers;
    if (typeof answers !== "object" || answers === null) throw new LayaCallError("Laya gave no answers.");
    return answers as Readonly<Record<string, unknown>>;
  };

  // Laya serves one call at a time: six calls at once made it exit. A call waits for the one before it, whatever that one gave.
  let queue: Promise<unknown> = Promise.resolve();
  const predict: LayaClient["predict"] = (state, questions) => {
    const run = queue.then(() => predictNow(state, questions));
    queue = run.catch(() => undefined);
    return run;
  };

  return { predict, close: stop };
}

/** The client of the running sidecar. It starts Laya on the first call only. */
export const layaClient: LayaClient = createLayaClient();
