# Orbit data API, version 1

This file is the contract of `/orbit/api`. The Rust proxy (`orbit-proxy`) serves it. The Orbit window reads and writes Orbit data through it.
Version 1 holds these areas: agents, tasks, memory, brain, workflows, routines, projects, skills, hub, plugins, apps, replies, usage, computer control and the Home dashboard. One more area (local backup) has only a status route. See ADR-023 to ADR-028, ADR-030, ADR-037 and ADR-043.
Three of the areas have another owner. The sidecar owns projects. Skill files on disk own skills. A GitHub repo that the owner names owns the hub skills. This API reads them (or says that they are not there). It never keeps a second copy.

## Rules

- The proxy answers every path under `/orbit/api`. It never sends one to the sidecar.
- Only the UI writes data here. No model and no agent calls these routes.
- A body and an answer are JSON, in UTF-8. Names use camelCase. A time is an ISO 8601 text with `Z`. An id is a lower-case UUID text.
- Every answer has `Orbit-Api-Version: 1`, `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- A list answers `{"items": [...]}`. One row answers the row. A delete, a note and a suggestion decision answer `204` with no body.
- A new version of this file that breaks a client gets a new version number. A new optional field does not.

## Sign-in and origin

Every route except `GET /health` needs these:

1. The session cookie of the Orbit window. The proxy asks the sidecar if the cookie is a signed-in session. No session gives `401 unauthorized`.
2. A call that is not `GET` needs the header `Origin` with the page origin (`http://HOST`, the same as `Host`). Browsers add it. A missing or foreign `Origin` gives `403 forbidden_origin`.
3. A `GET` can leave out `Origin`. If it has one, it must match.
4. If the header `Sec-Fetch-Site` is present, it must be `same-origin` or `none`.
5. A call with a body needs `Content-Type: application/json`. Other types give `415`.
6. A body has at most 524 288 bytes. A larger body gives `413 payload_too_large`.

Paired environments can also access `/apps` and `/app-proposals` and their subroutes with an explicit bearer access token. The proxy checks the token with the destination sidecar. Reads require `orchestration:read` and writes require `orchestration:operate`. The artifact routes support cross-origin preflight and bearer requests without cookies. Cookie requests and other data routes follow the origin rules above.

## Errors

Every error has this shape:

    {"error": {"code": "invalid_input", "message": "name: must not be empty"}}

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_json` | The body is not JSON. |
| 400 | `invalid_body` | The body has a wrong shape, an unknown field or an unknown value. |
| 400 | `invalid_input` | A value breaks a rule (length, range, unknown reference). The message names the field. |
| 400 | `invalid_id` | The id in the path is not a UUID. |
| 400 | `path_not_absolute` | A source folder path does not start with `/` or `~/`. |
| 400 | `path_not_found` | No folder exists at the source path. |
| 400 | `path_not_a_folder` | The source path is a file. |
| 400 | `path_not_accessible` | Orbit may not open the source folder. |
| 400 | `path_too_broad` | The folder is `/`, the home folder, or a system folder. Choose a smaller folder. |
| 401 | `unauthorized` | No signed-in session. |
| 403 | `forbidden_origin` | The origin check failed. |
| 404 | `not_found` | No such row, notice or route. |
| 409 | `illegal_move` | A task cannot move between these two states. |
| 409 | `ceo_exists` | Only one agent can be the CEO. A second agent with tier `ceo` is refused, on create and on patch. |
| 409 | `manager_loop` | An agent cannot report to itself or to its own reports. |
| 409 | `soul_unchanged` | The new soul equals the current soul. |
| 409 | `already_decided` | The suggestion is already accepted or denied, or the reply draft is already inserted or dismissed. |
| 409 | `limit_reached` | The store holds the largest number of workflows, routines, plugins or reply drafts. Delete one first. |
| 409 | `project_exists` | A project already uses this folder. |
| 409 | `project_refused` | The sidecar did not accept the change to a project. A project that still has chats cannot be removed. Archive it. |
| 409 | `plugin_exists` | A plugin with this name exists. The check ignores case. |
| 409 | `source_exists` | The folder is already a source. |
| 409 | `source_disabled` | A sync was asked for a source that is off. Turn the source on first. |
| 413 | `payload_too_large` | The body is too large. |
| 415 | `unsupported_media_type` | The body is not `application/json`. |
| 429 | `too_many_streams` | Eight event streams are open. |
| 500 | `internal` | The store failed. The detail is in the Orbit log, not in the answer. |
| 501 | `not_available` | This build cannot do the call. It cannot change a skill file outside Orbit, or add a skill pack through the MCP creation endpoint. The web client also uses this code for the calls that need a model, git or the workspace (see Home and Not connected yet). |
| 502 | `sidecar_unavailable` | The sign-in check, or a call to the sidecar for projects, did not answer or was refused. |
| 503 | `store_unavailable` | The data file did not open. |
| 503 | `runner_unavailable` | `POST /workflows/{id}/run` was called. This build has no runner, so nothing can start an automation. |

## Routes

| Method and path | Body | Answer |
| --- | --- | --- |
| `GET /health` | - | `200 {"api":1,"store":"ready"\|"unavailable"}`. No sign-in. |
| `GET /agents` | - | `200` list of agents, oldest first. |
| `POST /agents` | `NewAgent` | `201` agent. |
| `GET /agents/{id}` | - | `200` agent. |
| `PATCH /agents/{id}` | `AgentPatch` | `200` agent. |
| `DELETE /agents/{id}` | - | `204`. |
| `GET /agents/{id}/souls` | - | `200` list of soul versions, newest first. |
| `POST /agents/{id}/souls` | `SoulText` | `201` soul version. |
| `GET /agents/{id}/usage` | - | `200` usage. |
| `GET /agents/problems` | - | `200 {"items":[{"folder","problem"}]}`. The agent folders that Orbit skipped, see "Agent files". Empty when all is fine. |
| `GET /tasks` | - | `200` list of tasks, oldest first. |
| `POST /tasks` | `NewTask` | `201` task. It starts in `queued`. |
| `GET /tasks/{id}` | - | `200` task. |
| `PATCH /tasks/{id}` | `TaskPatch` | `200` task. A `state` change is a lane move. |
| `POST /tasks/{id}/run-lane` | `{"lane","runStartedAtMs"?}` | `200` task. Used by run and workflow synchronization for `running`, `needs-you`, `held`, `done` and `failed`. A dated update cannot reopen a task marked done after the run began. |
| `DELETE /tasks/{id}` | - | `204`. The task log goes with it. |
| `GET /tasks/{id}/detail` | - | `200` task detail (log). |
| `POST /tasks/{id}/notes` | `{"text"}` | `204`. |
| `GET /memory/items` | - | `200` list of memory items, oldest first. |
| `POST /memory/items` | `NewMemoryItem` | `201` memory item. |
| `PATCH /memory/items/{id}` | `{"text"}` | `200` memory item. |
| `DELETE /memory/items/{id}` | - | `204`. A real delete (see Forget). |
| `POST /memory/clear` | `{"kind"}` (`fact`, `episode`, `note` or `null`) | `204`. Forgets every item of that kind, or every item. |
| `POST /memory/chats` | `{"title"}` | `201` memory item of kind `episode`. |
| `GET /memory/status` | - | `200` memory status. |
| `GET /memory/suggestions` | - | `200` list of open suggestions, newest first. |
| `POST /memory/suggestions` | `text`, `sourceRef` | `201` pending suggestion. |
| `POST /memory/suggestions/{id}/accept` | - | `200` the new fact. |
| `POST /memory/suggestions/{id}/deny` | - | `204`. |
| `POST /memory/suggestions/{id}/undo` | - | `204`. Forgets the fact that an accept made. |
| `GET /brain/graph` | - | `200` graph: `nodes`, `edges`, `sources`. |
| `POST /brain/import` | Array of 1–64 objects with `title`, `body` starting with `Source · ` and `origin` | `200` with `saved` count. Atomic. Identical note bodies are skipped. |
| `POST /brain/notes` | `NoteInput` | `201` node. |
| `PATCH /brain/notes/{id}` | `NoteInput` | `200` node. |
| `DELETE /brain/notes/{id}` | - | `204`. A real delete (see Forget). |
| `POST /brain/search` | `{"query"}` | `200` list of notes, then documents, best match first. |
| `POST /brain/rag` | `RagRequest` | `200` ranked hits and search statistics. Requires `query` and accepts `limit`, `includeNeighbors`, `kinds`, `sourceIds` and `queryEmbedding`. |
| `POST /brain/rag/embed` | `{"items":[{"nodeId","model","vector","tokenCount"}]}` | `200 {"saved":n}` after storing the embeddings. |
| `POST /brain/rag/unembedded` | `{"limit"}` (optional, defaults to 20) | `200` list of nodes that still need embeddings. |
| `GET /brain/screen-memory` | - | `200` list of screen-memory records by app. |
| `DELETE /brain/screen-memory/{app_key}` | - | `204`. Removes the app's screen memory. |
| `POST /brain/sources` | `{"path"}` | `201` source. |
| `PATCH /brain/sources/{id}` | `SourcePatch` | `200` source. |
| `POST /brain/sources/{id}/sync` | - | `200` source. The sync runs after the answer. |
| `DELETE /brain/sources/{id}` | - | `204`. |
| `GET /workflows` | - | `200` list of workflows, oldest first. |
| `POST /workflows` | `NewWorkflow` | `201` workflow. It starts on. |
| `GET /workflows/{id}` | - | `200` workflow. |
| `PATCH /workflows/{id}` | `WorkflowPatch` | `200` workflow. A save of the steps, the trigger or the positions uses this call. |
| `DELETE /workflows/{id}` | - | `204`. The steps, the positions and the run records go with it. |
| `POST /workflows/{id}/duplicate` | - | `201` workflow. The copy is off and has no run records. |
| `GET /workflows/{id}/history` | - | `200` list of the last 20 run records, newest first. |
| `POST /workflows/{id}/run` | - | `503 runner_unavailable`. Nothing runs and nothing is recorded. `404` if the workflow does not exist. |
| `GET /automations/runner` | - | `200 {"available": false}`. `true` is for a later build with a runner. |
| `GET /routines` | - | `200` list of routines, oldest first. |
| `POST /routines` | `NewRoutine` | `201` routine. |
| `GET /routines/{id}` | - | `200` routine. |
| `PATCH /routines/{id}` | `RoutinePatch` | `200` routine. Pause and resume use this call. |
| `DELETE /routines/{id}` | - | `204`. The run records go with it. |
| `GET /projects` | - | `200` list of projects. The sidecar gives them. Deleted projects are left out. |
| `POST /projects` | `NewProject` | `201` project. The sidecar makes it. |
| `GET /projects/{id}` | - | `200` project. `404` if the sidecar has none. |
| `PATCH /projects/{id}` | `ProjectPatch` | `200` project. |
| `DELETE /projects/{id}` | - | `204`. `409 project_refused` if the sidecar refuses. |
| `GET /skills` | - | `200` list of skills. Orbit reads them from disk (see Skills). |
| `GET /skills/{id}` | - | `200` skill. |
| `POST /skills` | `NewSkill` (`name`, `description`, `body`) | `201` skill. Orbit makes `<data dir>/skills/<folder>/SKILL.md`. `409 skill_exists` when the folder name is taken. |
| `PATCH /skills/{id}` | `name`, `description` or `body` | `200` skill. Only for `own:` ids. A save that changes the body keeps the old body as `backup`. Other ids give `501 not_available`. |
| `DELETE /skills/{id}` | - | `204`. Only for `own:` ids. Orbit removes the folder and takes the id out of the `skillIds` of each agent. Other ids give `501 not_available`. |
| `GET /skills/status` | - | `200 {"available": true}` when Orbit has a data folder, so it can write its own skills (ADR-083). |
| `GET /hub/status` | - | `200 {"available": true, "source": "owner/repo" or null}`. `available` is false without a data folder. |
| `GET /hub/source` | - | `200 {"repo": "owner/repo" or null}`. |
| `PUT /hub/source` | `{"repo": "owner/repo"}` | `200 {"repo"}`. `400 invalid_input` for a bad name. Orbit keeps it in `<data dir>/hub.json`. |
| `GET /hub/skills` | `?query=` | `200` list of hub skills. Empty without a source. `502 hub_unreachable` when GitHub does not answer. |
| `GET /hub/limits` | - | `200 {"installed", "max"}`. `max` is 30. |
| `POST /hub/skills/{id}/install` | - | `200` hub skill. `id` is the folder name. `409 limit_reached`, `409 skill_exists`, `409 no_source`, `404 not_found`. |
| `POST /hub/skills/{id}/reject` | - | `200` hub skill. Orbit keeps no state. |
| `POST /hub/skills/{id}/uninstall` | none, or `{"force": true}` | `200` hub skill (not installed). `409 hand_edited` unless `force`. |
| `POST /hub/skills/{id}/update` | none, or `{"force": true}` | `200` hub skill. `409 hand_edited` unless `force`. `404 not_found` when the skill is not installed. |
| `GET /plugins` | - | `200` list of plugins, oldest first. |
| `POST /plugins` | `NewPlugin` | `201` plugin. It starts off and not trusted. |
| `GET /plugins/{id}` | - | `200` plugin. |
| `PATCH /plugins/{id}` | `PluginPatch` | `200` plugin. |
| `DELETE /plugins/{id}` | - | `204`. |
| `POST /plugins/{id}/test` | - | `200` plugin with the result of the test. `404` for an unknown id. `409 plugin_off` (switch it on first), `409 plugin_untrusted` (trust it first), `409 test_running` (one test at a time). |
| `GET /plugins/status` | - | `200 {"available": true}`: Orbit can probe a command or HTTP MCP server (ADR-084). |
| `GET /apps` | - | `200` list of apps, newest change first. No page text. |
| `POST /apps` | `NewApp` | `201` app. The id comes from the name. |
| `GET /apps/{id}` | - | `200` app with `html` (the page). |
| `PUT /apps/{id}` | `AppUpdate` | `200` app. The version goes up by one. The notes stay. |
| `DELETE /apps/{id}` | - | `204`. A real delete: the app, its notes and its versions go. |
| `GET /apps/{id}/versions` | - | `200 {"items":[AppVersion]}`, newest first. No page text. |
| `GET /apps/{id}/versions/{n}` | - | `200` version with `html`. `404` if the version is pruned. |
| `POST /apps/{id}/restore` | `{"version": n}` | `200` app. Version `n` becomes a new current version. `404` if `n` is pruned. |
| `GET /apps/{id}/notes` | - | `200` list of the keys of the notes, sorted. |
| `GET /apps/{id}/notes/{key}` | - | `200 {"value": string or null}`. |
| `PUT /apps/{id}/notes/{key}` | `{"value"}` | `204`. |
| `DELETE /apps/{id}/notes/{key}` | - | `204`. A missing note is fine. |
| `GET /app-proposals` | - | `200` list of the proposals that wait for the owner, oldest first. No page text. |
| `GET /app-proposals/{id}` | - | `200` proposal with `html` (the page, or null for a remove). |
| `POST /app-proposals/{id}/approve` | - | `200 {"app": App}` after a create or an update, `{"app": null}` after a remove. The change is made now. `409 too_many_apps` if 30 apps exist: the proposal stays. |
| `POST /app-proposals/{id}/reject` | - | `204`. The proposal is deleted and no app changes. |
| `GET /agent-proposals` | - | `200` list of the agent proposals that wait for the owner, oldest first. Each item has `id`, `name`, `role`, `tier`, `department`, `soul`, `reportsTo`, `reportsToName`, `createdAt`. `soul` is Markdown text. A manager proposal may include a `worker` with `name`, `role` and `soul`. |
| `POST /agent-proposals/{id}/approve` | - | `200` the new `Agent`. A proposal with a worker creates both agents and returns the manager. Each starts at soul version 1 with the defaults of a new agent, including no model, no browser, no folders, no skills. `409 name_taken` or `400` for `reportsTo` if the proposal no longer fits: the proposal stays. |
| `POST /agent-proposals/{id}/reject` | - | `204`. The proposal is deleted and no agent is made. |
| `GET /dashboard/status` | - | `200 {"usage": true, "git": true}`. `usage` is `true` when the usage observer runs (see Usage). `git` is `true` when a `git` program runs on this Mac. |
| `GET /dashboard/git` | query `tz_offset_min` | `200` git activity (see below). `501 not_available` when no `git` runs. |
| `GET /dashboard/stats?tz_offset_min=N` | - | `200` dashboard stats (see Home). `tz_offset_min` is optional (see Usage). |
| `GET /usage/summary?range=R&tz_offset_min=N` | - | `200` usage summary (see Usage). |
| `GET /usage/status` | - | `200` state of the usage observer (see Usage). |
| `GET /dashboard/needs-you` | - | `200` list of what waits for the owner, newest first. At most 20 items. |
| `GET /dashboard/brief` | - | `200` brief (see Home). |
| `GET /dashboard/notices` | - | `200` list of notices that the owner did not dismiss. |
| `POST /dashboard/notices/{id}/dismiss` | - | `204`. `404` if the id is not a current notice. Dismiss twice is fine. The id has a colon: write it as `%3A`. |
| `GET /replies` | - | `200` list of reply drafts, oldest first. |
| `GET /replies/status` | - | `200 {"channels": true, "drafting": false}`. `channels` is true: an agent can save drafts with the tool `reply_draft` (ADR-102). `drafting` is false until a model writes or rewrites drafts inside Orbit (the new-draft box and Regenerate). |
| `PATCH /replies/{id}` | `{"text"}` | `200` reply draft. `409 already_decided` if it is not `proposed`. |
| `POST /replies/{id}/insert` | - | `200` reply draft (`inserted`), with its text. Sends nothing (see Reply drafts). |
| `POST /replies/{id}/dismiss` | - | `200` reply draft (`dismissed`). The text stays until a clear. |
| `POST /replies/clear` | `{"scope"}` (`decided` or `all`) | `204`. Deletes drafts for good (see Forget). A body without `scope` gives `400 invalid_body`. |
| `POST /computer/permissions/request` | - | `200` refreshed status after an explicit native permission request. `503` when helper unavailable/refused; no session starts. |
| `GET /computer/status` | - | `200` computer status (see Computer control). `503 store_unavailable` with no data file. |
| `GET /computer/settings` | - | `200` computer settings. |
| `PATCH /computer/settings` | `ComputerSettingsPatch` | `200` computer settings. A change to `enabled: false` halts an open session at once. |
| `GET /computer/audit` | - | `200` list of the newest 200 audit rows, newest first. |
| `GET /local-backup/status` | - | `200 {"available": false}`. The local text backup does not exist yet. |
| `GET /workspace/status` | - | `200 {"available": true, "readOnly": true}`: files, changes and git can be read (ADR-089). |
| `POST /dialog/folder` | `{}` | `200 {"path": "/Users/x/folder"}`, or `{"path": null}` when the owner cancels (ADR-139). Shows the macOS folder dialog and adds no project. `501 not_supported` off macOS, `500 dialog_failed` when the dialog cannot start. |
| `GET /workspace/{projectId}` | - | `200` workspace of the project. `404` for an unknown project or a folder that is gone. |
| `GET /events` | - | `200` event stream (see below). |


## Agent files (ADR-154)

Agents are plain files. Orbit keeps them in `<data dir>/agents/`. The data folder is `~/.orbit`. The files win over the database. The database keeps a cache of the agents and the runtime data (tasks, runs, soul history).

Skills are files too, and they were before this change (ADR-083). One own skill is `<data dir>/skills/<folder>/SKILL.md`. Nothing changes for skills.

Layout of one agent:

```text
agents/<slug>/agent.json   the settings
agents/<slug>/soul.md      the soul: one Markdown text, exactly the text, no front matter, 0 to 20 000 characters
agents/.exported           the marker of the one-time export
```

- The `<slug>` is made from the name once: lower-case letters, digits and hyphens, at most 64 characters. "Memory Keeper" gives `memory-keeper`. A clash gets `-2`, `-3`, and so on. The folder name never changes when the agent gets a new name.
- `agent.json` has schema 1 and these keys: `schema` (1), `id` (36-character UUID, stable, links tasks, runs, routines and workflows), `name`, `role`, `tier` (`ceo`, `manager` or `agent`), `department` (text or `null`), `reportsTo` (the slug of the manager folder, or `null`), `model` (text or `null`), `paused`, `browser`, `folderGrants` (absolute paths), `skillIds` (for example `own:backend`), `createdAt` (epoch milliseconds) and the optional `maxRuns` (a whole number from 1 to 10; 3 when the key is absent). Orbit always writes `maxRuns`. An owner can edit it by hand. A bad value (0, 11, a fraction or text) makes the file a problem on `GET /agents/problems`. The agent then keeps its last good value.
- Orbit ignores unknown keys when it reads. It does not write them back.
- `reportsTo` holds a slug so that the owner can edit it by hand. The store maps the slug to the id.
- A file with no `id`, or a bad `id`, gets a new id. Orbit writes it into the file.

Rules:

1. Export. When `agents/.exported` does not exist, Orbit writes every agent row (and its newest soul) to files, then it creates the marker. It never changes or deletes a database row or an old soul version. A folder that already holds the id of a row stays as it is. After the marker exists, the export does not run again.
2. Write-through. A store write that changes an agent writes the files first, then the database. The write is atomic: a temp file in the same folder, a sync, a rename. Folders are 0700 and files are 0600. If a file write fails, the database does not change. A delete removes the agent folder. If the folder holds files that Orbit did not make, the delete fails with `409 agent_folder_not_empty` and nothing is deleted. A new soul version also rewrites `soul.md`. The database keeps all soul versions as history.
3. Reconcile. Orbit reads `agents/` when the store opens, and then every 2 seconds. It compares the names, times and sizes of the folders, `agent.json` and `soul.md`, and reads the files only when they changed. For each good folder it adds or updates the row with the same `id`. If `soul.md` differs from the newest soul, it adds a new soul version. Each change sends the usual `agents` change notice. A row that has no folder, after the marker exists, means that the owner deleted the agent. Orbit then deletes the row like `DELETE /agents/{id}`: tasks and reports keep their text and lose the link. If `agents/` cannot be read, Orbit changes nothing. If a folder cannot be tied to a row (for example a bad folder name), Orbit deletes no row in that pass.
4. Limits. At most 200 agent folders. `agent.json` has at most 64 KB. `soul.md` has at most 20 000 characters. `folderGrants` follow the same rules as the API.
5. Links. Orbit never follows a link in `agents/`. It refuses a link as the folder, as `agent.json` or as `soul.md`.

Bad files never crash Orbit and never lose data. Orbit skips the agent: the last good row stays, or the agent is not created. Orbit writes a line to the log and keeps the problem in memory. These are problems: bad JSON, a wrong `schema`, an unknown `tier`, a second CEO, a loop in `reportsTo`, a `reportsTo` slug with no good folder, a duplicate `id`, a duplicate name (case does not count), a file that is too large, a file that is not UTF-8, control characters, a missing `soul.md`, a folder name that is not a slug, a link. A fix of the file clears the problem at the next poll.

`GET /agents/problems` answers `200 {"items":[{"folder":"memory-keeper","problem":"tier must be ceo, manager or agent"}]}`. The list is empty when all files are good.

The REST API, the agent JSON and the change notices do not change.

## Preferences file (ADR-164)

The preferences of the window are one plain file: `<data dir>/preferences.json`. Before this change they lived in the browser storage of the window. The file wins over the window.

Layout:

```text
{"schema":1,"values":{"orbit:theme":"\"dark\"","orbit:sidebar":"{\"open\":true}"}}
```

Rules:

1. A key is a browser storage key. It starts with `orbit:` and has 1 to 100 characters of letters, digits and `: _ . -`.
2. A value is a string of 0 to 65 536 characters. The web keeps JSON text in it. Orbit does not read the text.
3. The file has at most 200 keys and at most 512 KB. Orbit ignores unknown top-level keys when it reads.
4. The data folder is 0700 and the file is 0600. A write is atomic: a temp file in the same folder, a sync, a rename. Orbit refuses a link as `preferences.json` and never follows it.
5. Orbit never writes a value to the log. It logs key names only.

Routes (the same sign-in and origin rules as the other routes):

- `GET /preferences` answers `200 {"values":{"orbit:theme":"\"dark\""},"revision":3}`. A missing file answers `{"values":{},"revision":0}`.
- `PUT /preferences` takes `{"values":{"orbit:theme":"\"light\"","orbit:old":null}}`. A string sets the key. `null` removes the key. Other keys stay. Orbit checks every key, every value and the limits before it writes anything. A bad input gives `400 invalid_input` that names the key, and nothing changes. An unknown body field gives `400 invalid_body`. A link as the file gives `400 preferences_link`. The answer is `200 {"revision":4}`. A write that changes nothing keeps the revision and writes no file.
- `GET /preferences/problems` answers `200 {"items":[{"problem":"preferences.json is not valid JSON of the right shape (line 1, column 2)"}]}`. The list is empty when the file is good. A problem text never holds a value.

Revision: `revision` is a counter in memory. It starts at 0 with no file, and at 1 when a good file exists at start. It rises by 1 on every change of the values: an Orbit write, or a hand edit that the poll sees. A hand edit that sets the same values does not change it.

Files win: Orbit reads the file at start and then every 2 seconds (the poll of the agent files). It compares the time and the size of the file and reads it only when they changed. A good file replaces the copy in memory. A deleted file means no values. A PUT first reads a changed file, so it merges with a hand edit and does not lose it.

A bad file (bad JSON, a schema other than 1, a bad key, a value that is too long, too many keys, too large, a link) is ignored. The last good copy stays in memory, Orbit writes one warning to the log, and `GET /preferences/problems` lists the problem. A fix of the file or the next good PUT clears it.

Events: the collection `preferences` sends `updated` (no `id`) after an Orbit write and when the poll sees a changed file. The window then reads `GET /preferences` again and compares `revision`.

## Backgrounds (ADR-169)

The owner keeps background pictures as plain files in `<data dir>/backgrounds/`. The window shows one of them behind the UI. The window can add a picture and remove a picture. A read never creates the folder. There is no table.

File rules. A file is listed only when all of these are true:

1. It is a regular file. A link or a folder is skipped.
2. Its name matches `^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$` and ends with `.jpg`, `.jpeg`, `.png` or `.webp`. The case of the extension does not matter.
3. Its size is 1 byte to 12 MB (12 582 912 bytes).

The list has at most 50 items, sorted by name. Orbit serves only these listed files.

Routes (the same sign-in and origin rules as the other routes):

- `GET /backgrounds` answers `200 {"items":[{"name":"panorama.jpg","size":1170570,"modifiedAt":1764400000000}]}`. `modifiedAt` is in ms since the epoch. A missing folder answers `{"items":[]}`.
- `GET /backgrounds/{name}` answers `200` with the file bytes. Orbit decodes the name first and then checks it against the file rules. A name that is not listed gives `404 not_found`. This includes a name with `/`, `\`, `..`, a leading dot, a NUL or a control character. Other methods give `405`.
- `POST /backgrounds?name=<suggested name>` adds a picture. The body is the raw picture. Orbit ignores the `Content-Type`. It answers `201 {"name":"holiday.jpg","size":1170570,"modifiedAt":1764400000000}`. The list shows the file at once.
- `DELETE /backgrounds/{name}` removes a picture and answers `204`. Orbit decodes the name first. It removes only a regular file that the list shows. It never follows a link. It never removes another file. An unknown name gives `404 not_found`.

Add rules:

1. The body has 1 byte to 12 MB (12 582 912 bytes). Orbit stops reading at the limit. It never keeps more than the limit plus 1 byte. A larger body gives `413 too_large`.
2. Orbit finds the format from the first bytes. It does not trust the name or the `Content-Type`. JPEG starts with `FF D8 FF`. PNG starts with `89 50 4E 47 0D 0A 1A 0A`. WebP is `RIFF`, 4 size bytes, then `WEBP`. Any other bytes, and an empty body, give `415 unsupported_type` ("Use a JPG, PNG or WebP picture.").
3. Orbit builds the stored name from `name`. A missing or empty `name` gives `picture`. Orbit keeps only the part after the last `/` or `\`. It drops NUL and control characters. It replaces each character outside `A-Z a-z 0-9 . _ space -` with `-`. It removes leading dots, spaces and dashes. It cuts the name to 60 characters. It removes a last dot part of 1 to 5 letters or digits and adds the extension of the found format: `.jpg`, `.png` or `.webp`. So `../x.png` that holds JPEG bytes becomes `x.jpg`.
4. Orbit never replaces a file. When the name exists, Orbit adds `-2`, `-3` and so on before the extension (`holiday-2.jpg`).
5. The folder holds at most 50 pictures. When it is full, the answer is `409 too_many` ("Remove a picture first.").
6. Orbit creates a missing folder with mode 0700. It never changes the mode of an existing folder. It refuses a folder that is a link.
7. The write is atomic. Orbit writes a temp file in the same folder (mode 0600) and syncs it. Then it links the temp file to the final name and removes the temp file. A link at the final name is never followed. Any failure removes the temp file and gives `500 internal`.

Headers of a served file: `Content-Type` (`image/jpeg`, `image/png` or `image/webp`), `Content-Length`, `Cache-Control: private, max-age=86400`, `ETag` (a quoted hash of the size and the modified time in ns) and `X-Content-Type-Options: nosniff`. A request with a matching `If-None-Match` gets `304` with no body.

Safety: Orbit checks the file with `symlink_metadata` and then opens it. It compares the opened file with the checked file, so a link that appears in between is refused. It reads at most 12 MB.

## Improvements (ADR-161)

Improver queues changes to agent souls and own skills. Both agent proposals and drafts made from a chat require owner approval before writing the target.
The `review` answer lists, for each agent, up to 5 tasks of the last 30 days that have a rating of 1 or 2, or a note of the owner. Each entry has `taskId`, `title`, `rating` (number or null), `note` (text or null) and `detail`.

Item:

```json
{"id":"<uuid>","kind":"soul","target":"<agent id>","targetName":"Scout","oldText":"...","newText":"...","why":"...","evidence":["task id"],"state":"applied","sourceAgent":"<agent id>|null","appliedVersion":2,"createdAt":1700000000000,"decidedAt":1700000000000}
```

`kind` is `soul` or `skill`. For `skill`, `target` is `own:<folder>` and the text is the skill body. `state` is `applied`, `proposed`, `rejected` or `reverted`. `appliedVersion` is the soul version that the apply made, else `null`. Times are epoch milliseconds. `decidedAt` is `null` while the item waits.

An edit is refused when it leaves the text unchanged, exceeds the limit (soul 20 000 characters, skill 64 KiB), or contains a control character other than newline and tab.

An optional `sourceRef` stores `threadId` and, when available, `title`, `environmentId` and `taskRunId`. Older entries may only have a text source or no recorded source.

The table keeps at most 500 rows. The oldest settled rows go first. A proposed row stays.

- `GET /improvements` gives `{"items":[...]}`, newest first, at most 100. `?state=applied|proposed|rejected|reverted` limits the list. Another state gives 400 `invalid_input`.
- `POST /improvements` takes `kind`, `target`, `text`, `expectedText`, `why`, and `sourceRef`. It returns a `201` proposed item. A stale target gives `409 changed_since`.
- `POST /improvements/{id}/approve` applies a `proposed` item when the text still equals `oldText`. It answers the item. Else 409 `changed_since`. A settled item gives 409 `not_proposed`.
- `POST /improvements/{id}/reject` sets `rejected`. A settled item gives 409 `not_proposed`.
- `POST /improvements/{id}/revert` writes `oldText` back as a new soul version, or a skill update, when the text still equals `newText`. It sets `reverted`. Else 409 `changed_since`. An item that is not `applied` gives 409 `not_applied`.

Events: the collection `improvements` (`created`, `updated`).

## Types

The types equal the TypeScript types in `web/src/orbit/api/types.ts` and `helpersTypes.ts`.

`Agent`: `id`, `name`, `role`, `status` (`idle`, `working`, `paused` or `failed`), `model` (text or null), `reportsTo` (id or null), `tier` (`ceo`, `manager` or `agent`), `department` (text of 1 to 40 characters, or null), `soulVersion`, `soul` (Markdown text, 0 to 20 000 characters), `browser`, `folderGrants` (list of text), `skillIds` (list of text), `maxRuns` (whole number from 1 to 10, default 3), `createdBy` (`owner` or `ceo`, schema 33, ADR-181). `maxRuns` is how many task runs of this agent may be active at the same time. `createdBy` is `ceo` for an agent that the CEO agent made at once. The owner can remove it with the same `DELETE` as any agent.

`SoulText`: `text`. The Markdown text of the soul. It is required when you save a soul. Trailing white space is cut.

`NewAgent`: `name`, `role`, an optional `reportsTo` (an agent id), an optional `soul` (Markdown text, default empty), an optional `tier` (default `agent`) an optional `department` (default null) and an optional `maxRuns` (1 to 10, default 3). A new agent has soul version 1 and status `idle`.

`AgentPatch`: any of `name`, `role`, `status`, `model`, `reportsTo`, `tier`, `department`, `browser`, `folderGrants`, `skillIds`, `maxRuns`. A missing field stays. A `maxRuns` outside 1 to 10 gives `400 invalid_input`. `model`, `reportsTo` and `department` take `null` to clear. An empty `department` also clears it. One patch can set `reportsTo`, `tier` and `department` together. The patch is atomic: if one field is refused, no field changes. `tier` and `department` are labels. The store does not tie them to `reportsTo`.
- `status` takes `idle` or `paused` only. `paused` pauses the agent. `idle` ends a pause and does nothing for another status. Only an agent run sets `working` and `failed` (later milestone).
- `soul` is not a field here. Use `POST /agents/{id}/souls`.

`SoulVersion`: `version`, `text`, `savedAt` (epoch milliseconds). Versions only grow. An old version never changes. The soul in `Agent` is the newest version.

`Usage`: `tokensToday` (0 until a model runs), `tasksDoneToday` (done tasks of this agent in the last 24 hours), `openJobs` (tasks that are not `done` or `failed`).

`Task`: `id`, `title`, `detail`, `agentId` (id or null), `state`, `labels` (list of text), `planId` (kept for old rows; no new task has it, always null for new tasks), `rating` (1 to 5 or null), `ratingNote` (text of 1 to 500 characters, or null), `parentId` (the id of the task that made this one, else null), `createdAt`, `updatedAt`.

`NewTask`: `title`, and optional `detail`, `agentId` (id or null), `labels` and `parentId` (id or null). A `parentId` must name a task that exists, else `400 invalid_input` (the message names `parentId`). A chain of parents may hold at most 10 tasks, the new task included. When a parent is deleted, its children stay and their `parentId` becomes null. No route changes `parentId` later.

A task with the label `from-chat` is made by an agent in a chat, through the helper socket command `agent` (ADR-082). No HTTP route makes it. It is a normal task: the Board shows it, and the owner can move or delete it.

`TaskPatch`: any of `title`, `detail`, `agentId`, `state`, `labels`, `rating`, `ratingNote`. `agentId`, `rating` and `ratingNote` take `null` to clear. A blank `ratingNote` clears it. A `ratingNote` has at most 500 characters. It may hold new lines and tabs, but no other control characters. A note without a rating is allowed. A `rating` of `null` does not clear the note.

`TaskDetail`: `taskId`, `report` (null: the service keeps no report), `events` (list), `checkpoints` (empty: the service keeps none). The window shows the final answer of the latest run as the report, and the files that the run changed as its checkpoints (ADR-087). An event has `id`, `at`, `kind` (`log`, `note` or `state`) and `text`. The log is oldest first.

### Workspace

`GET /workspace/{projectId}` reads the folder of a project (ADR-089). The folder comes from the sidecar project list by id: the client never sends a path. The answer is `{projectId, tree, changes, branch, ahead, log}`. Nothing is written.
- `tree`: folders first, then files, each by name. At most 400 entries and 4 levels. A link is never followed. Orbit skips `.git`, `node_modules`, `target`, `.next`, `dist` and `.venv`. A node is `{name, path, kind, children?, preview?}`. `preview` is the first 600 bytes of a text file of at most 64 KiB. A file that may hold a secret (`.env`, `.npmrc`, `id_rsa`, `*.pem`, `*.key` and similar) shows no preview.
- `changes`: from `git status` (at most 30 files). A change is `{path, status (modified, added or deleted), additions, deletions, hunks}`. A hunk is `{id, header, lines: [{kind (add, del or ctx), text, oldNo, newNo}]}`, at most 200 lines. A new file shows its text as added lines. A secret file has no hunks. Git runs with `--no-ext-diff` and `--no-textconv`.
- `branch`, `ahead` (commits ahead of the upstream, 0 without one) and `log` (the last 20 commits: `{hash, subject, author, at}`).
- Git runs as for git activity: read only, clean environment, 5 seconds. Without git, `changes`, `branch` and `log` are empty.
- There is no terminal, no commit and no browser. The web client rejects `commit` with `not_available` without a request.

### Git activity

`GET /dashboard/git` answers `{"branches": [...], "commits14": [14 numbers, oldest first], "commits84": [84 numbers, oldest first], "commits365": [365 numbers, oldest first], "lastDay": "YYYY-MM-DD"}` (ADR-088). `tz_offset_min` sets the day boundary, as for the stats. The proxy keeps the answer in a cache for each project list and time zone. An answer under 60 seconds old comes from the cache and runs no git. An answer from 60 seconds to 1 hour old also comes from the cache at once, and one background refresh starts. A refresh that fails keeps the old answer. An answer from a past day counts as old. The age labels are made again for each request.
- Orbit reads the folder of each project that the sidecar lists (at most 20). It runs `git for-each-ref` and `git log` there: both read only and neither runs a hook. Git gets `PATH`, `HOME` and `LANG`, no prompt, no optional lock, and 5 seconds. A folder that is not a git folder is skipped.
- `branches`: local branches whose last commit is from the last 14 days, at most 5 for each project and 20 in all, newest first. A branch has `id`, `project`, `branch`, `agent` (the author of the last commit), `pushed` (it follows a remote branch and is not ahead) and `lastCommit` (the subject, then its age).
- `commits365`: the commits of all refs of all projects for each of the last 365 days (at most 10,000 commits read for each project). `commits84` and `commits14` retain the shorter windows for older clients.
- If the project list of the sidecar fails, the answer is empty. Home does not fail because of git.

### Memory

`MemoryItem`: `id`, `kind` (`fact`, `episode` or `note`), `text`, `source`, `createdAt`. `source` tells where Orbit learned the item: a chat title (`Chat: Menu redesign`) or `you told me`.

`NewMemoryItem`: `text`, and optional `kind` (`fact` or `note`, default `fact`) and `source` (default `you told me`). An episode comes only from `POST /memory/chats`.

`MemoryStatus`: `lastIndexedAt`, `indexing`, `keptChats` (the number of episodes).
- `lastIndexedAt` is the time of the last finished sync of any source that is on. It is null when no sync has finished.
- `indexing` is true while a sync of a source that is on runs.

`MemorySuggestion`: `id`, `text`, `source`, `createdAt` and optional `sourceRef`. Orbit checks agent suggestions for secrets, repeats, forgotten facts and capacity.
- Accept makes a fact with the suggestion text and source, including `sourceRef`. A second accept or deny gives `409 already_decided`.
- Undo opens the suggestion again. If an accept made a fact, undo forgets that fact. Undo on an open suggestion does nothing.
- A denied suggestion stays in the file, so the writer can skip the same text.

### Brain

`NoteInput`: `title` and `body`. Both are required. The body can be empty.

`BrainNode`: `id`, `kind` (`note`, `fact` or `source`), `title`, `body`, `updatedAt`. A note is a node that the person wrote. Each kept fact is also a node. Its title is the first 60 characters of the text.
- A node of kind `source` is a document: a file that Orbit read from a source folder. It has three more fields. `sourceId` is the source. `path` is the path of the file inside the folder, with `/`. `snippet` is only in a search answer: the text around the match.
- The `body` of a document node is an excerpt of 400 characters. The store keeps the full text (up to 50 000 characters) for search.
- A source has no node of its own. Only its documents are nodes.

`BrainEdge`: `from` (node id), `to` (node id or null), `targetTitle`, `resolved`. An edge comes from each `[[Title]]` in the body of a note or a fact. The match ignores case. If two nodes have the same title, the oldest note wins. A link to no node has `to: null` and `resolved: false`.

`BrainSource`: `id`, `path`, `enabled`, `includeDocuments`, `status` (`idle`, `synced`, `syncing`, `failed` or `missing`), `noteCount`, `lastSyncAt`, `skippedCount`, `errorCode`.
- `enabled` is the consent to read the folder. It starts `false`. Orbit reads a folder only while `enabled` is true.
- `noteCount` is the number of documents that Orbit keeps from the folder.
- `skippedCount` is the number of files of the last sync that Orbit did not read: unreadable, above 1 MiB, or not UTF-8 text.
- `errorCode` is null, or the reason that the last sync did not run or stopped. It is a code, never a path. The codes are `path_not_found`, `path_not_accessible`, `path_too_broad` and `internal`.
- `SourcePatch`: any of `enabled` and `includeDocuments`. `includeDocuments` is stored and returned. Orbit does not use it yet.
- Turn `enabled` on: the first sync starts at once, on its own thread. The answer shows `status: syncing`.
- Turn `enabled` off: a running sync stops. Orbit deletes every document, link and search entry of the source (a real delete, see Forget). The source goes to `status: idle`, `noteCount: 0`, `lastSyncAt: null`, `skippedCount: 0`, `errorCode: null`.
- A path starts with `/` or `~/`. `~` means the home folder. The folder must exist now. The stored path is the real path: links and `..` are resolved. A second source with the same real path gives `409 source_exists`.
- `POST /brain/sources/{id}/sync` starts a sync and answers at once. A source that is off gives `409 source_disabled`. A sync that already runs is not started twice. The answer is the source with `status: syncing`, or `missing` or `failed` with an `errorCode` when the folder is gone or refused. The end of the sync comes as `brain` and `memory` changes. A client can also read `GET /brain/graph` until `status` is not `syncing`.
- A sync reads `.md`, `.markdown` and `.txt` files. It does not follow links. It skips names that start with `.`, and the folders `node_modules` and `target`. It reads at most 5 000 files, 12 folder levels deep and 1 MiB per file. It keeps at most 50 000 characters of each file.
- A sync reads only. It never writes, renames or touches a file in the folder. A file that did not change is not read again. A file that is gone is deleted from the store.
- A link in a document makes an edge: `[[Title]]` goes to the first node with that title or that file name. A Markdown link to a local `.md` file goes to the document at that path in the same source.
- A start of Orbit does not sync. A sync that a quit stopped shows `synced` or `idle`, not `syncing`.

Search covers notes and the documents of sources that are on. It does not cover kept facts. Notes come first, then documents, at most 50 in all. A document in the answer has `snippet`. Each word of the query matches the start of a word in the title or body, and a note must match every word. An empty query answers every note. Only letters and digits count in a query. The query goes in the body of a `POST`, so it never appears in a URL.

### Automations

The store keeps definitions and run records. **No scheduler and no runner exist in this build.** Nothing starts a workflow or a routine. The API does not pretend that anything does.
- `lastRunAt` and `lastResult` come from run records. No record exists, so both are `null`.
- A routine has `nextRunAt`. It is always `null`. The API makes no claim about the next run. A page can show a time that it computes from the schedule, if the page says that it is only a preview.
- `POST /workflows/{id}/run` gives `503 runner_unavailable`. It checks the id first. It never simulates a run and never writes a record.
- `GET /automations/runner` says `{"available": false}`. A page uses it to show that nothing starts the automations.
- No route writes a run record. A runner of a later milestone writes them through the store crate.

`Workflow`: `id`, `name`, `enabled`, `trigger`, `steps` (list), `layout` (object), `lastRunAt` (time or null).
- `trigger` is `{"kind":"manual"}`, `{"kind":"schedule","every":TEXT}` or `{"kind":"event","name":TEXT}`.
- `every` is the one text that the schedule picker writes (ADR-013), for example `Every Mon, Wed at 08:00 (Asia/Tokyo)`. A 5-field cron string is also allowed. The store keeps the text as written. It checks only the length (1 to 200 characters) and the characters: ASCII letters and digits, the space, and `, : / _ - * ( ) + . ?`. It does not parse the text.
- `name` in an event trigger has 1 to 100 characters: ASCII letters, digits and `. _ : / -`.
- A step is `{"id","agentId","prompt"}` and may have `"dependsOn"`: a list of step ids that must finish first (ADR-114). With no `dependsOn`, a step waits for the step before it. An empty list means "start at once". The store refuses a step that waits for itself, for a step that is not in the workflow, or for steps in a circle (`400 invalid`, field `steps.dependsOn`). Steps that run at the same time (no path between them) must use agents without folder access (an empty `folderGrants` list), because an agent with a folder grant can edit files; a step with no agent passes (rule A of ADR-114). The id is the node id on the canvas (`s1`, `s2`, ...): 1 to 40 characters, ASCII letters, digits, `_` and `-`. It is not `trigger`. Step ids are different. `agentId` is an agent id, or `""` when no agent is chosen yet. A deleted agent also gives `""`. The `prompt` has 0 to 20 000 characters. A workflow has at most 8 steps.
- `layout` has one position `{"x","y"}` for each node. A node is `trigger` or a step id. A position is a number from -100 000 to 100 000. A key that names no node gives `400 invalid_input`.

`NewWorkflow`: `name`, `trigger`, and optional `steps` and `layout`. Without `layout`, the trigger is at 0, 0 and the canvas places the steps.

`WorkflowPatch`: any of `name`, `enabled`, `trigger`, `steps`, `layout`. A missing field stays. `steps` and `layout` replace the whole list. New `steps` without a new `layout` keep the position of each node that remains and drop the others. `lastRunAt` is not a field here.

`RunRecord`: `id`, `workflowId`, `startedAt`, `durationMs`, `result` (`ok`, `failed` or `skipped`). A workflow keeps its last 200 records. A history answers the last 20.

`Routine`: `id`, `name`, `schedule` (text, same rules as `every`), `agentId` (id or null), `prompt`, `paused`, `lastRunAt`, `lastResult`, `nextRunAt` (always null).

`NewRoutine`: `name`, `schedule`, `prompt` (not empty, at most 20 000 characters) and optional `agentId`. A new routine is not paused.

`RoutinePatch`: any of `name`, `schedule`, `agentId` (`null` clears it), `prompt`, `paused`.

A workflow or a routine that names an agent keeps its data when the agent is deleted. It loses the link.

### Projects

The sidecar owns a project: its name, folder, archive state and chats. `GET /projects` asks the sidecar (`GET /api/projects`) with the sign-in of the window. A change goes to the sidecar (`POST /api/projects/mutate`). Orbit opens no file of the sidecar and keeps no copy of a project.

`Project`: `id` (the id that the sidecar made, not a UUID rule), `name`, `path`, `branch`, `threadCount`, `model`, `lastOpenedAt`, `archived`, `sources` (list of text), `remoteUrl` (text or null).
- `path` is the folder of the project. A new project stores the real path of the folder (links and `..` are resolved).
- `branch` comes from `<path>/.git/HEAD` only. It is null when the folder has no `.git` folder, when `.git` is a file (a worktree), or when the file has an unknown form. A detached head gives the first 7 characters of the commit.
- `threadCount` and `lastOpenedAt` are always null. The project list of the sidecar does not hold them. A page shows "not counted yet". The API does not guess.
- `model` is the model name of the default model of the project, or null.
- `sources` and `remoteUrl` are Orbit's own notes. The store keeps them (schema 5). Orbit reads no source folder for a project. The notes are text only.

`NewProject`: `name` (1 to 200 characters, one line) and `path`. The folder must exist, must be a folder and must not be too broad (the rule of a brain source, with the same `path_*` codes). A second project with the same real folder gives `409 project_exists`.

`ProjectPatch`: any of `name`, `archived`, `sources`, `remoteUrl` (`null` clears it). Another field gives `400 invalid_body`.
- `name` and `archived` go to the sidecar. `sources` and `remoteUrl` go to the store.
- `sources`: at most 20 folders, all different. Each starts with `/` or `~/` and has no `..`. Orbit checks the text only.
- `remoteUrl`: `http(s)://`, `ssh://` or `git@host:path`, at most 1 024 characters, no space, no password in the address. Orbit does not clone or fetch from it.
- Orbit checks every value before it calls the sidecar. A refused value changes nothing in its own call. A call with `name` and `sources` can change the name and then refuse the sources.

Delete does not force. The sidecar refuses a project that still has chats, so the answer is `409 project_refused`. The owner archives the project instead. A delete that works also drops the notes of Orbit for this project (a real delete).
Changes of the sidecar that this API did not make (for example a project that the owner adds in the chat window) send no notice. A page reads the list again when it opens and when the event stream sends `ready`.

### Skills

A skill is a folder `<name>/SKILL.md` on disk. The file owns the skill. `GET /skills` reads these places and no other place:
- the home skill folder: `<home>/.claude/skills`. The folder itself can be a link. A dotfile tool often makes one.
- the skill folder of each project that the sidecar lists: `<project path>/.claude/skills`. Here `.claude` and `skills` must be real folders, not links. An archived project counts. If the sidecar does not answer, only the home folder is read.

These are the places where the sidecar looks (`ClaudeSkills.ts`). Orbit reads fewer things: no plugin folder, no settings file, no `CLAUDE_CONFIG_DIR`.

Rules of the reader:
- It never writes, renames or touches a file.
- It follows no link inside a root. A link to a folder, and a `SKILL.md` that is a link, are skipped.
- A folder name has 1 to 64 characters: ASCII letters and digits first, then letters, digits, `.`, `_` and `-`. Another name is skipped.
- It reads at most 64 KiB of UTF-8 text from `SKILL.md`. A larger file or a file that is not text is skipped.
- It reads at most 200 folders in each root, sorted by name. A skill whose id has more than 128 characters is skipped.
- Orbit does not log skill text or skill paths.

`Skill`: `id`, `name`, `description`, `body`, `agentIds`, `source` (`own`, or `hub` for a skill that came from the hub), `backup` (text or null), `readOnly` (`true` for a file outside Orbit), `createdBy` (`ceo` for an own skill that the CEO agent made at once, else `owner`; ADR-181). A skill of the CEO has a `CEO.json` file in its folder. The owner deletes it like any own skill.
- `id` is `own:<folder>` for a skill that Orbit keeps in `<data dir>/skills`, `user:<folder>` for the home folder and `project:<project id>:<folder>` for a project. The id stays the same while the folder keeps its name. The list shows own skills first.
- `name` and `description` come from the front matter of the file (`name:` and `description:` on one line). A missing `name` gives the folder name. A `description` that is a block (`>` or `|`) or is missing gives an empty text.
- `body` is the whole file for `user:` and `project:` skills. For an own skill it is the text after the front matter.
- `agentIds` are the agents that name this skill in `skillIds`. This is Orbit's own data (schema 1). Nothing copies it.
- A change of `skillIds` of an agent sends `skills` `updated` without an id.

Orbit writes only in its own folder. It never writes in `~/.claude/skills` or in a project. The folder name is the name in lower case, with `-` between words (at most 64 characters). A change of the name does not rename the folder. Files are private (0600) and a write goes through a temp file and a rename. A link is never followed. The skill file is at most 64 KiB. A skill whose id leaves the folder (`own:..`, `own:a/b`) gives `404`. Each write sends `skills` `created`, `updated` or `deleted` with the id.

### Hub

The owner names one GitHub repo (`owner/repo`). The repo holds skills as folders `<name>/SKILL.md`, at the root or inside a root folder `skills` (ADR-090). No other host is allowed.

`HubSkill`: `id` (the folder name), `name`, `description`, `author` (the repo owner), `preview`, `installed`, `updateAvailable`, `pending` (always false: the page previews and approves in one flow), `version`, `handEdited`, `flags`.

- `name` and `description` come from the front matter of `SKILL.md`. A missing `name` gives the folder name.
- `version` is the first 7 hex digits of the FNV-1a 64 bit hash of the text of `SKILL.md`.
- `preview` starts with the sentence "Only SKILL.md is installed; other files in the folder are not." Then it holds the first 2000 characters of the file.
- `updateAvailable` is true when the hash of the repo text differs from the hash that Orbit stored at the install.
- `handEdited` is true when the installed file no longer matches the stored hash.
- `flags` are `{kind, text}`. Orbit finds them from the text of the file. The page shows them before the owner approves. `shell`: a fenced `sh`, `bash`, `zsh` or `shell` block, or `sudo`, `rm -rf`, `| sh`, `| bash`. `network`: `http://`, `https://`, `curl` or `wget`. `writes-files`: `write to`, `overwrite`, `> ~/` or `tee `. `name-clash`: an own skill or a skill in `~/.claude/skills` or a project has the same name (lower case).

How Orbit reads the repo:
- Outbound hosts are fixed in the code: `api.github.com` (the folder list) and `raw.githubusercontent.com` (the file text). The connection is HTTPS only.
- The proxy has no TLS client. It runs the system `curl` with no shell, a clean environment (`PATH`, `HOME`), no input, a size limit (256 KiB), a time limit (10 seconds) and no redirect.
- Orbit builds an address only from a checked repo name and a checked folder name (at most 60 characters).
- Orbit keeps the list for 10 minutes. It reads at most 60 folders, 6 at a time. A folder without a readable `SKILL.md` (at most 64 KiB) is left out.
- A failed read gives `502 hub_unreachable`. The message is written by Orbit. Nothing from the server is copied into an answer, an error or a log.

How Orbit installs:
- An install happens only on the explicit `install` call. Orbit fetches `SKILL.md` again and writes it as an own skill (ADR-083) in `<data dir>/skills/hub-<folder>`. It writes `HUB.json` next to it: `{"repo","folder","version","hash"}`. Only `SKILL.md` is installed.
- At most 30 hub skills are installed. The folder must not exist. Files are private (0600), folders too (0700), writes are atomic, and a link is never followed.
- `GET /skills` lists an installed hub skill with `source` `hub`.
- `update` replaces the text and keeps the old text as `SKILL.backup.md`. `uninstall` removes the folder and takes the id out of the `skillIds` of each agent.
- Orbit never runs anything that it downloads.

Each install, update and uninstall sends `skills` `created`, `updated` or `deleted` with the id `own:hub-<folder>`. The hub has no collection of its own.

### Plugins

A plugin is an MCP server that the owner added. Orbit is the only owner of this data. The store keeps it (schema 5, test result in schema 17). Orbit can probe stdio and HTTP servers. The sidecar attaches eligible servers to supporting provider sessions. A probe does not prove a tool ran in a session.
- `status` is `off` when the plugin is off, `untested` when it is on and no test ran, `ready` or `failed` after a test.
- `detail` is null for an off plugin. Before a test it says "Not tested yet. Mark the plugin as trusted, then press Test connection." After a test it holds text that Orbit wrote, for example "Ready. The server has 2 tools." or "The command could not start. Check the path and the name." It never holds text from the server.
- `tools` holds the tool names of the last test (at most 200, each at most 128 characters). It is empty before a test.
- `POST /plugins/{id}/test` requires an enabled, trusted plugin. Orbit sends `initialize`, `notifications/initialized` and `tools/list`. The test ends after 20 seconds. A server failure still gives `200` with status `failed`. Orbit saves the result and sends `plugins` `updated`.
- For commands, Orbit splits the command line into words and starts it directly without a shell. The server gets only `PATH`, `HOME`, `LANG` and `TMPDIR`, the temp folder as its working folder, and no log. Orbit stops the command after discovery.
- The embedded Mac app uses browser OAuth and macOS Keychain for `https://app.viralexplainers.com/mcp` and `https://connect.composio.dev/mcp`. The account service checks the enabled, trusted source before sending credentials to that exact URL. The probe returns tool names or a fixed error. Sign in again when the access token expires.
- Other HTTP probes send no login credentials and do not follow redirects. On HTTP errors, `detail` includes the remote status code and Orbit's guidance. For example, 401 requires authentication and 404 during initialization indicates a missing endpoint. Response bodies and authentication headers stay out of the error message.
- `GET /plugins/status` says `{"available": true}`.

`Plugin`: `id`, `kind` (`mcp`), `name`, `source`, `enabled`, `trusted`, `status`, `detail`, `tools`, `agentIds`.
- `source` is the command line of the server, or its http(s) address.
- `agentIds` are the agents that may use the server. Deleting an agent removes it from this list and sends `plugins` `updated` without an id.

`NewPlugin`: `kind`, `name`, `source`. Only `mcp` can be added. `skill-pack` gives `400 invalid_input`. `name` has 1 to 60 characters and is unique, ignoring case (`409 plugin_exists`). A new plugin is off and not trusted.

`PluginPatch`: any of `enabled`, `trusted`, `agentIds` (all different, at most 50, each an agent). Another field gives `400 invalid_body`. `name` and `source` do not change.

**No env value is stored or returned.** The plugin has no env field, and a body with an `env` field gives `400 invalid_body` without the value. The page drops env values when it imports a JSON config. The store also refuses a `source` that looks like it holds a secret:
- a command line that starts with an env assignment (`KEY=value command`),
- an address with a user, a password, a query or a fragment.
An error names the field and never repeats the value. The check cannot see a secret inside an argument (`--token abc`). The owner must not type one there.
Limits: `source` has 1 to 1 024 characters on one line. At most 100 plugins.

### Apps

An app is one HTML page that an agent writes (ADR-076). The window runs it in a locked web view: no network, no files, no other app's data. The store keeps the page and the notes of the app (schema 15). These routes only store and read. The host checks a page and asks the owner before it changes anything.

`App`: `id`, `name`, `description`, `kind`, `canAsk`, `version`, `createdAt`, `updatedAt`. Times are epoch milliseconds. `GET /apps/{id}` adds `html`.
- `id` is a lower-case slug of the name. A taken id gets `-2`, `-3`.
- `NewApp`: `name` (1 to 40 characters), `description` (1 to 200), `html`, `kind` (default `html`), `canAsk` (default false). `AppUpdate` has the same fields except `kind`, and `canAsk` is required.
- `kind` (schema 32, ADR-177) says what the text in `html` is. It is set at creation and does not change. The field keeps the name `html` for every kind.
  - `html`: a page. The window runs it in the locked web view, and the check above applies.
  - `markdown`: a document. The window shows it and never runs it or parses raw HTML in it. The check refuses only empty text and text over the size limit (`400 html`).
  - `svg`: a picture. The window shows it as an image. The text must start with `<svg`. A script, an event attribute such as `onload=`, `foreignObject`, `iframe`, `embed`, `object`, `javascript:`, `@import`, `url(` with an address, or an external address in `src` or `href` gives `400 app_reaches_outside`.
  - An update, a restore and a version are checked as the kind of the app.
- `canAsk` says that the page may ask Orbit a question. It is false until the owner allows it.

Limits: 30 apps (`409 too_many_apps`). A page is at most 200 KB. An app keeps at most 64 notes (`409 too_many_notes`). A key has 1 to 100 characters. A value has at most 16 KB. All notes of an app have at most 256 KB (`409 notes_too_big`).

A page that reaches outside itself gives `400 app_reaches_outside`: an external address in `src`, `href` or `data`, `fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, `importScripts`, `EventSource`, `@import`, a form action or a refresh redirect. The check is best effort. The web view is the wall.

**Versions (schema 31, ADR-151).** An app is an artifact. Every create and every update keeps a version in `app_versions`. The store keeps the last 20 versions of each app. The oldest go in the same transaction. `App.version` is the current number and only grows.
- `AppVersion`: `version`, `name`, `description`, `kind`, `canAsk`, `savedAt` (epoch milliseconds), `source` (`agent`, `restore` or `owner`), `current` (true for the current version). `GET /apps/{id}/versions/{n}` returns the same fields without `current`, plus `html`.
- A create or an update through the helper socket has source `agent`. A create or an update through the routes above has source `owner`.
- A restore copies the name, description, `canAsk` and page of version `n` into the app as a new version with source `restore`. The number is the current number plus one. The page check runs again. A bad page gives `400 app_reaches_outside` and nothing changes.
- A restore sends `apps` `updated`.
- The migration gives each app one version for its current number (source `agent`).

**Agent changes.** An agent creates and updates an app through the helper socket (`app` command, `PROTOCOL.md`). The change applies at once, with the same page check and limits as the routes. A refused page changes nothing. The owner can go back to an older version. A remove is still a proposal.

**Proposals.** An agent can only propose a remove through the helper socket. The owner approves or rejects it on the Apps page. A create or update proposal from before schema 31 stays in the store and the owner can still approve it. The store keeps the proposal (schema 16) and nothing else changes. No HTTP route makes a proposal.
- `AppProposal`: `id`, `action` (`create`, `update`, `remove`), `appId` (null for a create), `appName` (the name of that app now), `name`, `description`, `canAsk`, `createdAt`. The page is only in `GET /app-proposals/{id}`.
- A new proposal for the same app replaces the old one. At most 10 proposals wait (`409 too_many_proposals`).
- The page is checked when the proposal is made, so the agent learns of a bad page at once.
- A proposal sends `apps` `created`. An approve or a reject sends `apps` `deleted` with the id of the proposal, and the change itself sends its own notice.
- Deleting an app deletes its waiting proposals.

**Agent proposals.** The helper socket accepts the `agent` command with op `propose`. The Agents page lets the owner approve or reject the proposal. A manager proposal can include a worker that reports to the new manager. One approval creates both. The hub can create an individual agent immediately when the sidecar grants CEO authority and the store permits it.
- A proposal has a name, a role, a soul text, a tier (`manager` or `agent`, never `ceo`), an optional department and an optional manager (`reportsTo`, an agent id). It has no model, no browser flag, no folders and no skills.
- The socket fields are `name`, `role`, `soul` (Markdown text), `tier` (`manager` or `agent`), `department` and `reports_to` (an agent name or id). The answer is `{"ok":true,"cmd":"agent","proposal":{"id","name","role","tier","department","soul","reportsTo","createdAt"}}`.
- A name that an agent or a waiting proposal has is refused (`409 name_taken`). The manager must exist. At most 5 proposals wait (`409 too_many_proposals`).
- Approve checks the name and the manager again. The agent and the link are made in one transaction.
- A proposal sends `agents` `created`. An approve sends `agents` `created` for the agent and `deleted` for the proposal id. A reject sends `agents` `deleted` with the proposal id.

A change sends `apps` `created`, `updated` or `deleted` with the id. A note change sends nothing.

### Home

The Home page shows only what Orbit really knows. Each count is made from the same data as its page. The store keeps no copy. The only thing that the dashboard keeps is the key of a dismissed notice (schema 6). See ADR-028.

`DashboardStats` (`GET /dashboard/stats`):
- `agents`.
- `tasks`: `queued`, `running`, `needsYou`, `held`, `done`, `failed`, `doneToday` (done in the last 24 hours), `failedWeek` (failed in the last 7 days). The Rust core has no time zone data, so "today" is the last 24 hours (ADR-023).
- `plansWaiting` (always 0: plans are removed, the field stays for old clients), `repliesWaiting` (reply drafts that are `proposed`).
- `needsYou` counts tasks in `needs-you` or `failed` plus `repliesWaiting`. The count, the list and dashboard failure notices exclude tasks labeled `from-chat`. Board totals still include these tasks. The list `GET /dashboard/needs-you` has at most 20 items. Home shows pending chat approvals and questions separately.
- `automations`: `workflows`, `workflowsOn`, `routines`, `routinesActive` (routines that are not paused).
- `memory`: `facts`, `episodes`, `notes`, `suggestionsOpen`.
- `runner`: `{"available": false}`. It is the same answer as `GET /automations/runner`.
- `usage`: **`null`** only when the usage observer does not run (no store, or a build without the observer). Then the page says `Usage: not connected yet`. Otherwise it is an object, in tokens (see Usage). Orbit sends no money number, because it has no price table. The object has `newTokensToday`, `cachedTokensToday`, `newTokensWeek`, `cachedTokensWeek`, `cacheHitRate` (cache reads divided by input, a number from 0 to 1, or `null` when no input was counted), `days` (seven entries, oldest first: `day`, `freshInputTokens`, `cachedInputTokens`, `outputTokens`, `runs`), `tokenMix` (three parts: `Fresh input`, `Cached input`, `Output`), `recorded` (`false` until the first turn is kept) and `preview` (always `false`: only the mock sets it to `true`). **New tokens** are fresh input plus output. **Cached tokens** are cache reads. The two numbers do not overlap, and the page never adds them into one headline number (ADR-032). `newTokensToday`, `cachedTokensToday` and the days follow `tz_offset_min`.

`NeedsYouItem` (`GET /dashboard/needs-you`): `id` (the id of the task or draft), `kind` (`approval` for a task in the Needs you lane, `failed` for a failed task, `reply` for a draft that waits), `title`, `detail` (a fixed sentence), `ageLabel` (`now`, `5 min`, `3 h` or `2 d`).

`Brief` (`GET /dashboard/brief`): `generatedAt` and `lines` (a list of short sentences). **Rust makes the lines from the counts with fixed templates. No model writes them.** The templates:
- `Nothing needs you now.`, `1 item needs you.` or `N items need you.`
- `Tasks: Q queued, R running, D done in the last 24 hours.`
- `Automations: N flows (E on), M routines (A active).`
- `The scheduler does not run yet. Nothing starts your automations.` (only when the runner is off and something is on)
- `Memory: N facts, N notes, N kept chats.`
- `Usage: not connected yet.` (only while the usage observer does not run)
- `No usage recorded yet.` (the observer runs and no turn is kept)
- `Usage: N new tokens and M cached tokens in the last 24 hours.` (the observer runs and a turn is kept)

`Notice`: `id`, `text`, `numbers`, `suggestedFix`, `dismissed` (always `false` in a list). **A notice is a real condition of the data, found again on every read.** There is no demo notice. The id is a stable key: a kind and a subject. A change in the condition gives another key.

| Id | When | Text |
| --- | --- | --- |
| `runner-off` | The runner is off and at least one flow is on or one routine is active. | `The scheduler does not run yet.` |
| `tasks-failed:N` | N tasks are `failed`. | `N tasks failed.` |
| `source:{sourceId}:{status}:{code}` | A source folder that is on has the status `failed` or `missing`. | `Memory folder PATH is unreadable (path_not_accessible).` or `Memory folder PATH is missing.` |

Dismiss (`POST /dashboard/notices/{id}/dismiss`) keeps the key. The same condition stays quiet. Another count or another folder problem has another key and shows. When the condition is gone, the next read of the notices forgets the key, so a condition that comes back shows again. A dismiss of an id that is not a current notice gives `404`. The change stream sends `dashboard` `updated` with the id.

The change stream has no notice for "the dashboard changed". The page loads again after a change in any area that a number comes from: `dashboard`, `agents`, `tasks`, `workflows`, `routines`, `memory`, `brain` and `replies`.

### Usage

Orbit counts its own token use (M2, ADR-030). The proxy sits in the middle of the sidecar WebSocket and already relays every frame. The **usage observer** looks at each text frame that comes from the sidecar and keeps only counts. It writes them to the table `usage_events` (schema 7).

What the observer reads. The sidecar sends the event `provider-turn.updated` inside the stream of `orchestration.subscribeThread`: `{"_tag":"Chunk","requestId":"..","values":[{"kind":"event","event":{"type":"provider-turn.updated","threadId","driver","occurredAt","payload":{"id","providerThreadId","status","model","turnTokenUsage":{"inputTokens","outputTokens","cachedInputTokens","cacheCreationTokens"}}}}]}`. The observer reads only these fields. It never reads a prompt, an answer, a path or a tool argument. No part of the code has a place to put them.

Rules of the observer:
- **It never changes a frame.** It does not alter, delay, drop or reorder a frame. The relay hands the observer a reference to the text with a non-blocking `try_send`. A full queue or a frame larger than 4 194 304 bytes is not observed, and `droppedFrames` goes up by one. A slow store cannot slow the relay.
- A turn counts once, when its status is `completed`, `failed`, `cancelled` or `interrupted`. `ok` is `true` only for `completed`. A turn that is still running, a turn without counts and a turn that ran a local command are skipped.
- `inputTokens` includes the cache numbers (the sidecar contract says so). **Fresh input** is `inputTokens - cacheReadTokens` of each row, at least 0 (ADR-032). A cache write stays inside fresh input, because the provider bills it like input. **Cached input** is `cacheReadTokens`. `totalTokens` is fresh + cached + output, so nothing is counted twice. **New tokens** (the headline on Home) are fresh + output.
- The provider is the `driver` of the event. If the event has none, it is the driver that an earlier `provider-thread.updated` event gave for the provider thread, then `providerInstanceId`, then `unknown`. The model is `payload.model`, then the first of `turnTokenUsage.models`, then `unknown`.
- A frame that looks like usage and does not parse, or an item with a wrong field, adds one to `parseFailures`. It is never fatal. Nothing is logged but a code.
- A frame that the sidecar splits in parts (each part but the last starts with U+001E) is joined first.
- Counting starts when the proxy starts. Orbit does not read old turns from a snapshot. A turn that ended while the proxy did not run is not counted.
- The rows keep counts only. `thread_id` and `turn_id` are opaque ids of the sidecar. No route returns them.

One row for each (thread, turn). A replay or a reconnect does not count twice. The same turn again with a larger total replaces the numbers: the store keeps the latest. A smaller total is a stale replay and is ignored. `at` stays the first time Orbit saw the turn end.

Retention: the store deletes rows older than 400 days when it opens and once a day.

`GET /usage/summary?range=today|7d|30d&tz_offset_min=N`
- `range` is optional. The default is `7d`. Another value gives `400 invalid_query`.
- `tz_offset_min` is the owner's offset from UTC in minutes (Japan is `540`). It is optional. The default is `0`. A value that is not a whole number from -840 to 840 gives `400 invalid_query`. The Rust core has no time zone data, so it buckets days with this number. A day runs from midnight to midnight at that offset. `today` is the current day. `7d` and `30d` end today and hold 7 and 30 days.
- Another query parameter gives `400 invalid_query`.
- Answer: `range`, `tzOffsetMin`, `from` and `to` (ISO times, the first instant of the first day and the end of today), `totals`, `byProvider` (biggest first, with `provider`), `byModel` (biggest first, with `provider` and `model`), `days` (one entry for each day of the range, oldest first, with `day` as `YYYY-MM-DD`; a day with no use has zeros) and `retentionDays` (400).
- Each of `totals`, `byProvider`, `byModel` and `days` has `events`, `failed`, `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `freshInputTokens` and `totalTokens`. `failed` counts the turns that did not end well.
- No cost. A price table is a later decision.

`GET /usage/status`: `available` (the store is open), `observing` (the observer runs), `droppedFrames`, `parseFailures`, `writeFailures` (store writes that failed) and `since` (when the observer started, or `null` when it does not run).

`GET /dashboard/stats` takes the same optional `tz_offset_min` for `usage.newTokensToday`, `usage.cachedTokensToday` and `usage.days`. The web client sends the offset of the window.

### Computer control

Computer control (ADR-036–038, ADR-044, ADR-046) is off by default. With the native stage-3 helper, an approved `look` reads real accessible window text; all other native actions are refused (`READ_ONLY`). Without an installed helper, `look` uses the fake Notes window and actions remain dry runs. No native input is available in either backend. Actual window text can reach the agent/provider only after native session/scope approval; screenshots are not exposed to the agent.

**Settings.** `{"enabled","maxSteps","maxMinutes","haltChord","typedTextPreviewChars","liveInput","takeoverStop"}`. `takeoverStop` (ADR-061, schema 14) is a boolean. It is `true` unless the owner turns it off: a stored NULL reads as `true`. When on, a key, click or scroll of the owner stops a live session. The defaults are `false`, `0`, `0`, `"ctrl+opt+esc"` and `120`. `maxSteps` is from 0 to 1 000 000. `maxMinutes` is from 0 to 100 000. The value 0 means no limit (ADR-058). `haltChord` has the grammar of the voice chords (modifier words, at most four parts, no repeat, one key last) and must have a modifier and a key. `esc` is allowed here. `typedTextPreviewChars` is from 20 to 500. In stage 2a it is stored only: the card shows 120 characters. A wrong value gives `400 invalid_input`. The store keeps no halt hotkey code; the native helper registers the saved chord at session start. A session reads `maxSteps`, `maxMinutes` and `haltChord` when it starts.

**Status.** `{"enabled","live":false,"backend":"dry_run"|"read_only","permissions":{"accessibility","screenRecording"},"helper"?,"activeSession"?}`. Permissions are `not_checked`, `granted` or `not_granted`. With a configured helper, `helper` contains booleans `available`, `hudVisible`, `haltReady`; an offline helper never enables input. `activeSession` is `{"id","phase","stepsUsed","tainted"}` only while awaiting start approval or active. Status contains no socket credentials, goal or window text. `live:false` means native input is unavailable, not that screen reads are simulated. Stage-3 cards/results add `read_only:true` and `dry_run:false`; results can include `truncated:true` for a partial window tree. The helper supports generic ctrl/opt/cmd/shift halt modifiers; unsupported chords or key conflicts refuse the session before approval.

**Audit row.** `{"id","at","sessionId","step","actionKind","appName","verdict","code","effect","driverMs","stepMs"}`. `driverMs` and `stepMs` are whole milliseconds or `null` (ADR-060, schema 13): the time in driver calls and the time of the whole step. An old row has `null`. `actionKind` is one of `look`, `open`, `click`, `type`, `key`, `scroll`, `set_value`, `start`, `halt`, `unknown`. `appName` is `null` or at most 64 characters. `verdict` is `allowed`, `owner_allowed`, `owner_declined`, `no_answer`, `denied` or `driver_failed`. `code` is a reason code of `core/orbit-computer/README.md`. `effect` is `null`, `confirmed`, `partial`, `unverifiable`, `suspected_noop`, `refused` or `dry_run`. No row has typed text, an element label, a window title or the goal.

**Live start (ADR-059).** With the live backend and the switch on, a start from any chat has no card and no dialog. A Halt marks the chat of the session as halted. The next live start of that chat opens one start card with `"resume": true`. The native dialog shows a fixed text for it. Allow clears the flag. A restart of Orbit clears all flags. Turning off `enabled` or `liveInput` ends a live session and marks no chat.

**Fresh window, static text, batch and warm driver (ADR-060).** The result of an input holds the window after the input (`elements`, `texts`, `refreshed`, `refresh_failed`). The result of a live `open` holds the window of the new app. The new action `batch` accepts any nonempty list of checked steps within the socket frame. Long calls yield between actions for a progress check (see PROTOCOL.md). The live backend keeps one driver child for the app run and stops it after 120 s with no call. A halt kills it. The step frames and the audit rows are the same as before. A log line `computer.timing` holds the kind, the code, the effect and the two times, and no text. See `core/orbit-computer/PROTOCOL.md`.

**Takeover stop (ADR-061).** In a live session with `takeoverStop` on, the screen helper reports a `key`, `mouse` or `scroll` event of the owner. The hub halts the session with the reason `takeover`. The halt marks the chat as halted (ADR-059). The audit row has `actionKind` `halt` and `code` `TAKEOVER`. Every later `do` of that session id fails with `TAKEOVER` and the message "The owner took over. Orbit stopped." The status holds `takeover`: `{"setting","state","code"}`. `state` is `idle`, `off`, `watching` or `unavailable`. `code` is the helper's reason for `unavailable` (for example `input_monitoring_missing`: the helper has no Input Monitoring access). The live `start` answer holds `takeover` and, when unavailable, `takeover_code` and a sentence in `message`. Every halt of a live session also asks the helper to release mouse buttons and modifiers that the agent left down. No key code, text or position is read, sent or stored.

**Helper refusals.** A `HELPER_REFUSED` error of the helper socket has a field `helper_code` (a short lowercase code, for example `no_window`). The REST error of `POST /computer/permissions/request` has no such field.

**The control is off by default.** With `enabled: false` the helper socket accepts only `status`. A `start` or `do` gets `COMPUTER_OFF`. With no data file the control is off too.

#### Web channel

`GET /__orbit/computer` is a WebSocket for the Orbit window. It observes pending cards and accepts halt only. Native dialogs answer through an in-process Rust channel, with no HTTP, WebSocket or Tauri command for approvals. It is not under `/orbit/api`.

- It needs the session cookie (checked with the sidecar) and an `Origin` header that equals `http://<Host>`. A call with no `Origin` gives `403`. A call with no sign-in gives `401`.
- One page at a time. A newer connection replaces the older one. The older one closes with code 4000.
- A frame has at most 4 KiB. A page may send 40 messages in 10 seconds. The channel uses snake_case field names. The REST routes use camelCase.
- A **lost page** is the same as a refusal. When the channel closes or a newer page replaces it, every open card is closed as `NoAnswer` and an open session halts.
- With no page or native approver connected, a card is `NoAnswer` at once.

| Hub to page | Fields | When |
| --- | --- | --- |
| `status` | `status` (the status object above) | First on connect, and after each step, start or halt. |
| `card` | `card_id`, `kind` (`start` or `action`), `session_id`, `code`, `expires_in_s`, `dry_run` and: for `start`, `goal`, `apps`, `max_steps`, `max_minutes`; for `action`, `summary` | A card waits for the owner. The card lives 60 seconds. |
| `card_closed` | `card_id`, `reason` (`answered`, `timeout`, `halted`, `channel_lost`) | A card is no longer open. |
| `step` | `session_id`, `step`, `action_kind`, `app`, `decision`, `code`, `effect`, `ended`, `dry_run` | One audit row was made. No text. |
| `halted` | `session_id`, `reason` (`owner`, `sidecar`, `disabled`, `channel_lost`, `native_halt`, `native_menu`, `switch_off`, `helper_not_ready`, `helper_lost`, `read_failed`, `caller_lost`, `takeover`, `driver_failed`, `driver_changed`, `time_cap`) | A session halted. |
| `error` | `code` | The page sent a bad message. |

| Page to hub | Fields | Effect |
| --- | --- | --- |
| `halt` | - | Halts the open session. |

`error` codes: `bad_message` (bad JSON, an unknown type or field, including any `answer` message), `frame_too_large`, `rate_limited`. A message cannot set a runtime mode or a full-access flag: such a field is an unknown field.

A card id is 128 random bits from the operating system, as 32 hex characters. It works once. Only the native host may answer it. The page cannot approve even if it knows the card id. The card summary can show the first characters of typed text. That text goes to the owner's window only. It is never written to the audit.

#### Helper socket

The sidecar reaches the hub through a Unix socket and a launch token. The proxy makes both at each start of a sidecar and sends them on the stdin bootstrap line, in the fields `computerSocketPath` and `computerToken` (ADR-040). The proxy sets no `ORBIT_COMPUTER_*` variable. The token is in no API answer and in no log. In plain web mode there is no bootstrap channel, so the sidecar has no computer access.

### Reply drafts

A reply draft is a draft answer to a message from a channel. **No HTTP route makes a draft.** An agent in a chat saves one with the tool `reply_draft` (ADR-102, through the helper socket), for example after it reads the owner's own Gmail. The tool takes `channel`, `from`, `message`, `text` and `sourceRef`. A draft never sends anything, and an email text is untrusted input: the owner reads every draft. The same `channel` and `sourceRef` give one draft only: a second call changes nothing, also when the owner dismissed the draft. With no drafts, the page says `No drafts yet. Ask an agent in a chat: "Read my unread Gmail and save reply drafts with reply_draft."`

`ReplyDraft`: `id`, `channel` (for example `Telegram`), `from` (text or null), `message` (an excerpt of the message), `text` (the draft), `state` (`proposed`, `inserted` or `dismissed`), `createdAt`, `decidedAt` (time or null). The web client shows `proposed` as `ready`, `inserted` as `inserted` and `dismissed` as `cancelled`.

Rules:
- **Insert sends nothing.** `POST /replies/{id}/insert` marks the draft `inserted` and answers with the draft. The page puts `text` on the clipboard or in the composer. Orbit posts no message. To send a message for the owner, Orbit needs the owner's explicit approval for each message. That is a later capability.
- A draft that is `proposed` can be edited, inserted or dismissed. After a decision the draft cannot change: the three calls give `409 already_decided`.
- Dismiss keeps the text. `POST /replies/clear` deletes it for good (see Forget). `decided` deletes the inserted and dismissed drafts. `all` deletes every draft. The change stream sends `replies` `deleted` without an `id`.
- The message and the text are private. No log line holds them. An error holds a code and a field name, never the text.
- Limits: `channel` 1 to 80 characters. `from` 0 to 200. `message` 1 to 1 000 (the writer cuts the excerpt). `text` 1 to 20 000. At most 500 drafts.

### Not connected yet

Some parts have no real source. The page asks a status route and says so in plain words. No call pretends that something worked.

| Area | Status route | The page says |
| --- | --- | --- |
| Usage on Home (token use) | `GET /dashboard/status` (`usage`) | `Usage: not connected yet` (observer off). `No usage recorded yet` (observer on, no turn yet). Cost is never shown. |
| Git activity on Home | `GET /dashboard/status` (`git`) | `Git activity: not connected yet` (only when no `git` program runs) |
| Model drafting of replies (new draft, tone, regenerate) | `GET /replies/status` (`drafting`) | The controls are hidden. |
| Message channels | `GET /replies/status` (`channels`) | `No message channels connected yet. Drafts will appear here when a channel is on.` |
| Local text backup | `GET /local-backup/status` | `Local text backup: not connected yet` |
| Terminal, browser and Commit of the workspace | `GET /workspace/status` (`readOnly`) | The tabs and the commit box are hidden. |

For these the web client has no route for the other calls. It rejects them with `501 not_available` without a request.

### Forget

`DELETE /memory/items/{id}`, `POST /memory/clear`, `DELETE /brain/notes/{id}`, an undo of an accept, turning a source off, `DELETE /brain/sources/{id}` and `POST /replies/clear` delete rows for real.
- The row is removed. A note also leaves the search index in the same transaction.
- The connection runs with `secure_delete`. SQLite overwrites the old bytes in the file.
- After the delete, the store moves the write-ahead log into the file and cuts it to zero.
- A copy `orbit.sqlite.pre-vN` that a migration made before the delete is not changed. The owner deletes old copies.

Memory text, note text and reply drafts are private. No log line holds them. An error holds a code and a field name, never the text. A body that has a wrong type does not repeat the value in the answer.

### Task moves

A task state is `queued`, `running`, `needs-you`, `held`, `done` or `failed`. The owner can make these moves only:

| From | To |
| --- | --- |
| `needs-you` | `queued`, `done` |
| `queued` | `held`, `done` |
| `running` | `held` |
| `held` | `queued`, `done` |
| `done` | `queued` |
| `failed` | `queued`, `done` |

Any other move gives `409 illegal_move`. A `PATCH` with the state the task already has is not a move. Each move adds a `state` event: `Moved from Queued to Quiet`. The lane names are Needs you, Queued, Running, Quiet (`held`), Done and Failed.

### Limits

| Field | Limit |
| --- | --- |
| `name` | 1 to 80 characters. No control characters. |
| `role` | 0 to 200 characters. |
| `model` | 1 to 100 characters. |
| soul text | 0 to 20 000 characters. |
| `folderGrants` | 50 items of 1 to 1024 characters. |
| `skillIds` | Up to 300 IDs of 1 to 128 characters, including at most 100 non-shared IDs. On Mac, all distinct matches from the personal Claude library follow manual assignments in relevance order. The 64 KiB instruction budget applies when loading a task. |
| `title` | 1 to 200 characters. |
| `detail` | 0 to 20 000 characters. |
| `labels` | 20 labels of 1 to 40 characters. All different. |
| note `text` | 1 to 4 000 characters. The proxy trims it. |
| memory `text` | 1 to 2 000 characters. New lines and tabs are allowed. |
| memory `source` | 0 to 200 characters. An empty source becomes `you told me`. |
| chat `title` | 0 to 200 characters. An empty title becomes `Untitled chat`. |
| brain note `title` | 1 to 200 characters. One line. |
| brain note `body` | 0 to 50 000 characters. |
| search `query` | 0 to 200 characters. |
| source `path` | 1 to 1 024 characters. No control characters. |
| workflow and routine `name` | 1 to 200 characters. One line. |
| schedule text (`every`, `schedule`) | 1 to 200 characters. See Automations for the characters. |
| event `name` | 1 to 100 characters. |
| step `prompt`, routine `prompt` | 0 to 20 000 characters (a routine prompt is not empty). |
| steps of a workflow | 8 at most. |
| position | a number from -100 000 to 100 000. |
| workflows, routines | 200 of each at most. |
| reply drafts | 500 at most. `channel` 1 to 40, `from` 0 to 200, `sourceRef` 0 to 200, `message` 1 to 1 000 (the tool cuts a longer message), `text` 1 to 20 000 characters. |
| needs-you list | 20 items at most. |

Text fields are trimmed, except the soul text and `detail`. Limits count characters, not bytes. A control character is refused. The soul text and `detail` can have new lines and tabs.
An unknown field in a body gives `400 invalid_body`. A `reportsTo` or `agentId` that names no agent gives `400 invalid_input`.
Deleting an agent keeps its tasks. They lose `agentId`. Agents that reported to it lose `reportsTo`.

## Events

`GET /events` opens a Server-Sent Events stream. It needs the same sign-in as the other routes.

| Event | Data | When |
| --- | --- | --- |
| `ready` | `{"api":1}` | First, when the stream opens. |
| `change` | `{"collection","id","kind"}` | After a change commits. |
| `reset` | `{}` | The client was too slow and missed notices. Load everything again. |

`collection` is `agents`, `tasks`, `memory`, `brain`, `workflows`, `routines`, `projects`, `skills`, `plugins`, `replies`, `computer`, `dashboard` or `preferences`. The hub, the local backup and the workspace have no collection. A `computer` change has the id `settings` (the settings changed) or `audit` (new audit rows). `dashboard` `updated` (with an id) means that a notice was dismissed, or (with the id `usage`) that the observer kept a new or larger turn. `kind` is `created`, `updated` or `deleted`. `id` is missing when a whole collection changed, for example when a deleted agent clears `agentId` in tasks.
A change to a fact (memory) also sends `brain` `updated` without an `id`, because facts are nodes of the graph. A suggestion change is a `memory` change with the id of the suggestion.
The server sends a comment line every 15 seconds. At most eight streams are open. A client must load all data when it gets `ready`, because a change can happen before the stream opens.

## Data file

The data file is `orbit.sqlite`.
- Its folder is `ORBIT_DATA_DIR` when that variable is set. Otherwise it is the data folder of the app (`~/.orbit`, or `ORBIT_HOME`).
- The file mode is 0600.
- The store opens it in WAL mode with foreign keys on, `synchronous=FULL` and `secure_delete` on.
- The current schema version is 34. Orbit copies an older database before applying pending migrations.
- Versions 21 and 22 add RAG embeddings and screen memory. Version 23 adds `workflow_steps.depends_on` (ADR-114). NULL means the step waits for the previous step. Version 24 adds task parents. Version 25 adds agent proposals. Version 26 adds agent tiers and departments.
- Version 27 adds Markdown soul bodies and proposal tiers and departments. Version 28 adds agent run capacity (1 to 10, default 3). Version 29 adds improvement records. Version 30 adds task rating notes. Version 31 adds app versions. Version 32 records app kinds. Version 33 records whether an agent was created by the owner or the CEO. Version 34 lets a manager proposal include its first worker for joint approval.
- Version 20 adds the nullable column `project_id` to `workflows`. Version 19 adds the nullable column `source_ref` to `reply_drafts` and a unique index on `channel` and `source_ref` (ADR-102). Version 14 adds the nullable column `takeover_stop` to `computer_settings` (ADR-061). NULL means on. Version 13 adds the nullable columns `driver_ms` and `step_ms` to `computer_audit` (ADR-060). Version 12 sets the computer limits to 0 (no limit, ADR-058). Version 11 adds `computer_settings.live_input` (ADR-053). Version 10 adds computer control (`computer_settings`, `computer_audit`, ADR-037). The audit has no typed text, no label and no goal. Rows older than 90 days go when the store opens. Version 2 adds memory and brain. Version 3 adds documents, their links and their search index, and `skippedCount` and `errorCode` on sources. Version 4 adds workflows (with steps and node positions), routines, run records, plans and portions (the plan tables stay in the schema; no code uses them since ADR-147). Version 5 adds the notes of Orbit about a project (`project_meta`, `project_sources`) and the plugins (`plugins`, `plugin_agents`). Version 6 adds reply drafts (`reply_drafts`) and the keys of dismissed notices (`dashboard_dismissals`). Version 7 adds usage events (`usage_events`). Versions 8 and 9 are retained historical migrations for the removed router (ADR-043). Version 8 added the tables (`router_settings`, `router_allow`, `router_rules`, `router_rule_fallbacks`, `router_budgets`, `router_decisions`). Version 9 adds the provider switch (`router_allow_providers`), the columns `reviewed`, `blocked` and `pref_order` in `router_allow`, and the columns `a_tier` and `target_kind` in `router_rules` (ADR-035). Version 9 also adds the reason codes `tier_match` and `tier_no_candidate` to the log. For example, the migration backup for a version 9 file is `orbit.sqlite.pre-v9`. A file newer than the current schema cannot be opened.
- Migrations are versioned, in order and forward only. Before a migration changes an existing file, the store copies the file to `orbit.sqlite.pre-vN` (mode 0600). A file from a newer Orbit does not open.
- A first run has no rows. The store has no sample data.
- If the file does not open, the app still runs. Every data route answers `503 store_unavailable`, and `GET /health` says `"store":"unavailable"`.

## Tests

    cd core
    cargo test --locked -p orbit-store -p orbit-proxy          # store tests, tests/api.rs, tests/api_automations.rs, tests/api_library.rs, tests/api_dashboard.rs and tests/usage.rs (temp folders only)
    cargo build --example api_test_server -p orbit-proxy       # test server for the web contract test
    cd ../web
    npx vp test run --project unit src/orbit/api                # mock and fake-fetch tests
    RUN_LIVE_CONTRACT=1 npx vp test run --project unit src/orbit/api/liveApi.contract.test.ts

The last command runs the same contract tests (`orbitContract.ts`, `orbitAutomationsContract.ts`, `orbitLibraryContract.ts` and `orbitHomeContract.ts`) against the mock and against the live client with the real Rust server. Put `cargo` on `PATH` first. The test server runs the usage observer. It has a second port (`SEED`) that makes a plan (`POST /plan`), a reply draft (`POST /reply`) and a finished turn (`POST /usage`) through the store, because no route makes any of them. Its fake sidecar also answers the two project routes, and its skill reader gets a fake home with two skills (`alpha`, `beta`). The owner's home, skills and projects are never read.

### macOS desktop package review

For a disabled and untrusted catalog command, PATCH /plugins/{id} accepts a separate version-only body with expectedSource and version. The source must still match. Shopify Dev and isolated Playwright accept an exact numeric x.y.z. The value restore swaps back to a saved exact pin. A floating initial version cannot be reconstructed. This transaction changes the next launch command, clears tool discovery and agent grants, and leaves the server disabled. Nothing downloads during review. The connection test and a version change share an exclusive slot.

POST /hub/skills/{id}/revision accepts a JSON object with restore set to a boolean. With no expected field it returns a JSON array of the repository, current SKILL.md and candidate SKILL.md. A restore reads the previous backup locally. For an update the source must still be the same repository. To apply, include this exact array in expected. The service reads again and refuses changes to either version or to locally edited skills. The replaced text becomes the next backup. Treat previews and request bodies as private.
