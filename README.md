# Orbit

Orbit is a Mac app that runs a team of AI agents for chat, coding, project work and automation. It runs on your Mac and uses your own AI accounts.

[Download Orbit](https://github.com/Keshab-Shrestha/orbit-app/releases) · [Report a problem](https://github.com/Keshab-Shrestha/orbit-app/issues)

## What you need

| | Needed |
| --- | --- |
| Mac | Apple silicon (M1 or newer) with macOS 13 or newer. Orbit is tested on macOS 27 only. |
| AI account | At least one that you sign in to yourself, for example Claude or Codex. Orbit includes no model. |
| AI program | The program of the provider that you use, for example Claude Code or Codex. |
| Ollama | Optional. Orbit uses it with `nomic-embed-text` to find notes by meaning. |

You do not need Node, Rust, Python or Xcode to use the downloaded app.

## Install

1. Download the `.zip` file from the [newest release](https://github.com/Keshab-Shrestha/orbit-app/releases) and open it.
2. Move `Orbit.app` to the Applications folder.
3. Open Orbit. If the release is not notarized by Apple, macOS blocks it the first time.
4. In that case, open **System Settings → Privacy & Security** and click **Open Anyway** next to Orbit. Do this only for a file from the release page above.
5. In Orbit, open **Settings** and connect your AI provider.

To update, download the new version and replace `Orbit.app`. Your data stays in place.

## Your data

Orbit keeps its data in `~/.orbit` in your own home folder. Your chats go to the AI provider that you choose. To remove Orbit, quit it, delete `Orbit.app` and delete `~/.orbit`. You cannot undo the deletion of this folder.

## Build from source

Use an Apple silicon Mac with these tools.

- Git and Xcode with its command line tools
- Node 22.23 from [nodejs.org](https://nodejs.org). A Homebrew Node does not work, because the app includes a copy of Node.
- pnpm 12.14, Rust 1.99.1 and Python 3

Clone the repository and open a terminal in its folder. The first build downloads dependencies and speech models.

```sh
rustup toolchain install 1.99.1 --profile minimal
rustup override set 1.99.1
npm install --global pnpm@12.14.0
pnpm install --frozen-lockfile --ignore-scripts
pnpm --dir web install --frozen-lockfile --ignore-scripts
pnpm rebuild node-pty
sh scripts/build-app.sh
sh scripts/app-smoke.sh
open core/target/debug/bundle/macos/Orbit.app
```

The smoke check uses a temporary profile. The app itself uses `~/.orbit`.

## iPhone companion (optional)

Open `native/OrbitCompanion/OrbitCompanion.xcodeproj`, select the OrbitCompanion scheme and choose your development team and unique bundle identifier for a physical device. To check compilation without signing, run this from the repository root on macOS.

```sh
xcodebuild -project native/OrbitCompanion/OrbitCompanion.xcodeproj -scheme OrbitCompanion -configuration Release -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build
```

With Tailscale on both devices, open Connections → Connect iPhone → Companion on the native Mac app, select access and scan the single-use code in Orbit Companion. The Mac runs the providers and must remain available.

## About this source

This repository holds the files that build the Mac app. It does not include the development history, planning notes or JavaScript tests. Keep LICENSE, NOTICE and the third-party notices when you share Orbit.
