# Outbound hosts of the imported code

Rule: with default settings, no call goes to a host that the upstream project owns.
Evidence: the sidecar ran 25 s with default environment (no telemetry flag). `lsof` showed no socket except 127.0.0.1:3791.
The headless UI check saw one network origin only: the local web server.

## A. Upstream-owned hosts (call-home)

| Host (after rename) | Original role | File | Action |
| --- | --- | --- | --- |
| `ingest.orbit.invalid` + a hard-coded PostHog project key | Telemetry events | `sidecar/src/telemetry/AnalyticsService.ts` | Patch 0003: key and host default to empty, `ORBIT_TELEMETRY_ENABLED` defaults to `false`. |
| `raw.githubusercontent.com` (upstream `main`, model manifest) | Remote model manifest, hourly | `sidecar/src/provider/ModelManifest.ts` | Patch 0004: no fetch unless `ORBIT_MODEL_MANIFEST_URL` is set. |
| `registry.npmjs.org/orbit/...` (package of the same name as the renamed server) | Update-track lookup, user action in the UI | `sidecar/src/cloud/npmRelease.ts` | Patch 0004: no lookup unless `ORBIT_NPM_REGISTRY_URL` is set. The package name `orbit` on npm is not ours. |
| Provider update checks | Periodic checks for provider CLIs | `packages/contracts/src/settings.ts` | Patch 0004: `enableProviderUpdateChecks` defaults to `false`. |
| `relay.*` / relay URL, Clerk (`clerk.*`), OTLP relay tracing | Cloud link ("Connect"), sign-in, tracing | `sidecar/src/cloud/*`, `web/src/cloud/*`, `web/vite.config.ts` | Off by config default: they need `ORBIT_RELAY_URL`, `ORBIT_CLERK_PUBLISHABLE_KEY` and related keys. The upstream `.env.example` with the live Clerk key was not imported. No patch. |
| `app.orbit.invalid`, `nightly.app.orbit.invalid`, `latest.app.orbit.invalid` | Hosted web app, OAuth return, pairing links | `packages/shared/src/connectAuth.ts`, `sidecar/src/cloud/publicConfig.ts` | Inert: the host ends in `.invalid` and never resolves. Used only in Connect flows. |
| `orbit.invalid/install.sh`, `/install.ps1`, `/schema/...` | Install hints, schema id | `sidecar/src/cli/install.ts`, `packages/contracts/src/orbitProjectFile.ts`, `packages/ssh/src/tunnel.ts` | Inert text (`.invalid`). Not fetched by the server. |
| `github.com/Keshab-Shrestha/orbit-app` | Release page, triage prompt, issue links | `packages/shared/src/cliRelease.ts`, `sidecar/src/triage/*` | Rewritten to the Orbit repo by the rename rule. The release check only runs in the update flow (`orbit update`, user action). |
| `chat.orbit.invalid` | "Chat" product link | `web/src/components/clerk/*` | Inert (`.invalid`). |
| Hosting files (`vercel.ts`, `.well-known/assetlinks`, `apple-app-site-association`) | Hosted web deployment, mobile deep links | `apps/web` | Not imported. |
| Brand images, icons, manifest | Upstream brand | `apps/web/public`, `assets/` | Not imported. Placeholder `orbit-mark.svg` (overlay + patches 0002, 0008). |

## B. Third-party hosts (not upstream-owned), kept

All of these start from a user action or from a provider the user turns on. None runs by default at boot.

| Host | Purpose | File |
| --- | --- | --- |
| `api.openai.com`, `auth.openai.com`, `chatgpt.com`, `releases.openai.com` | Codex provider login, models, speech | `sidecar/src/provider/Codex*`, `sidecar/src/speech/CloudSpeech.ts` |
| `api.anthropic.com`, `claude.ai`, `downloads.claude.ai`, `platform.claude.com` | Claude provider, usage, maintenance | `sidecar/src/provider/*`, `sidecar/src/usage/cliproxyApi.ts` |
| `api.cursor.com`, `api2.cursor.sh`, `downloads.cursor.com`, `origin.cursor.com` | Cursor provider | `packages/provider-cursor`, `packages/source-control-cursor-origin` |
| `accounts.x.ai`, `auth.x.ai`, `api.x.ai`, `cli-chat-proxy.grok.com` | Grok provider | `packages/provider-grok` |
| `*.googleapis.com`, `accounts.google.com`, antigravity release host | Antigravity provider | `sidecar/src/provider/antigravity*` |
| `openrouter.ai`, `opencode.ai`, `api.meta.ai`, `cdn.agentclientprotocol.com`, `huggingface.co` | Other providers, ACP registry, speech models | `packages/*`, `sidecar/src/speech/SpeechModelStore.ts` |
| `api.github.com`, `github.com` | Pull requests, source control | `packages/source-control-github` |
| `raw.githubusercontent.com` / `api.github.com` (BerriAI price list) | Token price table for the usage page | `sidecar/src/usage/UsageService.ts` |
| `registry.npmjs.org` | Provider CLI install and version checks | `sidecar/src/provider/CodexInstallation.ts`, `packages/provider-core/src/server/maintenanceResolver.ts` |
| `api.expo.dev` | Mobile device tooling | `sidecar/src/device/*` |
| `open-vsx.org` | Editor theme import | `web/src/openVsxThemes.ts` |
| `www.google.com/s2/favicons`, `github.githubassets.com` | Favicon lookup for links | `packages/shared/src/favicon.ts` |
| `googlechromelabs.github.io`, `storage.googleapis.com` | Browser download for the preview feature | `sidecar/src/preview/PreviewBrowser.ts` |
| `1.1.1.1` (DNS over HTTPS) | Reachability probe, only in the Connect flow | `sidecar/src/cloud/ConnectReachability.ts` |
| `127.0.0.1:20128` (local only) | OmniRoute gateway, ADR-091: Orbit spawns the server only on a click of the owner and checks its health. OmniRoute itself makes the provider calls. Orbit makes none. | `sidecar/src/gateway/*` |
| The host the owner chooses for an API key provider (a typed host) | API key providers, ADR-092 and ADR-093: Orbit adds no default host. The owner sees the host before saving a key. The host is contacted when the owner sends a chat with that provider (the Claude process makes the call), and when the owner clicks "Test" on a saved entry: that sends one request, `POST <baseUrl>/v1/messages`, with the saved key, only on that click. | `sidecar/src/apiKeyProviders/*` |
| `api.telegram.org` | Telegram bot inbox and chat, ADR-103 and ADR-104: only after the owner clicks Start in Settings > Connections > Channels, or at launch when the owner turned on "Start automatically" (ADR-105, off by default), and only the methods `getMe`, `deleteWebhook`, `getUpdates`, `sendMessage`, `setMyCommands`, `sendChatAction` and `answerCallbackQuery`. The bot token is in the URL path, so no code logs the URL. Pause, Clear token and the close of the sidecar end the poll. | `sidecar/src/telegram/*` |

The owner may decide to cut part of group B later. Group A is closed.

## Background probe gates (2026-11-15)

- LiteLLM: both raw.githubusercontent.com and the api.github.com fallback require `ORBIT_USAGE_PRICING_FETCH=1`. Reads and explicit refresh use saved rates without network by default. Without saved rates, prices are unknown; token counts still work.
- Claude: SDK machine/workspace health probes require `ORBIT_CLAUDE_NETWORK_PROBES=1`. Off by default: no SDK initialization, no account/usage probe, and no workspace rescan retry. The local CLI version check and local skill discovery remain. Account status is shown as unknown, with bundled/custom models still available. Starting a chat or signing in is a separate user action and is not gated by this flag.
- Set flags in the environment that launches Orbit and restart. No automatic probe enables either flag.
- The two other probes in the backlog are deferred by the owner until a later discussion; this change makes no decision about them.

The earlier group-B assertion that none of these calls ran at boot was too broad: pricing and enabled-provider health checks could initiate outbound requests. These gates correct those paths; this is not a complete audit of every provider.
