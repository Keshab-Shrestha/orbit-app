// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalJsonInEffect:off -- small private, atomically replaced Telegram state file.
import * as Fs from "node:fs";
import * as Path from "node:path";
import { randomUUID } from "node:crypto";
import type { TelegramWorkflowDelivery, TelegramWorkflowDestination } from "@orbit/contracts";
import { writePrivateJson } from "./TelegramAllowList.ts";
import { redactSecrets } from "./redact.ts";

export interface WorkflowNotice {
  readonly id: string;
  readonly title: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly checkout: string;
  readonly kind: "tool_approval" | "review" | "result" | "failed";
  readonly result?: string;
}

type StoredNotice = TelegramWorkflowDelivery & {
  readonly configId: string;
  readonly chatId: string;
  readonly body: string;
  readonly link: string;
};

interface StoredOutbox {
  readonly config: (TelegramWorkflowDestination & { readonly id: string }) | null;
  readonly rows: ReadonlyArray<StoredNotice>;
  readonly receipts: ReadonlyArray<string>;
}

const FILE = "workflow-delivery.json";
const KEEP = 200;
const SEND_LIMIT = 5;
const sendingInterrupted = "Telegram delivery was interrupted. Check the destination before retrying.";

export function workflowReviewOrigin(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password &&
      url.pathname === "/" && !url.search && !url.hash ? url.origin : null;
  } catch {
    return null;
  }
}

function read(dir: string): StoredOutbox {
  try {
    const saved = JSON.parse(Fs.readFileSync(Path.join(dir, FILE), "utf8")) as StoredOutbox;
    if (!Array.isArray(saved.rows)) return { config: null, rows: [], receipts: [] };
    return {
      config: saved.config,
      receipts: Array.isArray(saved.receipts) ? saved.receipts : saved.rows.map((row) => row.id),
      rows: saved.rows.map((row) => row.status === "sending"
        ? { ...row, status: "failed", error: sendingInterrupted } : row),
    };
  } catch {
    return { config: null, rows: [], receipts: [] };
  }
}

const bounded = (text: string, limit: number) => Array.from(redactSecrets(text).trim()).slice(0, limit).join("");

export function createTelegramWorkflowOutbox(dir: string, now: () => number = Date.now) {
  let state = read(dir);
  let inFlight = false;

  function save(next: StoredOutbox) {
    writePrivateJson(dir, FILE, next);
    state = next;
  }

  function change(id: string, patch: Pick<StoredNotice, "status" | "error">) {
    save({ ...state, rows: state.rows.map((row) => row.id === id ? { ...row, ...patch } : row) });
  }

  function configure(destination: TelegramWorkflowDestination | null) {
    if (destination?.chatId === state.config?.chatId && destination?.reviewOrigin === state.config?.reviewOrigin) return;
    const config = destination ? { ...destination, id: randomUUID() } : null;
    save({ ...state, config, rows: state.rows.map((row) => row.status === "queued" || row.status === "failed"
      ? { ...row, status: "cancelled", error: "The automation destination changed." } : row) });
  }

  function enqueue(notice: WorkflowNotice) {
    const config = state.config;
    if (!config || state.receipts.includes(notice.id)) return;
    const route = new URL("/" + encodeURIComponent(notice.environmentId) + "/" + encodeURIComponent(notice.threadId), config.reviewOrigin);
    if (notice.kind !== "tool_approval") route.searchParams.set("run", notice.runId);
    const statusLine = {
      review: "Ready for your approval",
      tool_approval: "Approval needed in Orbit",
      result: "Run completed",
      failed: "Run failed",
    }[notice.kind];
    const result = notice.result ? "\n\n" + bounded(notice.result, 1_000) : "";
    const body = `${statusLine} · ${bounded(notice.title, 160)}\nCheckout: ${bounded(notice.checkout, 500)}${result}`;
    const row: StoredNotice = {
      id: notice.id, title: bounded(notice.title, 160), status: "queued", error: null, createdAtMs: now(),
      configId: config.id, chatId: config.chatId, link: route.href, body,
    };
    const rows = [row, ...state.rows].filter(({ status }, index) => index < KEEP || (status !== "sent" && status !== "cancelled"));
    save({ ...state, rows, receipts: [notice.id, ...state.receipts].slice(0, 10_000) });
  }

  async function drain(send: (row: StoredNotice) => Promise<string | null>, isAllowed: (chatId: string) => boolean) {
    if (inFlight) return;
    inFlight = true;
    try {
      const queued = state.rows.filter((row) => row.status === "queued").slice(-SEND_LIMIT).reverse();
      for (const row of queued) {
        if (state.config?.id !== row.configId || !isAllowed(row.chatId)) {
          change(row.id, { status: "cancelled", error: "The destination is no longer allowed." });
          continue;
        }
        change(row.id, { status: "sending", error: null });
        let error: string | null;
        try { error = await send(row); }
        catch { error = "Orbit could not reach Telegram."; }
        change(row.id, { status: error === null ? "sent" : "failed", error });
      }
    } finally {
      inFlight = false;
    }
  }

  return {
    configure,
    enqueue,
    drain,
    retry: (id: string) => {
      const row = state.rows.find((item) => item.id === id);
      if (row?.status !== "failed" || row.configId !== state.config?.id) return false;
      change(id, { status: "queued", error: null });
      return true;
    },
    status: () => ({
      destination: state.config ? { chatId: state.config.chatId, reviewOrigin: state.config.reviewOrigin } : null,
      deliveries: state.rows.toSorted((a, b) => Number(b.status === "failed") - Number(a.status === "failed"))
        .slice(0, 15).map(({ id, title, status, error, createdAtMs }) =>
        ({ id, title, status, error, createdAtMs })),
    }),
  };
}
