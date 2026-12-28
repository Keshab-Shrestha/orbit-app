# Orbit

Orbit runs local AI agents for chat, coding, project work and automation. Use your own providers and accounts. [Download a published Mac release](https://github.com/Keshab-Shrestha/orbit-app/releases/latest) or build from this source. Windows and Linux packaging is available for local builds. Native installer testing is still pending.

## Build from source

Orbit runs a local Rust service, a Node service and a web interface on the same computer. Windows, Linux and macOS each have a native Tauri desktop shell. The Mac app includes additional native helpers. Orbit Companion for iPhone connects to a paired Mac.

| Platform | Build from this source | Requirements |
| --- | --- | --- |
| Windows x64 | NSIS desktop installer and local web app | Git, Node 22.23, pnpm 12.14, Rust 1.99.1 MSVC, Visual Studio C++ build tools, Windows SDK, WebView2 Evergreen runtime, Python 3 |
| Linux x64 | Debian desktop package and local web app | Git, Node 22.23, pnpm 12.14, Rust 1.99.1, C/C++ compiler, make, Python 3, WebKitGTK 4.1 |
| macOS | Local web app, plus Orbit.app on Apple silicon | Same tools, Xcode with command line tools |
| iOS 17+ | SwiftUI companion using the private Orbit gateway | A Mac with Xcode and the iPhone SDK, signing for device installation |

## Windows, Linux and macOS

Clone the repository into a short local path and open a terminal in its root. On Windows use a native PowerShell terminal. Install the tools above and use the Node installer from nodejs.org. The first build needs internet access for dependencies. Run the following commands in order.

```sh
rustup toolchain install 1.99.1 --profile minimal
rustup override set 1.99.1
npm install --global pnpm@12.14.0
pnpm install --frozen-lockfile --ignore-scripts
pnpm --dir web install --frozen-lockfile --ignore-scripts
pnpm rebuild node-pty
```

## Desktop on Windows and Linux

Build on the target x64 operating system. The package includes the local Rust host, Node runtime, web interface, native modules, notices and verified offline speech assets. Each machine runs its own providers. No Mac or separate server is required. The installers are unsigned.

On Windows use the official Node distribution with its license file, the MSVC Rust toolchain and the Desktop development with C++ workload. On Debian 12 or Ubuntu 24.04 install these additional build dependencies first.

```sh
sudo apt-get update
sudo apt-get install -y build-essential pkg-config libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libdbus-1-dev libsecret-1-dev xdg-utils
```

After the shared setup above, run this in the repository root on Windows or Linux.

```sh
pnpm build:desktop
```

- **Windows** — Run the installer under `core/target/release/bundle/nsis/` and open Orbit from Start. The installer runs for the current Windows account.
- **Linux** — Run `sudo apt install ./core/target/release/bundle/deb/*.deb` and launch Orbit from the desktop menu or run `orbit`. This package targets Debian-based desktops with WebKitGTK 4.1.

To check the installation, run the installed executable with `--smoke-test` in a graphical session. The test opens a temporary window and profile, checks sign-in, replay rejection, the WebSocket and agent store, then verifies the planet canvas, gold theme variable and authenticated request in the webview. It closes automatically. Exit code zero indicates success.

Desktop and browser builds on Windows and Linux use the same local profile by default. Quit one before starting the other. Set `ORBIT_WEB_HOME` to a private absolute directory to use a separate profile. The app bundles Node for its own service. Install any external provider CLIs you need and sign in on that machine.

## Local browser on Windows, Linux and macOS

Run these after the shared setup if you want to use Orbit in a browser.

```sh
pnpm build:local
pnpm smoke:local
pnpm start:local
```

Open the private one-use link printed by the last command in a browser on this computer within 60 seconds. Keep the terminal open and press Ctrl+C to stop. Restart for a fresh link. Keep the link out of logs, screenshots and messages.

The server binds to 127.0.0.1 on a dynamically assigned port. The web interface needs the local services. Serving web/dist as a static site alone will not run Orbit. The smoke check uses a temporary profile, verifies sign-in, checks that a used link is refused and creates and reads back a temporary agent in a real store.

Each computer starts with its own profile in `~/.orbit-web`. Use a private local folder owned by your account if changing `ORBIT_WEB_HOME`. Windows files inherit the parent folder's permissions. Do not share a profile between running instances or place it in a checkout. Configure your own provider CLIs and accounts. Computer control, global hotkeys, the menu bar and iPhone pairing require the native Mac build.

## Native Mac app

Use Apple silicon, an official Node 22.23 binary, Xcode and the tools above. Build from a Git checkout. The build downloads and verifies offline speech models.

```sh
sh scripts/build-app.sh
sh scripts/app-smoke.sh
open core/target/debug/bundle/macos/Orbit.app
```

The native app uses `~/.orbit`. The smoke check uses a disposable profile.

## iPhone

Open `native/OrbitCompanion/OrbitCompanion.xcodeproj`, select the OrbitCompanion scheme and choose your development team and unique bundle identifier for a physical device. To check compilation without signing, run this from the repository root on macOS.

```sh
xcodebuild -project native/OrbitCompanion/OrbitCompanion.xcodeproj -scheme OrbitCompanion -configuration Release -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build
```

With Tailscale on both devices, open Connections → Connect iPhone → Companion on the native Mac app, select access and scan the single-use code in Orbit Companion. The Mac runs the providers and must remain available.

## Source distribution

The portable workflow in `.github/workflows/portable.yml` builds and checks each target on its own operating system. The build-only snapshot excludes the original Git history, owner planning notes, recorded provider sessions, test credentials and JavaScript test suites. Use the smoke checks above for the snapshot. Check [Orbit releases](https://github.com/Keshab-Shrestha/orbit-app/releases) for available downloads and [report issues here](https://github.com/Keshab-Shrestha/orbit-app/issues). Retain LICENSE, NOTICE and third-party notices.
