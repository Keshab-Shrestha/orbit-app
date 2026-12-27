# orbit-screen — stage 3

macOS helper for Orbit that reads windows. It never carries an input of the agent. Since ADR-061 it has one more job: while a live session runs, it watches physical keyboard and mouse input of the owner and it can release keys and mouse buttons that the agent left down. It does nothing else with input. It has no third-party dependencies, clipboard access, app launching, AppleScript or network client. macOS 13+; the explicit screenshot command needs macOS 14+.

The desktop host starts the bundled `Contents/MacOS/orbit-screen`. `ORBIT_SCREEN_BIN` selects a development or fixture binary. Headless smoke does not discover the real helper. Startup checks permissions without prompting. Settings → Computer → Request Mac permissions is the explicit opt-in for Accessibility and Screen Recording. Click Check again after granting permissions; macOS may require a restart. Both grants are required before arming a session.

A session first registers its halt chord (ADR-068: the helper shows no window), then asks through the **existing native host approval dialog**. No window content is read before policy and owner scope approval. The page cannot answer approvals. `look` returns accessible labels and static text from the app's focused window. Browser, terminal, password-manager, System Settings and Orbit restrictions remain in Rust. App resolution is exact name/bundle matching; ambiguous names, unknown owners and ambiguous window bounds fail closed.

The helper reads static text and multiline document bodies, but does not request single-line input values. Secure roles/subroles and known secret-labelled subtrees are filtered before any value read or child traversal. Text filtering does not alter the internal screenshot primitive. This is conservative filtering, not a guarantee that arbitrary app text contains no secrets. Window text is untrusted data and, after approval, can reach the agent/provider. No labels, titles, screenshots or text are written to logs or the audit.

## Safety and bounds

- One read at a time on a serial queue; the main run loop remains available for Stop and the global halt key. Late results after halt, lease expiry or another session are discarded.
- The registered global chord and the native menu item end the Rust session. So do permission loss, helper exit, the session time cap and a three-second heartbeat gap. The helper shows no window and no Stop button. Host writes are bounded to 250 ms, requests to five seconds; no read is retried automatically.
- Chords support generic `ctrl`, `opt`, `cmd`, `shift` plus letters/digits, escape, return, tab, space or F1–F20. The default is `ctrl+opt+esc`. Fn, side-specific modifiers and registration conflicts are refused; no fallback chord is substituted. Letter keys use physical US key positions.
- Accessibility traversal: 250 nodes, eight child levels, 64 children per node, two-second traversal deadline, 150 ms per-message AX timeout, 200 Unicode scalars per label. A slow final AX call may finish after the traversal deadline. Rust bounds serialized element output to 20 KB to stay inside the sidecar socket limit and reports partial reads.
- Helper stdio commands: 8 KB; replies: 2 MB. Per-request IDs, bounded queues, no unsolicited reads. stdin EOF terminates the helper. Shutdown asks it to quit, then kills and reaps it after two seconds. A failed helper remains offline until Orbit restarts; it never falls back to a different native backend.
- No command carries an agent input. With the helper attached and no live driver, all non-`look` actions get `READ_ONLY`. With no helper installed, the existing fake-window dry run remains available.
- **Physical takeover watch (ADR-061).** After the host turns it on (`takeover_watch`), one listen-only event tap runs until disarm. It never changes or drops an event. An event is the owner's only when its source pid is 0, its source state is the HID system state and its user data is 0. The events of the driver, of this helper and of other apps never pass. A key down, a modifier going down, a mouse button down and a scroll count. Pointer motion never counts, and nothing counts while Orbit is the front app, because the owner types and scrolls there (ADR-064). Nothing counts in the first 300 ms after the watch starts, nor in the 150 ms after each `agent_input` note. The helper sends `takeover` with the session ID and a category (`key`, `mouse` or `scroll`) once. It never reads, stores or sends a key code, a character or a position. It needs Input Monitoring. With no access the watch refuses with `input_monitoring_missing`. Nothing prompts: only `requestPermissions` asks.
- **Release of held input.** The helper tracks, from the same tap, the mouse buttons and modifier bits that a non-physical event left down. `release_held_input` posts a mouse-up for each held button and clears the held modifiers (`tracked`), or does so for every button and all modifiers (`all`). A release with nothing held is a no-op. It posts no key and no click.

## Host-only protocol (version 1)

Line JSON over inherited stdin/stdout; no listening port. Every command has an ASCII `id` (1–64 letters, digits, `_`, `-`) and `cmd`. Unknown fields/commands are refused. Replies carry `id`, `ok` and either `code` or result fields. Events: `ready` (version 1, read_only, takeover), `state` (permissions including `inputMonitoring`, HUD/hotkey readiness, `takeoverWatching`, session ID), `halt` (session ID, reason) and `takeover` (session ID, `kind`).

| Command | Additional fields | Result |
| --- | --- | --- |
| `status` | — | Permission booleans, hotkey readiness |
| `requestPermissions` | — | Explicit macOS permission requests (Accessibility, Screen Recording and Input Monitoring); refused during a session |
| `arm` | `session_id`, `halt_chord` | Registered halt key; requires both permissions |
| `heartbeat` | — | Renews three-second host lease |
| `disarm` | — | Unregisters key, invalidates in-flight results |
| `resolve` | `app` | Exact running app metadata only, no window content |
| `look` | `pid`, `bundle_id` | Owner-bound window ID and numbered AX elements; requires an armed session |
| `capture` | `pid`, `bundle_id`, `window_id` | PNG, longest side ≤1280 px, ≤1 MB; requires a preceding successful look of the same target |
| `takeover_watch` | `on` (boolean) | Starts or stops the physical-input watch. Needs an armed session and Input Monitoring. Errors: `not_armed`, `input_monitoring_missing`, `takeover_tap_failed` |
| `agent_input` | — | The host sends it before and after each live input. It opens a 150 ms grace window |
| `release_held_input` | `scope` (`tracked` or `all`) | Posts mouse-up and clears modifiers as the scope says. The reply lists words only (`left_mouse_up`, `modifier_flags` and so on) |
| `pointer` | `x`, `y`, `kind` (`move`, `click`, `type` or `point`); optional `w`, `h` (0 to 4000), `label` (1 to 60 characters, `point` only), `shape` (`ring`, `box`, `underline` or `arrow`, `point` only) | Shows the pointer overlay. `x` and `y` are screen points with the origin at the top-left of the primary screen. They mark the center of the target. The reply comes when the overlay accepts the target, not after the flight. Needs an armed session. Errors: `not_armed`, `off_screen` |
| `pointer_hide` | — | Hides the overlay at once |
| `quit` | — | Removes the key and exits |

`capture` is an internal helper primitive. It is **not exposed through the sidecar, REST API or agent tools**, and this stage does not upload images to a provider. The Rust host exposes only policy-approved text looks. The screenshot/provider decision remains open.

## Pointer overlay

The overlay is a visual cue. It sends no input. It never moves the system mouse. It never takes focus and never blocks a click. The helper still reads windows only.

The overlay is one borderless, click-through panel for each screen. The helper creates the panels at the first `pointer` command of a session. It removes them on disarm, halt, lease expiry and quit. It rebuilds them when the screen layout changes. A layout change also hides the pointer.

The pointer flies to the target on a short curve. With `click` it shows a ring pulse. With `type` it dims. With `move` it only flies. It fades out 1.2 seconds after it lands. With `point` it draws a shape around the target and an optional label bubble. A `point` stays until the next `pointer` command, `pointer_hide`, disarm or halt. Every pointer fades out after 10 seconds without a new command.

When macOS Reduce Motion is on, the pointer does not fly. It fades in at the target in 0.12 seconds. The helper reads this setting at each command. A point at most 40 points outside a screen moves onto that screen. A point farther away gets `off_screen`.

## Offline verification

```sh
swift test --package-path mac-helpers/orbit-screen
swift run --package-path mac-helpers/orbit-screen orbit-screen --selftest
node --test scripts/screen-helper.test.mjs
cargo test --manifest-path core/Cargo.toml -p orbit-proxy --test computer --test screen_helper
```

Selftest avoids AppKit initialization, prompts and screen reads. Rust integration tests use temporary stores and a fixture subprocess. CI runs Swift checks on macOS and host policy/transport tests in the Rust job. Provider-facing replies explicitly distinguish real read-only text from the demo dry run. Packaging builds the release helper, self-tests it, and signs it with `dev.orbit.app.screen` before signing the app. This is ad-hoc signing, not notarization; actual TCC continuity is a manual check.

## Owner acceptance check

Core interactive checks passed on 2026-11-15 using a purpose-built synthetic AppKit window and a disposable profile. See [the acceptance report](../../docs/cua-stage3-acceptance.md) for observed results and the remaining OS checks.

For a repeat, use a disposable Orbit data profile and an unsaved TextEdit document containing only synthetic text. Grant the two permissions using the Settings button. Enable Computer and request a session scoped to TextEdit. Check that the native approval states that window text can reach the agent. Decline once and verify no read occurs. Allow once, then verify fixture text, visible HUD and read-only refusals. Test the configured halt key while TextEdit has focus, HUD Stop, native menu Halt, page disconnect, helper termination and permission revocation. Nothing after halt should return window content. Check conflicting/unsupported shortcuts fail before the approval dialog.

The existing Tauri approval dialog may remain visible after timeout/halt until dismissed; late answers are refused. Automatic dismissal is still outstanding. Stage 4 driver download and stage 5 live input each require separate owner authorization.
