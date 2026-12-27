# Helper socket protocol (version 1)

This file covers the stage-2 sidecar transport and stage-3 read-only backend. The sidecar tool group codes against it. The server is in `core/orbit-proxy/src/computer/socket.rs`.

The backend is `dry_run` without the native helper, or `read_only` with it (ADR-046). The read-only backend posts no input to the Mac. It returns actual text only for approved `look` actions; all other actions get `READ_ONLY`. The live backend posts input after the owner turns it on (ADR-059, below).

## Transport

- A Unix-domain socket. The path is the field `computerSocketPath` of the bootstrap line (ADR-040).
- The launch token is the field `computerToken` of the same line. The proxy writes the line to the stdin of the sidecar. It makes a new token and a new socket path at each start of a sidecar. The token is never in env or argv: a process of the same user can read the initial environment of another process. The sidecar keeps both values in memory only. Without both fields the sidecar has no computer tools. Do not log the token. Do not put it in an answer.
- The socket is in a folder with mode 0700. The socket has mode 0600. If the path is too long for `sun_path` (over 100 bytes), the proxy puts the folder under the temp dir (`orbit-<random>/s.sock`).
- The server checks the uid of the peer. A peer with another uid gets no answer: the server closes the connection.
- One JSON object on each line. The line ends with `\n`. A line has at most 4 MiB. A longer line gets `LINE_TOO_LONG` and the connection closes. At most 4 connections are open. A connection that is idle for 10 minutes closes.
- The server answers each line with one line, in order. A client sends the next line after the answer.
- Field names are snake_case. An unknown field is refused. No field can set a runtime mode or a full-access flag.

## First line: hello

The first line must come within 5 seconds.

    {"cmd":"hello","token":"<token>"}

Answer: `{"ok":true,"cmd":"hello","protocol":1,"backend":"dry_run"|"read_only","live":false}` (`backend` is one JSON string, not the illustrative union). `live:false` means input is unavailable.

A wrong token, a late hello or any other first line gives `{"ok":false,"code":"BAD_TOKEN",...}`. The connection closes.

## Commands

| Command | Fields | Meaning |
| --- | --- | --- |
| `status` | - | Reads the state. It works when control is off. |
| `start` | `goal` (text, at most 2000 characters), `apps` (1 to 10 app names or bundle ids), `session_id` (1 to 64 of letters, digits, `-`, `_`), `chat_id` (optional, 1 to 128 of letters, digits, `- _ : .`: the Orbit chat of the calling thread, set by the sidecar from its credential) | Asks the owner for a session. In a live backend the start has no dialog: the owner's switch is the consent (ADR-059). The session asks nothing. A chat that the owner halted gets one native dialog at its next start. Allow clears the halt of that chat. A restart of Orbit clears all halts. With no `chat_id` there is no dialog. In a read-only or dry-run backend the owner gets a native host dialog. The page only observes it. The call waits for the answer (at most 60 seconds). |
| `do` | `session_id`, `action` (the action JSON of stage 1), `tainted` (optional boolean) | Runs one action. An action that needs the owner waits for a card (at most 60 seconds). |
| `halt` | `session_id` | Halts the session. |
| `app` | `op` (`list`, `read`, `create`, `update` or `remove`), `id` (for `read`, `update`, `remove`), `name`, `description`, `html`, `can_ask`, optional `kind` (`html`, `markdown` or `svg`, for `create` and `update`) | Apps (ADR-076). It does not depend on the computer switch. `list` and `read` return apps. `create` and `update` apply at once and keep a version (ADR-151). The `html` field carries the content for each kind. Markdown and SVG are rendered as documents. They answer `{"ok":true,"cmd":"app","applied":true,"id":"<app id>","version":<n>,"name":"..."}`. A refusal answers `{"ok":false,"code":"REFUSED","message":"..."}` and changes nothing. `REFUSED` covers a page that reaches outside itself, a size or count limit, a bad field and an unknown id. `remove` only records a proposal and answers `{"ok":true,"cmd":"app","proposal_id":...,"action":"remove","waiting":true}`. The owner approves it on the Apps page. Other refusals: `BAD_REQUEST` (no id, bad op), `NOT_FOUND` (read, remove), `CONFLICT` (too many proposals), `STORE_UNAVAILABLE`. |
| `remember` | `text` (1 to 2000 characters), optional `source` and `source_ref` | Queues a fact in Memory for owner review. Returns `{"ok":true,"cmd":"remember","state":"proposed","suggestion_id":...}`. A refusal returns `known`, `forgotten`, `full`, or `secret` with a message. |
| `reply_draft` | `channel` (1 to 40 characters), `from` (optional, at most 120 characters), `message` (the message excerpt; the sidecar cuts it to 1000 characters), `text` (the proposed reply, 1 to 20000 characters), `source_ref` (optional, at most 200 characters: the id of the source message) | Reply drafts (ADR-102). It does not depend on the computer switch. It saves a draft in the state `proposed`. The owner reads it on the Replies page. **Nothing is sent.** Control characters are removed from `channel`, `from` and `source_ref`. Answers `{"ok":true,"cmd":"reply_draft","state":"saved","draft_id":...}`. The same `channel` and `source_ref` as an existing draft (also a dismissed one) give `state` `known` with that `draft_id`, and nothing changes. When 500 drafts exist it gives `state` `full`. Other codes: `BAD_REQUEST` (the message names the field, never the text), `INTERNAL`, `STORE_UNAVAILABLE`. |
| `agent` | `op` (`list`, `capacity` or `task`), `task_id` (a task id, for `capacity`), `agent` (an agent id or name, for `task`), `title` (text, for `task`), `detail` (text, optional, for `task`), `parent_task_id` (a task id, optional, for `task`) | Calling an agent from a chat (ADR-082). It does not depend on the computer switch. `list` answers `{"ok":true,"cmd":"agent","agents":[{"id","name","role","status","tier","department","maxRuns","reportsTo","manager"}]}`. `maxRuns` is a whole number from 1 to 10: how many task runs of the agent may be active at the same time. `tier` is `ceo`, `manager` or `agent`. `department` is text or `null`. `reportsTo` is an agent id or `null`. `status` is `idle`, `working`, `paused` or `failed`. A paused agent still lists. `manager` is `{"id","name"}` (from "Reports to") or `null` (ADR-130). `task` makes one queued Board task for the agent, with the label `from-chat`, and answers `{"ok":true,"cmd":"agent","task_id","agent_id","agent_name","model","manager","team","soul"}`. `manager` is `{"id","name"}` or `null`. `team` holds the direct reports of the agent as `{"id","name","role"}`: paused agents left out, ordered by name, at most 12 (ADR-130). `soul` is the Markdown text of the newest soul version. The sidecar then starts the run (ADR-077). `parent_task_id` names the task of the calling run (G1). The new task gets it as `parentId`. If no such task exists (for example it was deleted), the task is made with no parent, and the call does not fail. An agent name matches by case and outer spaces. An unknown name gives `BAD_REQUEST` with the names of the agents. `capacity` answers `{"ok":true,"cmd":"agent","agentId","maxRuns","taskIds"}`. `agentId` is the agent of the task `task_id`. `taskIds` holds all tasks of that agent that are not `done` or `failed` (queued, running, needs-you, held), oldest first. It holds the given task too when that task is open. A task with no agent, or an unknown task, gives `agentId` `null`, `maxRuns` 0 and an empty `taskIds`: no limit applies. A paused agent still answers. The sidecar decides what a limit means. `capacity` without `task_id` gives `BAD_REQUEST`. Orbit does not stop `task` at the limit. Other codes: `BAD_REQUEST`, `INTERNAL`, `STORE_UNAVAILABLE`. |
| `agent` proposal and skill operations | `op` (`propose` or `skill`), `name`, `role`, `soul`, optional `reports_to`, `tier`, `department`, `ceo`, `worker` (`{name,role,soul?}`, manager proposals only) | `propose` returns an agent proposal for owner approval. A manager proposal with a worker always waits for one approval that creates both. With `ceo: true`, the hub can return `created` when the CEO agent exists and capacity allows it. `skill` requires `ceo: true` and uses `role` for the description and `soul` for the Markdown body. It returns `skill` when creation succeeds. The sidecar sets the CEO flag from the calling chat's authorization. |
| `plugin` | `op: "list"` | Lists enabled, trusted MCP plugins. Each entry contains `id`, `name`, `source` and `agent_ids`. |
| `workflow` | `op` (`list`, `create_step` or `move_task`) | `list` returns workflows, tasks and agents. `create_step` takes `title` and optional `detail`, `agent_id` and `labels` and returns a queued task. `move_task` takes `task_id`, `lane` and optional `note` and uses the ordinary Board transition rules. |
| `improve` | `op` (`review`, `read` or `edit`), `kind` (`soul` or `skill`), `target`, `text`, `why`, `evidence` (optional list), `caller_task_id` (optional; `callerTaskId` also works) | The Improver edits other agents and own skills (ADR-161). It does not depend on the computer switch. `review` answers `{"ok":true,"cmd":"improve","agents":[{"id","name","tier","department","tasks","ratings","avgRating","low":[{"taskId","title","rating","note","detail"}]}],"skills":[{"id","name","description"}],"recent":[{"id","kind","targetName","state","why"}]}`. The numbers cover the last 30 days (by `updated_at` of the task). `avgRating` is a number or `null`. `low` holds up to 5 tasks that are rated 1 or 2, or that have a note of the owner, newest first. `rating` is a number or `null`. `note` is the text of the owner on the rating, or `null`. `detail` has at most 300 characters. `recent` holds the last 10 improvements. `read` needs `kind` and `target` (an agent id or name for `soul`; an `own:` id or a folder name for `skill`). It answers `{"ok":true,"cmd":"improve","kind","target","name","text","version"}`. `version` is the soul version and is absent for a skill. `edit` needs `kind`, `target`, `text` (the FULL new text) and `why` (1 to 1000 characters). `evidence` has at most 10 strings of at most 200 characters. The hub takes the agent of `caller_task_id` and refuses an edit of that agent. The optional `source_ref` records the originating chat or task run. Every edit waits for review. `edit` answers `{"ok":true,"cmd":"improve","id","state":"proposed","message"}`. Code `REFUSED`: the text is the same, too long or has control characters; the skill is not an own skill; the target does not exist; the target is the caller. Code `BAD_REQUEST`: unknown field, unknown op, missing field, unknown agent or skill on `read`. Other codes: `INTERNAL`, `STORE_UNAVAILABLE`. |

`tainted: true` is a hint that the session read text from outside (mail, a chat, a web page). It can only raise caution. The session never lowers it. It makes input actions ask (`TAINTED_INPUT`).

### Action JSON

One object with a `kind`. See `README.md` for the bounds.

| Kind | Fields |
| --- | --- |
| `look` | `app` |
| `open` | `app` (a name or a bundle id; a path, a flag or a symbol is refused) |
| `click` | `element` |
| `type` | `element` (optional), `text` |
| `key` | `keys` (1 to 6 key names) |
| `scroll` | `element` (optional), `dy` (a whole number, not 0, from -50 to 50) |
| `set_value` | `element`, `value` |

## Answers

Every answer has `ok`. `ok: true` means the command reached the session. `ok: false` is a refusal before the session. It has `code` and `message`.

### `status`

    {"ok":true,"cmd":"status","enabled":false,"live":false,"backend":"dry_run",
     "permissions":{"accessibility":"not_checked","screenRecording":"not_checked"},
     "activeSession":{"id","phase":"awaiting_start"|"active","stepsUsed","tainted"}}

`activeSession` is there only while a session is open. The status uses the same object as `GET /orbit/api/computer/status`, so its keys are camelCase.

### `start`

    {"ok":true,"cmd":"start","session_id","started":true|false,
     "decision":"owner_allowed"|"owner_declined"|"no_answer",
     "code":"SESSION_START"|"DECLINED"|"NO_ANSWER","dry_run":true,"message"}

No answer in 60 seconds, a lost page, a halt, or no page at all gives `no_answer`. It is not an error.

### `do`

    {"ok":true,"cmd":"do","session_id","decision","code","effect","ended","elements","dry_run":true,"message"}

- `decision` is `allowed` (no card), `owner_allowed`, `owner_declined`, `no_answer`, `denied` or `driver_failed`.
- `code` is `ALLOW` or a reason code of `README.md`. A `denied` answer is `ok: true`: the session decided.
- `effect` is `null` for a look, or `dry_run` for a recorded input. The native read-only backend refuses inputs before execution.
- `ended` is `true` when the session is over (a cap, the third decline, a repeated refusal).
- `elements` is the list of `{id, role, label}` of a look, or the fresh window after an input (ADR-060). A refused input has none. The window in stage 2a is made up: `Notes` with a text area, `New Note`, `Delete`, a secure `Password` field and `Send`.
- `dry_run` is `true` on the fake backend. The native backend reports `dry_run:false,read_only:true`; `truncated:true` means a partial tree. `message` is a short sentence for the model.
- An action that does not parse gives `decision: "denied"`, `code: "BAD_ACTION"`.

### `halt`

    {"ok":true,"cmd":"halt","halted":true|false}

`halted` is `false` when no session was open.

## Refusals (`ok: false`)

A refusal has `ok`, `code` and `message`. A `HELPER_REFUSED` refusal also has `helper_code`: the code of the screen helper. It is a short word with lowercase letters and `_`. It never holds window text or user data. A different text becomes `read_failed`. The codes are `app_not_running`, `app_ambiguous`, `no_window`, `window_identity_ambiguous`, `permissions_missing`, `owner_changed`, `busy`, `not_armed` and `read_failed`.


| Code | When |
| --- | --- |
| `BAD_TOKEN` | The first line is not a `hello` with the right token. The connection closes. |
| `BAD_REQUEST` | The line is not valid JSON, has an unknown `cmd` or an unknown field, a bad `session_id`, a bad scope, or a goal that is too long. A second `hello` also gives it. |
| `LINE_TOO_LONG` | A line is over 4 MiB. The connection closes. |
| `COMPUTER_OFF` | The owner's switch is off, or the data file is not open. With control off only `status` works. |
| `NO_SESSION` | `do` or `halt` names a session id that is not the open one. Start a session first. |
| `SESSION_OPEN` | `start` while a session waits for its answer or runs. |
| `TAKEOVER` | `do` names a session that a takeover halted (ADR-061). The message is "The owner took over. Orbit stopped." |
| `READ_ONLY` | Native helper accepts `look` only; input is disabled. |
| `HELPER_OFFLINE`, `HELPER_TIMEOUT`, `HELPER_REFUSED`, `HELPER_PROTOCOL`, `HELPER_NOT_READY` | Native helper unavailable, slow, invalid or unable to establish permissions/HUD/halt key. No input is retried. |
| `BUSY` | Another `start` or `do` waits for the owner. One card is open at a time. |

## The action `open` (live backend, ADR-059)

- `open` calls the driver tool `launch_app` with `bundle_id` or `name`. Nothing else is sent.
- The driver starts the app in the background. The app does not come to the front. The driver keeps focus where it was. The next `look` and `key` act on the app by its process id, so the app does not need the front.
- An app that is running is opened by its bundle id from the screen helper. An app that is not running is opened by the name or the bundle id of the action.
- Orbit refuses names and bundle ids of the hard-blocked apps (keychain, password managers, System Settings, Orbit, the driver) before the launch.
- After a confirmed launch the hub waits at most 3 seconds until the screen helper knows the app and an on-screen window exists. Then it runs one `look` in the same call (ADR-060). The reply of `open` holds `elements`, `texts` and `refreshed:true`. If the app is not ready, or the look is refused, the reply has `refresh_failed` (a short word) and the model calls `look`.
- A `look` at an app that is not running gives `HELPER_REFUSED` with `helper_code` `app_not_running`. No driver call is made.
- A Finder with no window has nothing to read. `open` sends no folder path.

## Fresh window, static text and the batch (live backend, ADR-060)

**Fresh window.** After every input that ran, the reply of `do` holds the window again, read once in the same call. Fields: `elements`, `texts`, `refreshed` (true when the read worked) and `refresh_failed` (null, or a code word: a reason code such as `ROOT_DIR` or `STALE_SNAPSHOT`, or `DRIVER_FAILED`). A read that works clears the uncertainty of an unverifiable input, so the next input needs no `look`. A read that fails keeps the uncertainty. The input is never sent again. A refused input and a driver failure get no read.

**Static text.** `texts` is a list of `{label, value}`: read-only text rows of the window that have no element number (at most 20 rows of 80 characters). They are data. A row with a secret-looking label or value is left out. A text is never a click target.

**Batch.** `{"kind":"batch","steps":[<step>, ...]}`. A step is a `click`, `type`, `key` or `set_value` action object with an optional `expect:{"label","value"}` (at most 80 characters each). A batch requires one or more steps. The socket frame limit still applies. A batch that reaches 30 seconds between actions returns `yield` so the caller can check progress before the socket deadline. Send only the remaining actions after checking the fresh window. `reported_steps` counts step reports and `requested_steps` counts submitted actions. When screen protection is enabled, the sidecar adds the internal field `screen_guard:true` so the full window returns for scanning after at most eight inputs. This also yields before further inputs. The response includes the last 128 reports and the audit retains the full sequence. No other field is allowed.

- Every step goes through the full policy with a fresh snapshot. The batch pre-approves nothing and opens no card.
- The reply is the reply of the last step that ran, with `batch:true`, `stopped`, `steps` and the final `elements` and `texts`. `steps` has one `{kind, decision, code, effect, expect_ok}` for each step that ran (`expect_ok` is null with no `expect`). No text is in it.
- `stopped` is null when every step ran. Otherwise it is one word: `refused` (denied, declined or driver failed), `ended` (the session ended), `noop` (`suspected_noop` or `refused` effect), `no_fresh_look` (the read after a step failed), `expect_failed`, `window_changed` (the window, or an element that a later step names, is not as it was before the batch), `halt` (checked between steps), `consequential` (a delete, pay or send label, a risky key, a paste or a line break ran, so the batch stopped after it) or `needs_owner` (the next step would need a card, so it did not run).
- A batch in a read-only backend gives `READ_ONLY`. A batch with a bad shape gives `decision:"denied"`, `code:"BAD_ACTION"`.
- Each step has its own audit row.

**Warm driver.** The live backend keeps one driver child between sessions. It stops after 120 seconds with no call. A halt kills it. The next call starts a new one. An input is never sent again after the child died.

## The card

The owner answers in a native host dialog through an in-process channel (ADR-044). The web channel (`/__orbit/computer`) cannot answer. Nothing on this socket can answer a card, widen a scope or turn on full access. The card needs an answer within 60 seconds. If the page is lost or replaced while a card is open, the answer is `no_answer` and the session halts. A halt from the window ends the session at once.

## Rules for the client

- Send one command at a time. Wait for the answer.
- Treat `no_answer`, `owner_declined` and `denied` as final for that action. Do not send the same action again at once: the repeat guard ends the session.
- Never send an input again after `driver_failed` or `UNCERTAIN_OUTCOME` without a new `look`.
- Do not put the token, the socket path, typed text or labels in a log.

## Takeover stop (live backend, ADR-061)

The helper watches the keyboard and mouse of the owner while a live session runs. It reports one category (`key`, `mouse` or `scroll`). The hub halts the session with the reason `takeover` only when the session is live and active, the watch is on for that session id and the setting `takeoverStop` is on. Any other report is ignored. The audit row of the halt has the code `TAKEOVER`. The halt marks the chat as halted (ADR-059). After it, `do` for that session fails with `TAKEOVER` and the text "The owner took over. Orbit stopped."

Helper commands (host only, line JSON, in `mac-helpers/orbit-screen/README.md`): `takeover_watch` (`on`), `agent_input` (a note before and after each live input: it opens a 150 ms grace window) and `release_held_input` (`scope`: `tracked` or `all`). Helper event: `takeover` (`session_id`, `kind`). A physical event is one with source pid 0, state `hidSystemState` and user data 0. The watch ignores physical events for 300 ms after it starts. Pointer motion counts only when it adds up to 12 points inside 400 ms.

Every halt of a live session asks the helper to release held input after the driver child is dead: `all` when the driver failed or changed, `tracked` in every other case. The helper never reads, sends or stores a key code, a character or a position.
