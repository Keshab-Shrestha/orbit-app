// Boot check against a running sidecar (loopback). No dependencies.
// usage: node scripts/boot-check.mjs BASE_URL PAIRING_TOKEN
// Checks: descriptor, session, pairing, websocket ticket, and RPC server.getConfig over /ws.
const [base, token] = process.argv.slice(2);
if (!base || !token) { console.error("usage: boot-check.mjs BASE_URL PAIRING_TOKEN"); process.exit(2); }
let failures = 0;
const ok = (m) => console.log("PASS", m);
const bad = (m) => { failures++; console.log("FAIL", m); };

const desc = await (await fetch(`${base}/.well-known/orbit/environment`)).json();
desc.environmentId && desc.orchestrationProtocolVersion === 2 ? ok(`descriptor: protocol ${desc.orchestrationProtocolVersion}, server ${desc.serverVersion}`) : bad("descriptor");

const s0 = await (await fetch(`${base}/api/auth/session`)).json();
s0.authenticated === false ? ok(`session before pairing: unauthenticated, cookie ${s0.auth.sessionCookieName}`) : bad("session state");

const t0 = await fetch(`${base}/api/auth/websocket-ticket`, { method: "POST" });
t0.status === 401 ? ok("ticket without credential: 401") : bad(`ticket without credential: ${t0.status}`);

const pair = await fetch(`${base}/api/auth/browser-session`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential: token }),
});
const cookie = (pair.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
pair.ok && cookie ? ok(`pairing exchange: ${pair.status}, cookie set`) : bad(`pairing exchange: ${pair.status}`);

const s1 = await (await fetch(`${base}/api/auth/session`, { headers: { cookie } })).json();
s1.authenticated === true ? ok("session after pairing: authenticated") : bad("session after pairing");

const tr = await fetch(`${base}/api/auth/websocket-ticket`, { method: "POST", headers: { cookie } });
const ticket = tr.ok ? await tr.json() : null;
ticket ? ok(`websocket ticket: ${tr.status}, keys ${Object.keys(ticket).join(",")}`) : bad(`ticket: ${tr.status}`);

const ticketValue = ticket?.ticket ?? ticket?.value ?? Object.values(ticket ?? {})[0];
const wsUrl = base.replace(/^http/, "ws") + `/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticketValue)}`;
const ws = new WebSocket(wsUrl, { headers: { cookie } });
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = (e) => rej(new Error("ws error " + (e.message ?? ""))); });
const result = await new Promise((resolve) => {
  const timer = setTimeout(() => resolve({ timeout: true }), 15000);
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(String(ev.data)); } catch { console.log("non-json frame:", String(ev.data).slice(0, 120)); return; }
    for (const f of Array.isArray(m) ? m : [m]) if (f._tag === "Exit" && f.requestId === "1") { clearTimeout(timer); resolve(f.exit); }
  };
  ws.send(JSON.stringify({ _tag: "Request", id: "1", tag: "server.getConfig", payload: {}, headers: [] }));
});
if (result._tag === "Success") ok(`RPC server.getConfig: Success, keys ${Object.keys(result.value).slice(0, 8).join(",")}`);
else bad(`RPC server.getConfig: ${JSON.stringify(result).slice(0, 300)}`);
ws.close();
process.exit(failures ? 1 : 0);
