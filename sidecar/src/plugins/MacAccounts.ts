// @effect-diagnostics nodeBuiltinImport:off -- Native Mac OAuth and private desktop IPC.
import { journal } from "./MacActivity.ts";
import { marketplaces } from "./Marketplaces.ts";
import { chatGrants } from "./ChatGrants.ts";
import { accountMetadata, probeAccount, renderEndpoint } from "./AccountProbe.ts";
import { performance } from "node:perf_hooks";
const epoch = () => performance.timeOrigin + performance.now();
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createServer as ipcServer } from "node:net";
import { chmodSync } from "node:fs";

import { promisify } from "node:util";
import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { sendComputerCommand } from "../computer/ComputerClient.ts";

const origins: Record<string, readonly string[]> = {
  "https://app.viralexplainers.com": [],
  "https://connect.composio.dev": ["https://login.composio.dev"],
  "https://mcp.supabase.com": ["https://api.supabase.com", "https://supabase.com"],
  "https://mcp.higgsfield.ai": ["https://higgsfield.ai"],
  "https://mcp.figma.com": ["https://www.figma.com", "https://api.figma.com"],
  "https://mcp.notion.com": ["https://api.notion.com", "https://www.notion.so"],
  "https://api.githubcopilot.com": ["https://github.com"],
};

export function validAccountUrl(source: string) {
  if (!URL.canParse(source)) return false;
  const u = new URL(source);
  if (accountMetadata.has(u.origin + "/mcp")) return accountMetadata.has(source);
  return (
    Object.hasOwn(origins, u.origin) &&
    !u.username &&
    !u.password &&
    !u.hash &&
    (u.pathname === "/mcp" || u.pathname === "/mcp/")
  );
}

const home = process.env.ORBIT_HOME;
const key = (id: string) =>
  createHash("sha256")
    .update(JSON.stringify([home, id]))
    .digest("hex");
async function entry(id: string) {
  if (!home || process.platform !== "darwin" || !id)
    throw Error("Unsupported connection");
  const { AsyncEntry } = await import("@napi-rs/keyring");
  return new AsyncEntry("dev.orbit.app.mcp", key(id));
}

type Credentials = { source: string; access_token: string; expires?: number };
const operations = new Map<string, AbortController>();
const states = new Map<string, string>();
export async function bearer(id: string, source: string) {
  if (!home || !validAccountUrl(source)) return undefined;
  const raw = await (await entry(id)).getPassword();
  if (!raw) return undefined;
  const value: Credentials = JSON.parse(raw);
  if (value.source !== source) throw Error("Reconnect");
  if (value.expires && value.expires <= epoch()) {
    states.set(id, "Expired · Reconnect");
    throw Error("Reconnect");
  }
  return value.access_token;
}

export function callbackCode(path: string, expected: string) {
  if (!path.startsWith("/callback?")) return null;
  const url = new URL(path, "http://127.0.0.1");
  const q = url.searchParams;
  return url.pathname === "/callback" &&
    q.getAll("state").length === 1 &&
    q.get("state") === expected &&
    q.getAll("code").length === 1 &&
    !q.has("error")
    ? q.get("code")
    : null;
}

export async function authorizeAccount(
  id: string, source: string, signal: AbortSignal,
  openBrowser: (url: URL) => Promise<void>,
  request: typeof fetch = fetch,
) {
  if (!validAccountUrl(source)) throw Error();
  const serverUrl = new URL(source);
  const permitted = (url: URL) =>
    !url.username &&
    !url.password &&
    (url.origin === serverUrl.origin || origins[serverUrl.origin]?.includes(url.origin));
  const state = randomUUID();
  const { promise, resolve } = Promise.withResolvers<string | null>();
  let accepted = false;
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const path = req.url ?? "";
    const code = callbackCode(path, state);
    const params = new URLSearchParams(path.slice("/callback?".length));
    const denied = path.startsWith("/callback?") && params.getAll("state").length === 1 &&
      params.get("state") === state && params.has("error") && !params.has("code");
    if (accepted || req.method !== "GET" || (!code && !denied) || req.headers.host !== authority) {
      res.writeHead(400).end("Invalid sign-in callback.");
      return;
    }
    accepted = true;
    res.end(denied ? "Sign-in declined. Return to Orbit." : "Return to Orbit to finish signing in.");
    resolve(code);
  });
  let authority = "";
  try {
    await new Promise<void>((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    authority = "127.0.0.1:" + address.port;
    const redirectUrl = "http://" + authority + "/callback";
    let verifier = "";
    let client: Awaited<ReturnType<OAuthClientProvider["clientInformation"]>>;
    let saved: Credentials | undefined;
    const provider: OAuthClientProvider = {
      redirectUrl,
      state: () => state,
      clientMetadata: {
        client_name: "Orbit for Mac",
        redirect_uris: [redirectUrl],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
        response_types: ["code"],
      },
      clientInformation: () => client,
      saveClientInformation: (value) => {
        client = value;
      },
      tokens: () => undefined,
      saveTokens: (tokens) => {
        saved = {
          source,
          access_token: tokens.access_token,
          ...(tokens.expires_in !== undefined
            ? { expires: epoch() + tokens.expires_in * 1000 }
            : {}),
        };
      },
      saveCodeVerifier: (value) => {
        verifier = value;
      },
      codeVerifier: () => verifier,
      redirectToAuthorization: async (url) => {
        if (
          !permitted(url) ||
          url.searchParams.get("state") !== state ||
          url.searchParams.get("code_challenge_method") !== "S256"
        )
          throw Error();
        signal.throwIfAborted();
        states.set(id, "Waiting for browser");
        await openBrowser(url);
      },
    };
    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (!permitted(url)) throw Error();
      return request(input, { ...init, signal, redirect: "error" });
    };
    const metadata = accountMetadata.get(source);
    const options = { serverUrl, fetchFn, ...(metadata ? { resourceMetadataUrl: new URL(metadata) } : {}) };
    if ((await auth(provider, options)) === "REDIRECT") {
      signal.throwIfAborted();
      const authorizationCode = await Promise.race([
        promise,
        new Promise<never>((_, reject) =>
          signal.addEventListener("abort", () => reject(Error()), { once: true }),
        ),
      ]);
      if (!authorizationCode) throw new Error("Sign-in declined");
      states.set(id, "Verifying account");
      await auth(provider, { ...options, authorizationCode });
    }
    signal.throwIfAborted();
    if (!saved) throw Error();
    return saved;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function renderKey(signal: AbortSignal): Promise<Credentials> {
  const script = 'text returned of (display dialog "Enter your Render API key for mcp.render.com. Orbit will store it in macOS Keychain." default answer "" with hidden answer buttons {"Cancel", "Save"} default button "Save" cancel button "Cancel" with title "Orbit · Render")';
  const { stdout } = await promisify(execFile)("/usr/bin/osascript", ["-e", script], { signal });
  const token = stdout.trim();
  if (!/^[!-~]{8,2048}$/.test(token)) throw Error();
  return { source: renderEndpoint, access_token: token };
}

async function connect(id: string, source: string, signal: AbortSignal) {
  const saved = source === renderEndpoint ? await renderKey(signal) : await authorizeAccount(id, source, signal, async (url) => {
    await promisify(execFile)("/usr/bin/open", [url.href], { signal });
  });
  const account = await entry(id);
  if ((await enabledServer(id)) !== source) throw Error();
  signal.throwIfAborted();
  await account.setPassword(JSON.stringify(saved), signal);
}

async function enabledServer(id: string) {
  const result = await sendComputerCommand({ cmd: "plugin", op: "list" });
  if (result.kind !== "reply" || !result.reply.ok || !Array.isArray(result.reply.plugins))
    throw Error();
  const plugin = result.reply.plugins.find((item: any) => item?.id === id);
  return plugin?.source;
}

async function accountAction(id: string, action: string) {
  if (action === "jobstatus" || action === "jobcancel") return journal.control(id, action === "jobcancel");
  if (action === "activity") return JSON.stringify({ calls: journal.list(), ...journal.policy() });
  if (["pause", "resume", "block", "unblock", "blockproject"].includes(action))
    return journal.change(action, id);
  if (action === "approve" || action === "deny") return journal.answer(id, action === "approve");
  if (action === "cancel") {
    operations.get(id)?.abort();
    return "Cancellation requested";
  }
  if (operations.has(id)) return states.get(id);
  // Local deletion must still work when a server has been disabled or untrusted.
  if (action === "disconnect") {
    await (await entry(id)).deleteCredential();
    states.set(id, "Removed from Keychain · Revoke provider access separately");
    return states.get(id);
  }
  const source = await enabledServer(id);
  if (!source || !validAccountUrl(source)) return "Enable and trust a supported server first";
  if (operations.has(id)) return states.get(id);
  if (action === "status") {
    const last = states.get(id);
    if (last && last !== "Saved in Keychain") return last;
    try {
      return (await bearer(id, source)) ? "Saved in Keychain" : "Sign-in required";
    } catch {
      return states.get(id) === "Expired · Reconnect" ? "Expired · Reconnect" : "Check Keychain or reconnect";
    }
  }
  if (action === "connect") {
    const controller = new AbortController();
    operations.set(id, controller);
    states.set(id, "Preparing sign-in");
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]);
    void connect(id, source, signal)
      .then(
        () => states.set(id, "Saved in Keychain"),
        (cause: unknown) => {
          states.set(
            id,
            signal.aborted
              ? "Sign-in cancelled or expired"
              : cause instanceof Error && cause.message === "Sign-in declined"
                ? "Sign-in declined"
                : "Sign-in failed · Check provider support and Keychain",
          );
        },
      )
      .finally(() => operations.delete(id));
  }
  return states.get(id);
}

// Only the main desktop window can initiate sign-in. No token crosses this socket.
export async function accountBridge(bootstrap: string) {
  if (process.platform !== "darwin" || !home) return;
  const derive = (label: string) =>
    createHash("sha256")
      .update("orbit.plugins." + label + "." + bootstrap)
      .digest("hex");
  const path = "/tmp/orbit-plugins-" + derive("path").slice(0, 32);
  const credential = derive("control") + " ";
  const server = ipcServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.setTimeout(10000, () => socket.destroy());
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk.toString();
      if (data.length > 2048) return socket.destroy();
      if (!data.includes("\n")) return;
      socket.removeAllListeners("data");
      if (!data.startsWith(credential)) return socket.destroy();
      if (data === credential + "catalog public\n") {
        void marketplaces().then(reply => socket.end(reply), () => socket.destroy());
        return;
      }
      if (data.startsWith(credential + "chat ")) {
        const payload = data.slice(credential.length + 5, -1);
        void chatGrants.manage(payload).then(reply => socket.end(reply), () => socket.destroy());
        return;
      }
      const m =
        /^(probe|connect|cancel|status|disconnect|activity|jobstatus|jobcancel|approve|deny|pause|resume|block|blockproject|unblock) ([a-zA-Z0-9_-]{1,128})\n$/.exec(
          data.slice(credential.length),
        );
      if (!m) return socket.destroy();
      if (m[1] === "probe") {
        const id = m[2]!;
        socket.setTimeout(20000);
        const controller = new AbortController();
        socket.once("close", () => controller.abort());
        void enabledServer(id).then(async (source) => {
          const result = await probeAccount(source, AbortSignal.any([controller.signal, AbortSignal.timeout(17000)]), async () => {
            if ((await enabledServer(id)) !== source) throw Error();
            return bearer(id, source).catch(() => undefined);
          });
          socket.end(JSON.stringify(result));
        }).catch(() => socket.destroy());
        return;
      }
      void accountAction(m[2]!, m[1]!).then(
        (result) => socket.end(result ?? "Unavailable"),
        () => socket.end("Account unavailable · Check Keychain and server settings"),
      );
    });
  });
  await new Promise<void>((ok, fail) => server.once("error", fail).listen(path, ok));
  chmodSync(path, 0o600);

  return () => {
    chatGrants.clear();
    journal.close();
    for (const op of operations.values()) op.abort();
    server.close();
  };
}
