# Orbit voice controls

Hold to talk, speech to text, agent, answer read aloud. Also dictation into other apps through the native bridge. ADR-010 holds the rules.

Run `node scripts/voice-phrase-audit.mjs` from the repository root with Kokoro and Parakeet installed to test synthesized shortcut phrases and negations against the command resolver. The script prints the temporary JSON report path. It uses inert handlers and no microphone.

## Device settings

Settings → Voice → Visual and voice features lets you independently switch automatic panel opening, text draft commands, briefings and replay on or off. The scheduler displays a briefing only in its open, focused conversation on this device. It follows local time and defers during quiet hours. A missed schedule appears on a later check. It never sends a message or advances the read cursor. Spoken names are saved per machine and teammate on this device.

## Using voice controls

The rail microphone starts a command. Press again to finish or press Escape to cancel. Unrecognized rail commands never create a message. Talk also recognizes controls, then sends ordinary requests to the active chat. Dictation stays literal. Settings → Voice lets you turn off commands, change spoken replies and opt into automatic team narration. Quiet hours use the device clock.

| Where | Try saying |
| --- | --- |
| Any connected screen | “Voice help”, “Show Home”, “Show approvals”, “Open voice settings”, “Go back”, “Repeat that” |
| Command discovery | “Where am I?”, “Read status”, “What can I do?”, “Voice help page 2”. Expand the voice pill and search Available commands. |
| Home | “Read active runs”, “Open active run 1”, “Read background activity”, “Open background task 1” |
| Fleet | “Show background activity”, “Next background page”, “Open diagnostics” |
| Diagnostics | “Read processes”, “Next process page”, “Select process 1234”, “Read selected process”, “Toggle child processes”, “Refresh processes” |
| Current chat | “Read background tasks”, “Show background details”, “Close background details”, “Open background agent 2”, “Read extension status” |
| Library | “Open plugins”, “Read plugins”, “Read plugins page 2”, “Select plugin 1”, “Read plugin details”, “Show plugin tools”, “Review plugin trust” |
| Text-only chat | “Draft chat message Check the release.”, “Read it back”, “Change the last sentence to Check the migration.”, “Send chat draft”, “Confirm chat send”. To clear text, say “Cancel the draft” then “Confirm clear draft”. |
| Chat panels | “Toggle right panel”, “Show branch changes”, “Open project files”, “Show pull requests”, “Toggle panel size” |
| Team and availability | “Open agent Mira”, “Set spoken name to Writer”, “Read agent details”, “Pause this agent”, “Confirm agent change”. Availability applies to the teammate. “Pause this assignment” reports the provider limitation without stopping work. |
| Assignment | “Show assignment 1”, “Show details”, “Read the result”, “What changed?” |
| Activity tab | “Set project narration to Briefing”, “Read project narration”, “Reset project narration”. Global Silent wins. |
| Conversation schedule | “Remind me later”, “Schedule briefing at 09:30”, “Pause briefings”, “Resume briefings”, “Cancel briefing schedule” |
| Replay | “Filter replay by Mira”, “Show participant 2”, “Show all participants”, “Play replay”, “Pause replay” |
| Revision | “Request changes”, “Draft feedback Include the migration steps.”, “Send feedback”, “Confirm feedback” |
| Workspace | “Switch workspace to Atlas”, “Read workspace status”, “Show files”, “Show Git” |
| Fleet | “Fleet status”, “Show machine Studio”, “Read resources”, “Refresh resources”, “Show all machines” |
| Artifact panel | “Read artifact version”, “Show artifact code”, “Show artifact versions”, “Close artifact” |
| Automations | “Open automation Friday”, “Read trigger”, “Read recent runs”, “Pause this workflow”, “Confirm automation change”. To start a supported workflow, use “Run this workflow” then “Confirm workflow run”. |
| Usage | “Show cost”, “Show 7 days”, “Show token usage”, “Show rate limits” |
| Reply drafts | “Read reply status”, “Read reply draft 1”. The original sender may differ from the eventual destination. |
| Home | “Read my briefing”, “Open decision 1” |
| Chat with assignments | “Who is working?”, “Show assignments”, then “Show flow”, “Show assignment 1”, “Who depends on this?” |
| Team conversation | “Address Mira”, “Draft team reply Check the date”, “Read team draft”, “Send team message”, then “Confirm team message” or “Cancel team message” |
| Team history | “Catch me up”, “Read the details”, “Mark conversation read”, “Replay the handoff”, “Previous handoff”, “Read this event”, “Return to live” |
| Answerable question | “Read my options”, “Choose option 1”, then “Confirm option 1” or “Cancel choice” |
| Run review | “Read checks”, “Read the last check”, “Approve this work”, then “Confirm mark done” or “Cancel approval” |
| Interrupted run review | “Resume this run”, then “Confirm recovery” or “Cancel recovery” |
| Keyboard settings | “Find shortcut for terminal”, “Read matching shortcuts”, “Clear shortcut search”. Spoken aliases and active custom keys use the same catalog. |
| Expanded voice | “Read shortcut history”, “Clear shortcut history”. Recent shortcuts shows up to 20 recognized catalog requests for this window. Responses include refusals and previews. |
| Chat navigation | “Start a new chat”, “Chat two”, “Next chat”, “Search this chat”. Numbers follow sidebar keyboard order. |
| Composer | “Dictate text Confirm chat send.” inserts those words literally. “Choose reasoning effort”, “Toggle model picker”, “Select model two” and “Next provider” use the current picker. |
| Follow-ups | “Send alternate draft”, then “Confirm alternate send”. The preview names the queue or steer mode. “Send first queued message” and “Confirm queued send” apply to eligible text messages. |
| Current turn | “Stop this chat turn”, then “Confirm turn stop” or “Keep working”. This interrupts only the active chat turn. Provider assignment pause is separate. |
| Team flow | “Show blockers”, “Why is this queued?”, “Read assignment history”. The display distinguishes run capacity and workspace contention when the scheduler supplies the reason. |
| Replay timeline | “Show event 3”, “Next decision”, “Previous decision”, “Next change”, “Read replay status”, “Last event”. A recorded request may already have been resolved. |
| Briefings | “Read briefing schedule”, “Catch me up”, “Older updates”, “Newer updates”. Only explicit marking advances the read position. |
| Preferences | “Use compact layout”, “Use focus mode”, “Set narration to Essential”, “Enable quiet hours” |

Commands are contextual. The examples use English and numeric digits. A copied teammate has its own conversation. Check the recipient on the preview before confirming. Marking work done does not publish it. Spoken controls cannot grant permissions that the current operator lacks.

The [shortcut catalog](shortcutActions.ts) lists the built-in phrases. Eligibility depends on the current route, selection, permission and provider. A preview expires in 30 seconds. Backgrounding clears pending previews and shortcut history. History stores only a shortcut ID, timestamp, sequence and response state in memory. Free-form commands and dictation content are omitted. Existing native dictation hotkeys remain available.

## Files

- `voiceActions.ts` registers the current screen's typed callbacks. Background chats stand down. During replay only the replay callbacks participate.
- `useOrbitCommands.ts` resolves navigation, current controls and preferences. An unavailable control must never silently stop a run.
- `confirmation.ts` keeps only the most recent preview eligible in each window, consumed once within thirty seconds. Changing a draft, recipient, review revision or question invalidates its preview.
- `teamBriefing.ts` keeps a per-room cursor on this device. The explicit mark-read action advances it. Playback alone does not.
- `narration.ts` and `TeamNarrator.tsx` combine team changes before sending them to the shared player. Automatic announcements default to Silent.


- `voiceLoop.ts`: pure state machine. `reduceVoice(state, event)` returns the next state and a list of effects. No timers, no DOM.
- `voiceController.ts`: runs the effects. Everything outside (microphone, speech to text, send, speech out, clock) is injected through `VoiceDeps`.
- `VoiceLoopHost.tsx`: mounted once in `routes/__root.tsx`. Builds the real `VoiceDeps` and the bridge, and registers them in `voiceRuntime.ts`.
- `nativeBridge.ts`: client of `/__orbit/native`. Reconnect, backoff, frame schema.
- `composerSink.ts`: the chat composer registers its own send path here (`useComposerVoiceSink` in `ChatComposer.tsx`).
- `replyWatch.ts`: finds the answer to read after a Talk turn.
- `chords.ts`: chord grammar v2 (exact port of `Chord.swift`, `ChordParser.swift`, `ChordConflict.swift`), canonical order, side-aware conflicts, labels, typing warning, presets. `chordCapture.ts`: the browser fallback capture (pure, with the tap timing constants). `chordClashes.ts`: macOS clash table (warns only). `chordRecorderState.ts`: the recorder state machine (pure). `ChordRecorderField.tsx`: the chord row with the Hold keys / Tap a key / Auto selector. `KeyCaps.tsx`: key caps and the tap counter.
- `VoicePill.tsx`, `pillModel.ts`: the floating pill. `VoicePushToTalkSettings.tsx`: the section in Settings, Voice.
- `useHoldToTalk.ts`: hold the mic button in the composer to talk. A click still starts dictation.

## States and events

States: `idle`, `listening`, `transcribing`, `thinking`, `speaking`, `error`. In Dictate the `thinking` state is shown as "Typing".

Events: `holdDown`, `holdUp`, `holdCancel`, `level`, `silence`, `tick`, `captureFailed`, `transcript`, `sendAccepted`, `sendFailed`, `replyStarted`, `replyFinished`, `dictated`, `speechFinished`, `abort`, `dismissError`.

Thresholds (in `voiceLoop.ts`): hold under 300 ms is `too_short`. Peak level under 0.015 is `too_quiet`. Recording stops at 120 s. Speech to text times out at 15 s.

## Flows

Talk: `holdDown` starts capture (`useEnvironmentSpeechInput`, headless). `holdUp` stops it and the transcript comes back through the hook's `commitDraft`. `sendTalk` finds the composer (`activeComposerSink`, or opens a new draft with `handleNewThread` and waits for it) and calls its `sendText`, which uses `submitComposer`. `ReplyWatch` waits for the new assistant message. `speak` uses `useSpeechOut`.

Dictate: same capture. `insert` sends `{type:"insert"}` to native. Without native it types into the focused input, then into the composer. While another app is in front, the helper shows the state at the bottom of the screen (`dictationIndicator.ts`). If the helper cannot type, it keeps the text on the clipboard and the indicator says so.

## Bridge contract (same origin, `GET /__orbit/native`)

Native to web: `status` (native, `swallow`, permissions with `swallow`), `hold` (id dictate or talk, phase down, up or cancel), `inserted` (id, ok, method, reason), `captureReady`, `capturePressed` (keys), `captureTap` (count 0 to 6, token), `captured` (chord), `captureCancelled`, `error`.
Web to native: `configure` (dictate, talk, enabled), `insert` (id, text), `requestPermissions`, `permissions`, `captureChord` (optional `mode`: auto, hold or tap), `cancelCapture`, `indicate` (phase).
Errors during a capture: `capture_too_many` is a notice (the capture goes on). `capture_single_tap` is held back until `captureCancelled`, then the capture resolves as `refused` and the field listens again. `bad_capture_mode` ends the capture.
Chords (grammar v2, ADR-041): a hold of 1 to 4 tokens in any mix (`fn+space`, `space+k`, `rightOpt+rightCmd`), or a tap `token*N` (N 2 to 6) with an optional `+hold` (`opt*3`, `opt*3+hold`). Canonical order: ctrl, opt, shift, cmd, fn, then keys by name. Defaults: dictate `rightOpt+rightCmd`, talk `ctrl+opt`. The shared fixture `mac-helpers/orbit-keys/Tests/chord-fixtures.json` is read by `chords.test.ts` (valid, invalid, conflicts in both orders).
A tap toggle needs no special code in `VoiceLoopHost`: the helper sends `hold` down on the Nth release and `up` on the next sequence, and `+hold` sends down on the Nth press and up on its release.
A 404 or `native:false` is quiet. The client never stops retrying (the wait grows to 10 s). In-window controls keep working.

## Tests

`cd web && npx vp test run --project unit src/orbit/voice src/components/settings`. Fakes cover the clock, the socket, the microphone, speech to text, send and speech out. No test opens a microphone.

## By hand

1. Run the sidecar and `vp dev` (`pnpm dev:sidecar`, then `pnpm dev:web`).
2. In the dev console: `__orbitVoiceDev.setState({phase:"listening",mode:"talk",startedAt:0,peak:0,level:0.5,error:null})` shows the pill. `__orbitVoiceDev.frame({type:"status",native:true,permissions:{inputMonitoring:true,accessibility:false}})` fakes the native side.
3. Look at the pill in Void and Daylight.
4. Real check: open a chat, hold the mic button, speak, release. In the Orbit app, hold the Talk chord.

## Chord recorder (ADR-039, ADR-041)

States: `idle`, `arming`, `listening`, `holding`, `tapping` (live counter), `captured` (warnings wait for Use anyway), `saved` (Undo), `refused` (keeps listening). The mode (Hold keys, Tap a key, Auto; default Auto) is part of the state; changing it while listening restarts the capture.

Browser fallback (`chordCapture.ts`): holds of up to 4 tokens, tap counting with the helper's timing (press under 300 ms, gap under 350 ms, end 700 ms after the last release, auto hold after 300 ms). A plain browser tab cannot see Fn.

Warnings (never blocks, except `same`): `shadowed`, `overlap` and macOS clashes show "Use anyway". The typing warning shows when the chord types text, is a key tap, or the helper reports `swallow:false` and the chord has a key. Test mode lights a tap chord as On or Off and counts how often it turned on (no live count before the Nth tap: the helper only sends `hold` events outside a capture).

Hardware checks for the web side (the owner does these, after items 27 to 38 of the helper README):

1. Settings, Voice: the control `Hold keys | Tap a key | Auto` sits under each Record button. Auto is on.
2. Auto: hold Fn + Space. The caps light as you press. It saves `Fn + Space`. The typing line may show when Accessibility is off.
3. Hold mode, press 5 keys: "Up to 4 keys." shows and the chord is the first 4.
4. Tap mode, tap Option 3 times: the counter shows `Option × 1`, `× 2`, `× 3`, then it saves `Option × 3` with the toggle line "Tap Option 3 times to start. Tap 3 times again to stop."
5. Tap mode `+hold`: tap twice, hold on the 3rd. It saves `Option × 3 (hold)` with the line "Tap 2 times, then hold on the 3rd tap, release to stop."
6. Auto, tap Option once and wait: "One tap is not enough. Hold your keys, or tap the same key again." and Record keeps listening.
7. Switch the control while Record listens: the capture restarts in the new mode.
8. Record a key tap (`Space × 3`): the typing warning shows. With Accessibility off the line "Allow Accessibility so Orbit can keep these keys from typing." and the button show, and the button opens System Settings.
9. Record a chord that is the same as the other row: refused with "Swap with ...". Record `Option × 2` while the other row is `Option × 3`: a warning with "Use anyway".
10. Record `Cmd + Space`: the Spotlight warning with "Use anyway".
11. Test: Start test, tap a tap chord: it shows On, then Off after the next sequence, and counts the turns on. Talk with a tap toggle: the mic stays on until the same taps again.
12. Open the page in a plain browser tab (no app): Record works with holds and taps. The text says Fn cannot be seen. Esc cancels.
13. Narrow the window: the row wraps and nothing scrolls sideways. A screen reader says the key and tap changes.

## Background work and plugin permissions

Use the rail microphone for commands. Follow a numbered task to the owning chat. Disconnected machines show the last known state. Home and Fleet omit hidden and archived chats. Close the details dialog before asking to stop work.

- “Stop background work” and “Confirm background stop” request a stop for **all pending tasks in that chat**. A live foreground turn takes precedence and disables this action.
- In Diagnostics, select the PID shown on the machine. “Interrupt process” and “Confirm process interrupt” request an interrupt. “Force quit process” and “Confirm force quit” still require the host dialog. The process start time and maintenance permission must match.
- With a plugin selected, say “Enable plugin”, “Disable plugin”, “Test plugin”, “Revoke plugin trust” or “Remove plugin”. Follow the preview with the exact confirmation, such as “Confirm plugin test”, or cancel it. Testing can start a server. Skill packs support enable and disable. Server tests require a compatible host.
- “Add plugin server” and “Import plugin configuration” open forms. Enter secrets and approve trust on screen. Server-provided tool names and extension messages are data. They never register voice commands.

Only the latest preview can be confirmed, once, within 30 seconds. Changing the selected target invalidates it. After a request, check the live status for completion.

## Internal workers

Say “Show internal workers” from a chat to open Fleet on that chat’s machine. From Home, Fleet initially shows workers for the primary machine. Say “Show machine” followed by a machine’s displayed name to change it. An unavailable target has no worker controls.

| Goal | Example phrases |
| --- | --- |
| Hear the visible page | “Read workers”, “Next worker page”, “Previous worker page” |
| Inspect a check | “Select worker goal assignments” or “Select worker 3”, then “Read worker details” |
| Understand a delay | “Read worker alerts”, “Read paused workers”, “Read worker history”, “Hide worker history” |
| Pause future checks | “Pause worker”, then “Confirm worker pause” or “Cancel worker pause” |
| Resume the schedule | “Resume worker”, then “Confirm worker resume” or “Cancel worker resume” |
| Follow a service | “Follow worker”, “Open followed worker”, “Stop following worker” |
| Fetch a fresh snapshot | “Refresh workers”, then “Read workers” |

**Scope.** Pause is machine-wide. Pauses persist across server restarts in the selected server’s state directory until explicitly resumed. History starts fresh with a restored event. An in-flight check finishes, event-driven paths continue and resume restores the original schedule. Due work can start at the next tick. Pausing the goal scheduler does not pause an individual assignment. Numbers refer to the displayed list and can change after reconnecting.

**Access.** Listing requires diagnostics access. A change also needs environment maintenance and orchestration operation permissions. Orbit checks the selected machine and the server compares the worker revision. A stale preview cannot overwrite another session’s change. The spoken confirmation expires after 30 seconds.

**History and speech.** Fleet refreshes about every ten seconds while visible. Each registration retains its last twelve registration, policy and health events in memory. “Completed” describes a check, which may have found nothing due. Follow tracks one worker while Fleet is open. Essential narration speaks new failures and stops. Briefing and Live also announce other changes. Silent, quiet hours and disabled spoken answers suppress automatic speech. Manual readouts stay available.

Protected services include the event streams that deliver replies and unblock assignments. They support inspection, history and following. They keep running to preserve those deliveries. Home reports paused and unhealthy workers on the primary machine. A queued chat also reports problems with its machine’s goal scheduler.

### Plugin operations and connection tests

Say “Show plugin activity” to open Fleet on the chat’s machine. “Read plugin activity” reports session loading, MCP app tool discovery, tool calls, resource reads and context updates. Select an operation by its displayed number or name, for example “Select worker plugin tool calls”. Say “Read worker history” to see recent starts and outcomes. Requests can overlap. The count shows how many are active, and the outcome describes the last one to finish. The history omits names of tools and servers, arguments, results, URLs and thread content.

On macOS and Linux, local stdio servers launched through Orbit’s ACP configuration appear as separate instances. Say “Show plugin activity”, then “Read workers” to hear the displayed numbers. Say “Select plugin process 2” using the row number, then “Stop plugin process”. Review the machine and instance. Say “Confirm plugin process stop” or “Cancel plugin process stop”. This can interrupt active tool calls. A provider may start a fresh instance. To inspect a finished instance, select it and say “Read worker history”. The last 24 finished instances remain until the server restarts.

Orbit controls the local launch group. It cannot stop a remote HTTP service, jobs detached from that group or servers started independently by other apps. A lost connection leaves the exit state unknown.

“Pause worker” followed by “Confirm worker pause” blocks new requests of the selected kind across the machine. Active calls finish. Pausing session loading keeps new provider sessions from receiving external plugins. Existing provider sessions retain their current configuration. To reverse the policy say “Resume worker” and “Confirm worker resume”. Rejected requests are never automatically replayed. “Show paused workers” and “Show workers” switch the list. Numbers refer to the current filter.

In Library, select an enabled, trusted MCP server and say “Test plugin” and “Confirm plugin test”. “Read plugin test” reports the current handshake or discovery step. During the test, “Stop plugin test” followed by “Confirm plugin test stop” stops that probe only. A replaced or completed test rejects the old confirmation. The last saved result survives cancellation. Stopping the probe cannot undo remote server actions. The monitor only observes operations managed by Orbit. An external service may have its own background jobs.

### Briefings and replay

“Catch me up” opens the newest updates. Say “Older updates” or “Newer updates”, then “Open update 2” to inspect the second entry on that page. Replay is read-only. Try “Read replay participants”, “Show participant 2”, “Next handoff”, “Previous change”, “Half speed”, “Normal speed” or “Double speed”. Playback pauses if the current item loses access or the app becomes hidden. “Return to live” exits. Reading an update leaves it unread until you choose “Mark conversation read”.

## Following a process

On the Mac, say “Open process finder” and “Read processes”. “Pause process one”, “Resume process one” or “Stop process one” requires the last spoken page to match. A supported worker still asks for review. A local stop can end only the current wait. It cannot undo a remote effect. “Read process one” selects the row. Use “Show child processes” or “Show parent process” for reported relationships. “Show all processes” leaves the tree.

“Show process coverage” lists the kinds of work reported by this machine. Say “Show process group worker”, “Show process group provider” or “Show process group remote job” to select exactly one kind. “Filter processes direct”, “Filter processes limited” and “Filter processes inspect only” narrow the results by what the owner allows. “Read process controls” describes the selected row. “Close process coverage” folds the summary.

The Mac’s Voice session appears above the numbered list. “Read voice operations” opens the recent transcription and playback records. “Stop voice session” stops the current audio session when available. Submitted work continues. “Close voice operations” folds the list. New voice events keep their own history so a spoken readback cannot move another numbered process.

“Read background history” loads the newest five events from a local snapshot of up to 500. “Older process history” and “Newer process history” page through that snapshot. “Read process history categories” lists the recorded kinds. Try “Show attempt history in processes”, “Show plugin history in processes” or “Show remote job history in processes”. A category request also works before loading the snapshot. Numbers group transitions inside a single snapshot. They cannot be used to control a live worker. “Show all process history” clears the category. “Refresh process history” starts a new snapshot.

For imports use “Stop folder import” or “Stop file import” on Memory, or locate the operation in the finder. A save already underway can finish. Existing notes remain. To inspect ambiguous titles and aliases, say “Show memory conflicts”, “Next memory conflict” or “Inspect memory owner one”. This does not merge notes.

In Team activity, “Read quiet assignments” reports working assignments with at least 15 minutes since their last known update. “Inspect quiet assignment one” selects an assignment without retrying it. In My skills, use “Read Improver progress”, “Read reviewed runs” or “Older reviewed runs”.

Say “Find process periodic”, “Read processes” and “Read process one”. If the worker offers a control, say “Pause it”, “Resume it” or “Stop it” to hear the review. Follow the exact confirmation or cancellation phrase for that worker. For other kinds of work, “Open its controls” goes to the owning page. If numbering changes, read the list again.

“Show service requests” opens Fleet's local request history. “Read last request”, “Read service requests” and “Clear request history” work across live pages. An answered request may have queued more work. Check the owning page before retrying an uncertain operation.

“Guide me to glass opacity” uses the settings catalog. “What changed here?” compares registered status counts for one minute. “Read computer steps” reads up to five steps from the current session. “Read interrupted reply” restarts a recently interrupted answer from the beginning on the same screen within 30 seconds. “Why was that slow?” reads the previous recorded command and its measured stages.

## Shared skills on Mac

In Library → Skills, say “Open shared skills”, then “Read shared skills”, “Search shared skills review” or “Select shared skill review”. A matching folder name can disambiguate two skills. “Read selected shared skill” reads the summary. “Clear shared skill search” removes the filter.

“Read Hermes folder status” reports the local check. When the configured list differs, “Review Hermes folders” shows the full list, including folders hidden by search. “Update Hermes folders” requests confirmation. Say “Cancel Hermes folder update” to decline or “Confirm Hermes folder update” to back up and replace the managed list. A changed folder list requires another review. Once the file replacement starts, it cannot be interrupted. The check and update appear under Skills in Process Finder.

## Recovering worker controls

On the Mac, “Older worker changes” and “Newer worker changes” move the recovery list by five. “Read control attempts”, “Older control attempts” and “Newer control attempts” browse the request log separately. An unconfirmed request is never proof of successful execution.

On a connected machine say “Show worker recovery”, “Read worker recovery”, then “Open worker change one”. Say “Read worker controls” to check what the current owner supports. “Read last worker change” returns the most recent request with the current observed state. “Refresh worker recovery” only reads status. A new change requires fresh review. Say “Why can't I pause it?” with a worker selected to hear its current restriction.
