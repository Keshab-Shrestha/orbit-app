// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - a fake Telegram server on 127.0.0.1 for the tests. No real network.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

export interface FakeReply {
  readonly status?: number;
  readonly json?: unknown;
  readonly raw?: string;
}

export interface FakeCall {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown>;
}

const DEFAULTS: Record<string, unknown> = {
  getMe: { ok: true, result: { id: 7, is_bot: true, username: "orbit_test_bot" } },
  deleteWebhook: { ok: true, result: true },
  sendMessage: { ok: true, result: { message_id: 1 } },
  sendChatAction: { ok: true, result: true },
  setMyCommands: { ok: true, result: true },
  answerCallbackQuery: { ok: true, result: true },
};

/** `queue` puts one reply in front of the default for a method. getUpdates waits a little when it has no reply, like a long poll. */
export const startFakeTelegram = async () => {
  const calls: FakeCall[] = [];
  const queues = new Map<string, FakeReply[]>();
  const server = NodeHttp.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const path = req.url ?? "";
      const method = path.split("/").pop() ?? "";
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      } catch {
        body = {};
      }
      calls.push({ method, path, body });
      const queued = queues.get(method)?.shift();
      const send = (reply: FakeReply) => {
        res.statusCode = reply.status ?? 200;
        res.setHeader("content-type", "application/json");
        res.end(reply.raw ?? JSON.stringify(reply.json ?? {}));
      };
      if (queued !== undefined) return send(queued);
      if (method === "getUpdates") {
        const timer = setTimeout(() => send({ json: { ok: true, result: [] } }), 15);
        res.on("close", () => clearTimeout(timer));
        return;
      }
      send({ json: DEFAULTS[method] ?? { ok: false } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as NodeNet.AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    calls,
    methods: () => calls.map((call) => call.method),
    count: (method: string) => calls.filter((call) => call.method === method).length,
    queue: (method: string, ...replies: FakeReply[]) => {
      queues.set(method, [...(queues.get(method) ?? []), ...replies]);
    },
    /** The updates of one getUpdates answer. */
    updates: (...updates: unknown[]): FakeReply => ({ json: { ok: true, result: updates } }),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

export type FakeTelegram = Awaited<ReturnType<typeof startFakeTelegram>>;

/** A private-chat message update. */
export const privateMessage = (
  updateId: number,
  chatId: number | string,
  over: Record<string, unknown> = {},
  messageId = updateId,
) => ({
  update_id: updateId,
  message: {
    message_id: messageId,
    date: 1,
    chat: { id: chatId, type: "private", first_name: "Asha", last_name: "Rai" },
    from: { id: chatId, is_bot: false, first_name: "Asha", last_name: "Rai" },
    text: "hello there",
    ...over,
  },
});

export const waitFor = async (condition: () => boolean, ms = 3_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

/** A button press from a private chat. */
export const callbackQuery = (updateId: number, chatId: number | string, data: string, id = `cb${updateId}`) => ({
  update_id: updateId,
  callback_query: {
    id,
    from: { id: chatId, is_bot: false, first_name: "Asha" },
    message: { message_id: 1, date: 1, chat: { id: chatId, type: "private", first_name: "Asha" } },
    data,
  },
});
