// @effect-diagnostics nodeBuiltinImport:off -- request IDs for one MCP transport
import { randomUUID } from "node:crypto";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { journal } from "./MacActivity.ts";

export type Receipt = NonNullable<Awaited<ReturnType<typeof journal.review>>>;

// The private task id belongs to this authenticated transport only. Never forward
// Orbit control responses to the model or store opaque provider payloads.
export function taskChannel(send: (message: JSONRPCMessage) => Promise<void>, signal: AbortSignal) {
  const open = new Map<string, (result: unknown) => void>();
  const observers = new Map<string, (status: unknown) => void>();
  let cancel = false;
  signal.addEventListener(
    "abort",
    () => {
      for (const done of open.values()) done(null);
      observers.clear();
    },
    { once: true },
  );
  return {
    intercept(message: JSONRPCMessage) {
      if ("method" in message) {
        if (message.method === "notifications/tasks/status") {
          const params = message.params;
          if (typeof params?.taskId === "string") observers.get(params.taskId)?.(params.status);
        }
        return false;
      }
      if (typeof message.id === "string" && message.id.startsWith("orbit-control-")) {
        open.get(message.id)?.("result" in message ? message.result : null);
        return true;
      }
      return false;
    },
    capabilities(value: unknown) {
      const caps = value as { tasks?: { cancel?: unknown } } | undefined;
      cancel = !!caps?.tasks?.cancel;
    },
    attach(receipt: Receipt, task: unknown) {
      const { taskId, status } = task as { taskId?: unknown; status?: unknown };
      if (typeof taskId !== "string" || !taskId || taskId.length > 512 || observers.has(taskId)) {
        receipt("Unknown");
        return;
      }
      const apply = receipt.background(
        status,
        (stop) =>
          new Promise((resolve, reject) => {
            if (signal.aborted) return reject(Error());
            const id = "orbit-control-" + randomUUID();
            // @effect-diagnostics-next-line globalTimers:off -- bound provider status RPCs
            const timer = setTimeout(() => open.get(id)?.(null), 9000);
            open.set(id, (result) => {
              clearTimeout(timer);
              open.delete(id);
              const reply = result as { taskId?: unknown; status?: unknown } | null;
              if (reply?.taskId !== taskId) return reject(Error());
              if (["completed", "failed", "cancelled"].includes(String(reply.status)))
                observers.delete(taskId);
              resolve(reply.status);
            });
            void send({
              jsonrpc: "2.0",
              id,
              method: stop ? "tasks/cancel" : "tasks/get",
              params: { taskId },
            }).catch(() => open.get(id)?.(null));
          }),
        cancel,
      );
      if (apply && (status === "working" || status === "input_required"))
        observers.set(taskId, (next) => {
          apply(next);
          if (next === "completed" || next === "failed" || next === "cancelled") observers.delete(taskId);
        });
    },
  };
}
