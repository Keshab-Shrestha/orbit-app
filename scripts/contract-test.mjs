// Contract test: the protocol client checks of boot-check.mjs, run THROUGH the proxy.
// usage: node scripts/contract-test.mjs PROXY_BASE_URL PAIRING_TOKEN
// Checks: descriptor, session, pairing, ws ticket, server.getConfig Success, a stream with Chunk frames,
// JSON Ping/Pong, client close, and a second connection with a new ticket (reconnect).
const [base, token] = process.argv.slice(2);
if (!base || !token) { console.error("usage: contract-test.mjs PROXY_BASE_URL PAIRING_TOKEN"); process.exit(2); }
let failures = 0;
const ok = (m) => console.log("PASS", m);
const bad = (m) => { failures++; console.log("FAIL", m); };
const check = (cond, good, fail) => (cond ? ok(good) : bad(fail ?? good));

const desc = await (await fetch(`${base}/.well-known/orbit/environment`)).json();
check(desc.environmentId && desc.orchestrationProtocolVersion === 2, `descriptor: protocol ${desc.orchestrationProtocolVersion}, server ${desc.serverVersion}`, "descriptor");

const s0 = await (await fetch(`${base}/api/auth/session`)).json();
check(s0.authenticated === false, `session before pairing: unauthenticated, cookie ${s0.auth?.sessionCookieName}`, "session state");

const t0 = await fetch(`${base}/api/auth/websocket-ticket`, { method: "POST" });
check(t0.status === 401, "ticket without credential: 401", `ticket without credential: ${t0.status}`);

const pair = await fetch(`${base}/api/auth/browser-session`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential: token }),
});
const cookie = (pair.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
check(pair.ok && cookie, `pairing exchange: ${pair.status}, Set-Cookie passed through`, `pairing exchange: ${pair.status}`);

const s1 = await (await fetch(`${base}/api/auth/session`, { headers: { cookie } })).json();
check(s1.authenticated === true, "session after pairing: authenticated", "session after pairing");

async function openSocket() {
  const tr = await fetch(`${base}/api/auth/websocket-ticket`, { method: "POST", headers: { cookie } });
  const ticket = tr.ok ? await tr.json() : null;
  if (!ticket) throw new Error(`ticket: ${tr.status}`);
  const value = ticket.ticket ?? ticket.value ?? Object.values(ticket)[0];
  const url = base.replace(/^http/, "ws") + `/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(value)}`;
  const ws = new WebSocket(url, { headers: { cookie } });
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("ws error")); });
  const waiters = [];
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(String(ev.data)); } catch { return; }
    for (const f of Array.isArray(m) ? m : [m]) for (const w of [...waiters]) w(f);
  };
  const wait = (pred, ms = 20000) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    const w = (f) => { if (pred(f)) { clearTimeout(timer); waiters.splice(waiters.indexOf(w), 1); resolve(f); } };
    waiters.push(w);
  });
  return { ws, wait };
}

const a = await openSocket();
ok("websocket opened through the proxy with a fresh ticket");
let p = a.wait((f) => f._tag === "Exit" && f.requestId === "1");
a.ws.send(JSON.stringify({ _tag: "Request", id: "1", tag: "server.getConfig", payload: {}, headers: [] }));
const exit = (await p)?.exit;
check(exit?._tag === "Success", `RPC server.getConfig: Success, keys ${Object.keys(exit?.value ?? {}).slice(0, 6).join(",")}`, `RPC server.getConfig: ${JSON.stringify(exit).slice(0, 300)}`);

p = a.wait((f) => f._tag === "Chunk" && f.requestId === "2");
a.ws.send(JSON.stringify({ _tag: "Request", id: "2", tag: "subscribeServerConfig", payload: {}, headers: [] }));
const chunk = await p;
check(chunk && Array.isArray(chunk.values) && chunk.values.length > 0, `stream subscribeServerConfig: Chunk with ${chunk?.values?.length} value(s)`, "stream: no Chunk");
a.ws.send(JSON.stringify({ _tag: "Ack", requestId: "2" }));

p = a.wait((f) => f._tag === "Pong");
a.ws.send(JSON.stringify({ _tag: "Ping" }));
check(await p, "JSON Ping answered with Pong", "no Pong");

a.ws.send(JSON.stringify({ _tag: "Interrupt", requestId: "2" }));
const closed = new Promise((r) => { a.ws.onclose = (e) => r(e); });
a.ws.close(1000, "done");
const ce = await Promise.race([closed, new Promise((r) => setTimeout(() => r(null), 5000))]);
check(ce, `client close completes (code ${ce?.code})`, "client close did not complete");

// Reconnect: a new ticket and a new socket must work.
const b = await openSocket();
p = b.wait((f) => f._tag === "Exit" && f.requestId === "9");
b.ws.send(JSON.stringify({ _tag: "Request", id: "9", tag: "server.getConfig", payload: {}, headers: [] }));
check((await p)?.exit?._tag === "Success", "reconnect: new ticket, new socket, server.getConfig Success", "reconnect failed");
b.ws.close();
process.exit(failures ? 1 : 0);
