# orbit-computer

Stage 1 of computer control (ADR-036). Stage 2a adds the hub, the socket and the web channel in `orbit-proxy` (ADR-037). The helper socket protocol is in `PROTOCOL.md`. This crate holds the pure core: the policy, the session, a fake driver and a dry run.

This crate cannot post input to the Mac. It has no real driver, no screen reader and no async runtime. Since stage 2a, `orbit-proxy` calls it through a dry-run backend (ADR-037, see `PROTOCOL.md`). A test (`tests/forbidden_apis.rs`) fails if a forbidden input API name appears in its files.

## Stage 2b (sidecar tools and page, ADR-038)

The sidecar has three tools: `computer_start`, `computer_do` and `computer_halt`. They call the helper socket of `PROTOCOL.md`. The code is in `sidecar/src/computer/` and `sidecar/src/mcp/toolkits/computer/`. The page is in `web/src/orbit/computer/`. This crate did not change. The backend is still a dry run: nothing is sent to the Mac.

## Module map

| File | What it does |
| --- | --- |
| `src/action.rs` | Parses one JSON action and checks every bound. Kinds: `look`, `open`, `click`, `type`, `key`, `scroll`, `set_value`. |
| `src/batch.rs`, `src/session_fresh.rs` | The checked batch and the fresh look after an input (ADR-060). Child modules of `session.rs`. |
| `src/cua_text.rs`, `src/cua_parse.rs`, `src/cua_expect.rs` | Static text rows, the parse of one `get_window_state` answer, and the read-back compare. |
| `src/cua_warm.rs`, `src/cua_link.rs` | The warm driver child (ADR-060) and the link that a `CuaDriver` calls through. |
| `src/policy.rs` | `decide(facts, action)` returns `Allow`, `Ask` or `Deny` with a reason code. It is pure: no I/O, no clock. It holds the tables (blocked apps, browsers, labels, keys, secrets). |
| `src/session.rs` | The state machine `Idle`, `AwaitingStart`, `Active`, `Halted`, `Ended`. It holds the caps, the snapshots, the flags and an injected `Clock`. It builds the facts, asks the owner, calls the driver and checks again after the answer. |
| `src/driver.rs` | The `Driver` trait, `FakeDriver` (scripted from JSON) and `DryRun` (records, posts nothing). |
| `src/audit.rs` | Audit rows in memory. A row holds no typed text and no label. |
| `src/sim.rs`, `src/bin/orbit-computer-sim.rs` | The scenario runner and its command. |
| `scenarios/*.json` | Three example scenarios. |

## How an action runs

1. `propose`: the session resolves the app, builds the facts and calls `decide`. It binds a hash to the action, the window, the generation and the element.
2. The owner answers an `Ask`. No answer means no.
3. `execute`: the session checks again (phase, uncertain flag, generation, hash). Then it calls the driver once.
4. A timeout, a crash or a cancel sets the `uncertain` flag. The session never repeats the input. Only a new look clears the flag.

## Reason codes

The first deny wins. If no deny applies, the first ask applies.

| Code | Kind | Meaning |
| --- | --- | --- |
| `COMPUTER_OFF` | deny | The owner's switch is off. |
| `NO_SESSION` | deny | No session is active. |
| `SESSION_START` | ask | The card that opens a session. |
| `HALTED` | deny | The session is halted. |
| `STEP_CAP` | deny, ends | The owner set a step limit and the session used it. Default 0: no limit. |
| `TIME_CAP` | deny, ends | The owner set a time limit and the session is older. Default 0: no limit. |
| `DECLINE_LIMIT` | ends | The 3rd decline. |
| `CYCLE_STOP` | refuses one input | A cycle of 2 to 4 inputs ran 3 times and the window did not change (ADR-063). A look lifts it. The third refused input ends the session with `REPEAT_STOP`. |
| `REPEAT_STOP` | ends | The same refusal code twice in a row, or the same no-effect result twice. |
| `APP_NO_IDENTITY` | deny | The app has no bundle id, or it did not resolve. |
| `APP_BLOCKED` | deny | Terminal, shell, password manager, System Settings, Orbit, other agents and script apps. |
| `BROWSER_DENIED` | deny | Any browser (version 1). |
| `APP_NOT_IN_SCOPE` | ask | The app is not in the session scope. |
| `STALE_SNAPSHOT` | deny | No look, or the element is not in the last look. |
| `NO_WINDOW` | deny | The app has no on-screen window that Orbit can read. The reply is not final: open or create a window, then look again. |
| `GENERATION_CHANGED` | deny | The driver restarted after the look. |
| `OWNER_CHANGED` | deny | The window owner is not the app that was asked for. The snapshot is dropped. |
| `SECRET_FIELD` | deny | Typing into a secure or secret-named field. |
| `RISKY_LABEL` | ask | The label has a strong or a consent word. |
| `UNNAMED_CONTROL` | ask | A button or menu item with no name. |
| `MIXED_SCRIPT_LABEL` | ask | A label word mixes Latin with Cyrillic or Greek. |
| `DELETE_REFUSED` | deny | A delete, erase, uninstall or wipe control. |
| `KEY_DELETE_CHORD` | deny | Command with Delete. |
| `KEY_SESSION_END` | deny | Quit, Force Quit, power chords. |
| `KEY_LAUNCHER` | deny | Spotlight and Command+Tab. |
| `RISKY_KEY` | ask | Return, Enter, Space or Delete. Free only after typing in a search or address field, with no chord. |
| `KEY_PASTE` | ask | Command+V. |
| `KEY_UNKNOWN_CHORD` | ask | A chord with Command, Control, Option or Fn that is not on the short safe list. |
| `SECRET_FOCUS` | deny | A key while the focused field is secret. |
| `MULTILINE_TEXT` | ask | Typed text has a line break. |
| `TEXT_TOO_LONG` | deny | More than 200000 characters. |
| `TEXT_CONTROL_CHARS` | deny | Control or bidi override characters. |
| `TEXT_LOOKS_SECRET` | deny | The text looks like a key, a token, a private key or a card number. |
| `TYPED_TEXT` | ask | All other typed text. The card shows the first 120 characters. |
| `TAINTED_INPUT` | ask | The session read outside text (mail, chat, or a hint from the caller). Taint never clears. |
| `UNCERTAIN_OUTCOME` | deny | The last result was unknown. A fresh look clears it. |
| `PAYLOAD_CHANGED` | deny | The element changed between the ask and the answer. |
| `DECLINED` | result | The owner declined. |
| `NO_ANSWER` | result | No answer. It counts as a decline. |
| `BAD_ACTION` | result | The action did not parse. |

The per-task allow is off. `Limits::task_allow` defaults to `false` and no code sets it. It covers only Return and line-break typing, and taint ends it.

## Run

Use Rust 1.99.1. Run from `core/`:

    cargo test -p orbit-computer --locked
    cargo run -p orbit-computer --bin orbit-computer-sim -- orbit-computer/scenarios/notes_typing.json

A scenario has a goal, an app scope, a fake driver fixture and steps. Each step has an `action`, an optional `answer` (`allow`, `decline`, `none`), an optional `before` event (`restart`, `halt`, `taint`) and an optional `advance_ms`. The simulator prints one table for each scenario.
