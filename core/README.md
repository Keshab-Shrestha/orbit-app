# core

The Rust core of Orbit. It has four crates: `orbit-proxy` (M0, M2, computer control stage 2a), `orbit-store` (M1a, M1b, M1c, M1d-1, M1d-2, M1d-3, M2, router step 1, computer control), `orbit-computer` (computer control stage 1, ADR-036) and `orbit-desktop` (the Tauri app in `desktop/src-tauri`, a member of this workspace; it embeds `orbit-proxy`).

- `orbit-store`: the SQLite data file (`orbit.sqlite`). It holds agents, soul versions, tasks, task logs, memory (items and suggestions) and brain (notes with a full-text index, source folders, and the documents that a read-only reader keeps from source folders that are on), workflows (steps, canvas positions), routines and run records. No ORM.
- `orbit-store` also keeps Orbit's notes about projects and the MCP server definitions (schema 5), and has read-only readers of known local places (skill folders, `.git/HEAD`).
- `orbit-store` keeps reply drafts and the keys of dismissed Home notices (schema 6). The Home counts, the needs-you list, the brief and the notices are derived from the other tables on every read. The store keeps no copy of them.
- `orbit-store` keeps usage events (schema 7): one row for each finished provider turn, with counts only (ADR-030). Rows older than 400 days go when the store opens and once a day.
- `orbit-store` no longer has a router (ADR-043). The owner picks each model by hand. Schemas 8 and 9 stay as they are, so older database files still open. Their router tables are inert and keep any rows that exist. Nothing reads or writes them.
- `orbit-store` keeps the computer control settings and a content-free audit (schema 10, ADR-037). Control is off by default. Audit rows older than 90 days go when the store opens.
- `orbit-computer` is a pure library: the policy, the session and a fake driver (ADR-036). It has no async runtime and cannot post input.
- `orbit-proxy` has a `computer` module (ADR-037, stage 2a): a hub that owns one session over a **dry-run backend**, a Unix socket for the sidecar (protocol in `orbit-computer/PROTOCOL.md`), the web channel `/__orbit/computer` for approval cards, and `/orbit/api/computer/*`. No real driver exists and no input reaches the Mac.
- `orbit-proxy` also serves `/orbit/api` from that store, and for projects it calls the sidecar's own HTTP API. The contract is in `API.md`. The design is in ADR-023 to ADR-028 and ADR-030. Areas with no real source yet (git, message channels, model drafting, local backup, workspace) answer a status route, and the pages say "not connected yet".

## What orbit-proxy does

It sits in front of the Node sidecar (`sidecar/`). The web app talks to the proxy only.
- Every HTTP route goes to the sidecar unchanged. Bodies and streams (SSE) are not buffered.
- Every `/ws` frame goes both ways unchanged. Text, binary, close codes and reasons pass.
- A `LocalHandler` can claim an Effect RPC request and answer from Rust. M0 has no handler. Unclaimed frames keep their original bytes.
- The usage observer (`src/usage/`, ADR-030) looks at the text frames that come from the sidecar. It keeps token counts only and writes them to the store. It never alters, delays, drops or reorders a frame: the relay gives it a reference with a non-blocking `try_send`, and a full queue is counted (`droppedFrames`), not waited for. It starts with `ProxyState::with_usage()` when a store is open. `GET /orbit/api/usage/status` shows its counters.

## Run

Use Rust 1.99.1 (`rust-toolchain.toml`). Debug builds only for now.

    cd core
    cargo build --locked
    # the proxy starts and stops the sidecar:
    target/debug/orbit-proxy --spawn-sidecar --data-dir /private/tmp/orbit-data
    # or use a sidecar that already runs:
    target/debug/orbit-proxy --sidecar-url http://127.0.0.1:3791

Flags: `--listen ADDR`, `--sidecar-dir DIR` (default `sidecar`, run from the repo root), `--node PATH`, `--sidecar-log FILE`.

## Ports and environment

| Item | Value |
| --- | --- |
| Proxy listen | `127.0.0.1:3790`, or `ORBIT_PROXY_PORT` |
| Sidecar (spawn mode) | a free loopback port |
| Log filter | `ORBIT_LOG` (default `info`) |
| Data folder of the store | `ORBIT_DATA_DIR`, else the sidecar data folder (`--data-dir`, or the app data folder `~/.orbit`). With neither, `/orbit/api` answers 503 |

The proxy listens on loopback only. It refuses a non-loopback `--listen` or sidecar URL.
In spawn mode it sets `ORBIT_HOME`, `ORBIT_PORT`, `ORBIT_HOST=127.0.0.1`, `ORBIT_NO_BROWSER=1`, `ORBIT_MODE=web` for the sidecar. The computer socket (a private Unix socket, folder mode 0700) and its token (new and random at each start) do not go in env or argv (ADR-040). They go to the sidecar on the stdin bootstrap line, as `computerSocketPath` and `computerToken`. This needs a bootstrap token (desktop mode). In plain web mode the sidecar has no bootstrap line, so it gets no computer access.
The data folder of Orbit.app is `~/.orbit`. Orbit.app reads `ORBIT_HOME` to use another absolute path. The proxy alone needs `--data-dir`.
The sidecar log is `<data-dir>/sidecar.log`. It holds no credential: the sign-in credential and the computer token go over stdin. The log can hold other user data, so keep it private.
On SIGTERM or SIGINT the proxy stops the sidecar and its process group. If the sidecar dies, the proxy exits with an error. A SIGKILL of the proxy can leave the sidecar running.

## Cookies and the port

The sidecar builds the cookie name (`orbit_session_<sidecar port>_<hash>`) and sends it in `/api/auth/session`. The web app reads the name from there. It does not compute it. Cookies belong to the host, not the port. So the proxy needs no cookie change: `Set-Cookie` and `Cookie` pass through.

The sidecar checks that the `Origin` of a browser request equals its `Host` header. So the proxy does not rewrite `Host`. The sidecar sees the proxy address (`127.0.0.1:3790`) and the browser origin is the same. The WebSocket upgrade to the sidecar copies Host, Origin, Cookie, Authorization and the query too.

Logs show method, path and status. They never show the query, cookies or tokens.

## Embedded use (the desktop app)

`orbit_proxy::run_embedded(config)` starts the proxy on a free loopback port (give port 0) and returns a `Handle`.
It installs no signal handlers. The host program owns the signals.

- `handle.port()` and `handle.url()` give the address.
- `handle.shutdown().await` stops the proxy, then the sidecar and its process group.
- `handle.sidecar_exit()` resolves when the sidecar dies by itself.
- `handle.enter_url()` gives a one-time URL for automatic sign-in. It works only when `SpawnConfig.bootstrap_token` is set.

With a bootstrap token the sidecar starts in desktop mode. It reads one JSON line (port, data dir, sign-in token, and the computer socket path and token) on stdin. No token is in argv, env or logs.
The route `/__orbit/enter?n=NONCE` checks the nonce (random, 60 s, one use). It exchanges the token with the sidecar and answers `303 /` with the session cookie.

## Tests

    cd core
    cargo clippy --locked --all-targets --no-deps -- -D warnings
    cargo test --locked                                    # no Node needed; the store tests use temp folders
    cargo test --locked --test e2e -- --ignored --nocapture # real sidecar, needs `pnpm install`
    node scripts/contract-test.mjs http://127.0.0.1:3790 PAIRING_TOKEN   # client checks through a running proxy

## Known limits (M0)

- WebSocket-level Ping/Pong are answered by each hop. The Effect RPC `Ping` text frame passes through.
- A JSON array frame (batch) is never claimed by a handler. It passes through.
- No sidecar restart on crash.
