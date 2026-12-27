// @effect-diagnostics nodeBuiltinImport:off -- Private profile configuration and bounded Node HTTP transport.
import { readFileSync, lstatSync } from "node:fs";
import { join } from "node:path";

export interface Endpoint {
  endpoint: string;
  token: string;
}

export function readPrivateFile(dir: string, file: string): unknown {
  const path = join(dir, file);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (
    !stat.isFile() ||
    stat.size > 65536 ||
    (process.platform !== "win32" && (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))
  )
    throw Error("Expected a private file owned by the Orbit user");
  return JSON.parse(readFileSync(path, "utf8"));
}

export function endpoint(value: unknown): Endpoint {
  const { endpoint, token } = value as Endpoint;
  const url = new URL(endpoint);
  if (
    !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    typeof token !== "string" ||
    !/^[a-zA-Z0-9._~-]{32,512}$/.test(token)
  )
    throw Error("Invalid private endpoint configuration");
  return { endpoint: url.href, token };
}

export async function post(
  service: Endpoint,
  body: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(3500);
  // @effect-diagnostics-next-line globalFetch:off -- Both callback-based plugin controls and Effect callers use this bounded, redirect-free transport.
  const reply = await fetch(service.endpoint, {
    method: "POST",
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + service.token },
    body: JSON.stringify(body),
  });
  if (!reply.ok || !reply.body) {
    await reply.body?.cancel();
    throw Error("Remote service unavailable");
  }
  const reader = reply.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let json = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32768) throw Error("Response too large");
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode());
  } finally {
    await reader.cancel();
  }
}
