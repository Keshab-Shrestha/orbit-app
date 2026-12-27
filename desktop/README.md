# Orbit.app (desktop)

The Tauri v2 desktop project builds Orbit for macOS, Windows x64 and Debian-based Linux x64. See the repository build guide for prerequisites. From the repository root, `pnpm build:desktop` creates an NSIS installer on Windows or a Debian package on Linux. Both start a local engine and use the Orbit desktop appearance. Their entry point is `src-tauri/src/portable.rs`.

The rest of this guide describes the macOS app and its native helpers.

## What Orbit.app does

1. It makes the data folder `~/.orbit/` (mode 0700). The `ORBIT_HOME` variable sets another absolute path.
2. It starts the bundled Node with the sidecar (the Node server). The sidecar listens on a free loopback port.
3. It starts the proxy inside the app process, on a loopback port.
4. It signs in by itself. The user sees no pairing screen.
5. It opens one window on `http://127.0.0.1:<proxy port>/`.

On quit, Orbit.app stops the proxy and then the sidecar with its process group. No Node process stays.

## How the sign-in works

- Orbit.app makes a random launch credential. It lives in memory only.
- Orbit.app writes the credential to the sidecar on stdin, as one JSON line. It is not in argv, env, a URL or a log.
- The window opens a one-time URL (`/__orbit/enter?n=...`). The nonce is random, lives 60 s and works once.
- The proxy exchanges the credential with the sidecar and answers with a redirect to `/` and the session cookie.
- A request without the cookie stays signed out. Other programs on this Mac cannot use the proxy port.
- The sidecar stops itself when the app process dies (even after SIGKILL).

## Ports

| Item | Port |
| --- | --- |
| Proxy | The port of the last run, if it is free. Else a free port. The file `launcher/proxy-port` keeps it. A stable port keeps the window storage (it belongs to the origin). |
| Sidecar | A free loopback port, new on each run. |

Both listen on `127.0.0.1` only. The window can load only the proxy origin. Other links open in the default browser.

## Files

| Path | Content |
| --- | --- |
| `~/.orbit/` | Data folder of Orbit and of the sidecar (`ORBIT_HOME`). Override with `ORBIT_HOME`. It must be an absolute path. The old folder `~/Library/Application Support/dev.orbit.app/` is unused. Orbit does not copy it. |
| `<data>/launcher/app.log` | Log of the app. |
| `<data>/launcher/sidecar.log` | Log of the sidecar. Mode 0600. |
| `desktop/src-tauri/resources/` | Build input: `node` and `sidecar/`. Git ignores it. |
| `core/target/debug/bundle/macos/Orbit.app` | Build output. |

The menu Help > Show Logs in Finder opens `<data>/launcher/`.

## Build

You need Rust 1.99.1, Node 22 and pnpm.

    sh scripts/build-app.sh

The script builds the web app and the sidecar bundle. It copies Node and stages the sidecar with the runtime packages it loads from disk. It runs `tauri build --debug --bundles app`. It signs the bundle ad hoc and checks the signature.

Node: the script copies the `node` on PATH, or `ORBIT_NODE_BIN`. The binary must link system libraries only (`otool -L`). A Homebrew Node does not. If the check fails, the script stops and says so.

Debug builds only. Notarization is out of scope.

## Check without a window

    sh scripts/app-smoke.sh

The script runs the app binary with `ORBIT_HEADLESS_SMOKE=1` in a clean environment. No window opens. The binary starts everything, checks it over HTTP and the WebSocket, prints `SMOKE OK <url>`, stops everything and exits 0. The script then looks for leftover processes.

The checks: `GET /` is the web app, the environment descriptor, the entry URL (cookie, one use), the session is signed in (and signed out without the cookie), and `server.getConfig` over `/ws`.

## Key helper (push-to-talk and typing)

Orbit.app can run `orbit-keys`, a small Swift helper (`mac-helpers/orbit-keys`, see its README). It listens for global push-to-talk chords and types text into the app in front. See ADR-009.

- `scripts/build-app.sh` builds it (`swift build -c release`, arm64) and copies it to `Orbit.app/Contents/MacOS/orbit-keys`. The build runs `orbit-keys --selftest`.
- At launch the app starts the helper, if the file exists. `ORBIT_KEYS_BIN` overrides the path (dev builds). A missing helper is not an error: the page gets `native:false`.
- The app restarts the helper after a crash (1 s, then 2 s, 4 s ... up to 30 s). It sends the last `configure` again. On quit it sends `quit`, then SIGTERM, then SIGKILL to the process group.
- The page reaches the helper on the same origin: `GET /__orbit/native` (WebSocket). It uses the session cookie of the UI. No session: 401. The Tauri IPC stays closed to the page. With no helper the route stays open and sends `{"type":"status","native":false}`. One client is active; a new connection replaces the old one (close code 4000).
- Frames: at most 64 KB. A text is at most 20000 characters. At most 10 inserts and 40 commands in 10 s. Message types: `status`, `hold`, `inserted`, `error` (to the page) and `configure`, `insert`, `requestPermissions`, `permissions` (from the page). `status` carries `permissions` once the helper has reported them. An `insert` with no helper answers an `error` frame and a failed `inserted` frame (`reason:"no_native"`, `method:null`).
- If the helper stops, the page gets `status native:false`. The page must treat that as a cancel of any hold.
- The helper log is `<data>/launcher/orbit-keys.log` (stderr, codes only).
- In headless smoke mode the app starts a helper only when `ORBIT_KEYS_BIN` is set. The smoke test uses a fake helper. The real helper never runs in the smoke test.

### Permissions and the signature

macOS ties Input Monitoring and Accessibility grants to the code identity of the program. An ad-hoc signature (`codesign -s -`) is a hash of the code, so a grant can reset after each build. The build script signs the app with the designated requirement `identifier "dev.orbit.app"` and the helper with `identifier "dev.orbit.app.keys"`. This keeps the requirement the same between builds. It is a best effort: the build script cannot test it, and it does not touch the privacy database (TCC).

If a permission is gone after a rebuild:

1. Open System Settings > Privacy & Security > Input Monitoring (and Accessibility).
2. Remove Orbit (and `orbit-keys`, if listed) with the minus button.
3. Open Orbit, and press the permission button in the voice settings. Allow the prompts again.

A Developer ID signature (a later release task) fixes this for good.

## Real-window check (the owner does this)

An agent cannot do this check safely. Do it by hand:

1. Run `open core/target/debug/bundle/macos/Orbit.app`. The window must open and show the Orbit UI with no pairing screen. This can take a few seconds.
2. Resize the window. It must not go below 960 x 640.
3. Click a link to a web site. It must open in the default browser, not in the window.
4. Press Cmd+, (Settings). The window must show the settings page.
5. Close the window with the red button. The Dock icon stays. Click the Dock icon. The window comes back.
6. Open Orbit a second time. No second window appears. The first window comes to the front.
7. Press Cmd+Q. Run `pgrep -fl "Resources/node"`. It must print nothing.
8. Open Orbit again. The size and position of the window return. Your data is still there.
9. Look at the top of the window. The picture of the page continues behind the title strip. The red, yellow and green buttons float over the strip. The strip shows the page title. Drag the strip to move the window. Double click the strip to zoom the window.

## Known limits

- Title bar: the window has a transparent title bar. The web app draws a 32 px title strip under the red, yellow and green buttons. The strip shows the page and how many items need you. Only the strip has `data-tauri-drag-region`. Create the file ~/.orbit/native-titlebar to get the standard title bar back. Delete it for the transparent title bar. `capabilities/main-window.json` allows only `core:window:allow-start-dragging`, `core:window:allow-internal-toggle-maximize` and `core:window:allow-set-title` for the loopback page.
- The web app looks for `window.desktopBridge` (Electron). Orbit.app does not provide it. The web app falls back to its browser behavior (no native folder picker, no native context menu).
- CSP: `tauri.conf.json` sets a strict policy for Tauri-served pages. The page that the sidecar serves keeps the CSP headers of the sidecar. The proxy does not add one.
- While the sidecar starts (about 2 s), no window is visible.
- The window path (cookie, window-state, menus, Dock reopen) is untested until the owner runs the check above.

## Read-only computer helper (stage 3)

`orbit-screen` is built, self-tested, copied to `Contents/MacOS` and signed with the stable identifier `dev.orbit.app.screen` by `scripts/build-app.sh`. `ORBIT_SCREEN_BIN` overrides its path for development. Headless smoke only uses an explicitly configured fixture helper. On quit the host disarms/stops the screen helper before stopping the proxy. It does not restart after failure; restart Orbit to reconnect it.

Startup checks permissions without requesting them. Use Settings → Computer → Request Mac permissions and grant Accessibility and Screen Recording to the helper/Orbit as macOS identifies them. A new native session needs both permissions, a visible HUD, a registered halt key and owner approval through the host dialog. The native menu Orbit → Halt Computer Session works independently of the page. No native clicking, typing or driver download is implemented. Details and the pending disposable-profile acceptance check: [orbit-screen README](../mac-helpers/orbit-screen/README.md).
