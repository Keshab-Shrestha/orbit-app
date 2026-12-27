// @effect-diagnostics nodeBuiltinImport:off -- Private per-profile action journal, called from MCP transport callbacks.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { PluginGrant } from "./OrbitPlugins.ts";

const taskStates = {
  working: "Working",
  input_required: "Needs input",
  completed: "Completed",
  cancelled: "Cancelled",
  failed: "Failed",
} as const;
export type State =
  | "Working"
  | "Needs input"
  | "Cancelled"
  | "Checking"
  | "Cancel requested"
  | "Needs approval"
  | "Denied"
  | "Dispatched"
  | "Unknown"
  | "Completed"
  | "Failed";
type Row = {
  id: string;
  plugin: string;
  agent: string;
  project: string;
  thread: string;
  tool: string;
  at: number;
  state: State;
  background?: boolean;
};
const now = () => Math.floor(performance.timeOrigin + performance.now());
export function createJournal(home?: string) {
  const file = home ? join(home, "plugin-activity.json") : undefined;
  const policyFile = home ? join(home, "plugin-policy.json") : undefined;
  type Block = Pick<Row, "id" | "agent" | "project" | "plugin" | "tool">;
  let policy: { paused: boolean; blocks: Block[] } = { paused: false, blocks: [] };
  let valid = true;
  if (policyFile && existsSync(policyFile)) {
    try {
      const parsed = JSON.parse(readFileSync(policyFile, "utf8"));
      if (
        typeof parsed.paused !== "boolean" ||
        !Array.isArray(parsed.blocks) ||
        !parsed.blocks.every(
          (item: Block) =>
            item &&
            [item.agent, item.project, item.plugin, item.tool, item.id].every(
              (v) => typeof v === "string",
            ),
        )
      )
        throw Error();
      policy = parsed;
    } catch {
      valid = false;
      policy.paused = true;
    }
  }
  function commit(next: typeof policy) {
    if (!valid) return false;
    if (policyFile)
      try {
        const tmp = policyFile + "." + randomUUID();
        writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
        renameSync(tmp, policyFile);
      } catch {
        return false;
      }
    policy = next;
    return true;
  }
  const blocked = (r: Block) =>
    policy.paused ||
    policy.blocks.some(
      (b) =>
        b.agent === r.agent &&
        b.plugin === r.plugin &&
        b.project === r.project &&
        (b.tool === "*" || b.tool === r.tool),
    );
  type Control = { refresh: () => Promise<string>; cancel?: (() => Promise<string>) | undefined };
  const jobs = new Map<string, Control>();
  const active = (row: Row) =>
    ["Working", "Needs input", "Checking", "Cancel requested", "Dispatched"].includes(row.state);
  const pending = new Map<string, (allow: boolean) => void>();
  let rows: Row[] = [];
  if (file && existsSync(file)) {
    try {
      rows = JSON.parse(readFileSync(file, "utf8"))
        .slice(0, 100)
        .map((r: Row) => ({
          ...r,
          state: active(r) ? "Unknown" : r.state === "Needs approval" ? "Denied" : r.state,
        }));
    } catch {
      rows = [];
    }
  }
  function save() {
    if (!file) return true;
    try {
      const tmp = file + "." + randomUUID();
      writeFileSync(tmp, JSON.stringify(rows), { mode: 0o600, flag: "wx" });
      renameSync(tmp, file);
      return true;
    } catch {
      return false;
    }
  }
  function update(row: Row, state: State) {
    row.state = state;
    row.at = now();
    return save();
  }
  return {
    policy: () => policy,
    change(action: string, id: string) {
      let next = policy;
      if (action === "pause" || action === "resume")
        next = { ...policy, paused: action === "pause" };
      else if (action === "unblock")
        next = { ...policy, blocks: policy.blocks.filter((b) => b.id !== id) };
      else if (action === "block" || action === "blockproject") {
        const row = rows.find((r) => r.id === id);
        if (!row || policy.blocks.length >= 100) return "Request unavailable or limit reached.";
        const block = {
          id: randomUUID(),
          plugin: row.plugin,
          agent: row.agent,
          project: row.project,
          tool: action === "block" ? row.tool : "*",
        };
        if (
          policy.blocks.some(
            (b) =>
              b.agent === block.agent &&
              b.project === block.project &&
              b.plugin === block.plugin &&
              b.tool === block.tool,
          )
        )
          return "Already blocked.";
        next = { ...policy, blocks: [...policy.blocks, block] };
      } else return "Unknown action.";
      if (!commit(next)) return "Access changes unavailable. Check storage.";
      for (const row of rows) if (blocked(row)) pending.get(row.id)?.(false);
      return "Saved. " + (policy.paused ? "New tool calls paused." : "New calls require approval.");
    },
    async control(id: string, cancel: boolean) {
      const handle = jobs.get(id);
      if (!handle) return "Session unavailable. Check the provider.";
      const action = cancel ? handle.cancel : handle.refresh;
      if (!action) return "Cancellation unavailable.";
      return await action();
    },
    list: () =>
      rows.map((row) => ({
        ...row,
        ...(row.background
          ? {
              canRefresh: jobs.has(row.id) && !["Checking", "Cancel requested"].includes(row.state),
              canCancel:
                !!jobs.get(row.id)?.cancel && ["Working", "Needs input"].includes(row.state),
            }
          : {}),
      })),
    answer(id: string, allow: boolean) {
      const resolve = pending.get(id);
      if (!resolve) return "Request expired or already answered.";
      resolve(allow);
      return allow ? "Approved once. Checking access again." : "Request denied.";
    },
    close() {
      for (const resolve of pending.values()) resolve(false);
    },
    async review(
      grant: PluginGrant,
      tool: string,
      signal: AbortSignal,
      check: () => Promise<boolean>,
    ) {
      if (signal.aborted || pending.size >= 12 || !/^[-.a-zA-Z0-9_/:]{1,128}$/.test(tool)) return;
      const row: Row = {
        id: randomUUID(),
        plugin: grant.id,
        agent: grant.scope.agentId,
        project: grant.scope.projectId,
        thread: grant.scope.threadId ?? "",
        tool,
        at: now(),
        state: "Needs approval",
      };
      rows.unshift(row);
      if (rows.length > 100) {
        const old = rows.findLastIndex(
          (r) => r.state !== "Needs approval" && !active(r) && !jobs.has(r.id),
        );
        if (old < 0) {
          rows.shift();
          return;
        }
        rows.splice(old, 1);
      }
      if (!save()) {
        rows.shift();
        return;
      }
      if (blocked(row)) {
        update(row, "Denied");
        return;
      }
      const allowed = await new Promise<boolean>((resolve) => {
        const abort = () => finish(false);
        // @effect-diagnostics-next-line globalTimers:off -- Release pending requests on expiry or host teardown.
        const timer = setTimeout(abort, 45000);
        function finish(yes: boolean) {
          clearTimeout(timer);
          pending.delete(row.id);
          signal.removeEventListener("abort", abort);
          resolve(yes && now() - row.at < 45000);
        }
        pending.set(row.id, finish);
        signal.addEventListener("abort", abort, { once: true });
      });
      if (!allowed || !(await check().catch(() => false)) || signal.aborted || blocked(row)) {
        update(row, "Denied");
        return;
      }
      if (!update(row, "Dispatched")) {
        update(row, "Denied");
        return;
      }
      const unknown = () => {
        jobs.delete(row.id);
        if (active(row)) update(row, "Unknown");
      };
      signal.addEventListener("abort", unknown, { once: true });
      const finish = (state: "Failed" | "Completed" | "Unknown") => {
        if (row.state !== "Dispatched") return;
        signal.removeEventListener("abort", unknown);
        update(row, state);
      };
      function background(
        initial: unknown,
        query: (cancel: boolean) => Promise<unknown>,
        cancellable: boolean,
      ) {
        if (row.state !== "Dispatched") return;
        row.background = true;
        function observe(status: unknown) {
          // A missing status reply does not end the authenticated task. A
          // later notification from this same transport can settle it.
          if (signal.aborted || !jobs.has(row.id) || (!active(row) && row.state !== "Unknown")) return;
          const next =
            typeof status === "string" && Object.hasOwn(taskStates, status)
              ? taskStates[status as keyof typeof taskStates]
              : "Unknown";
          update(row, next);
          if (next !== "Unknown" && !active(row)) {
            jobs.delete(row.id);
            signal.removeEventListener("abort", unknown);
          }
        }
        async function run(cancel: boolean) {
          if (!jobs.has(row.id) || !["Working", "Needs input", "Unknown"].includes(row.state))
            return "Job changed. Review again.";
          if (cancel && row.state === "Unknown") return "Refresh the job first.";
          update(row, cancel ? "Cancel requested" : "Checking");
          try {
            if (
              !(await check()) ||
              signal.aborted ||
              !jobs.has(row.id) ||
              policy.blocks.some(
                (b) =>
                  b.agent === row.agent &&
                  b.plugin === row.plugin &&
                  b.project === row.project &&
                  (b.tool === "*" || b.tool === row.tool),
              )
            )
              throw Error();
            const status = await query(cancel);
            if (jobs.has(row.id)) observe(status);
          } catch {
            if (jobs.has(row.id)) update(row, "Unknown");
          }
          return "Provider job · " + row.state;
        }
        jobs.set(row.id, {
          refresh: () => run(false),
          cancel: cancellable ? () => run(true) : undefined,
        });
        observe(initial);
        return observe;
      }
      return Object.assign(finish, { background });
    },
  };
}

export const journal = createJournal(
  process.platform === "darwin" && process.env.ORBIT_MODE === "desktop"
    ? process.env.ORBIT_HOME
    : undefined,
);
