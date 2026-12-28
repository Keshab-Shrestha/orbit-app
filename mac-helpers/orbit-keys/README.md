# orbit-keys

`orbit-keys` is a small Swift helper for Orbit.app. It does two jobs:

1. It listens for global push-to-talk chords: holds (modifiers and keys, in any mix) and tap sequences (`opt*3`).
2. It types text into the app in front.

Orbit.app starts it, keeps it running, and connects it to the web page (ADR-009). The helper uses no third-party package.

## Layout

| Path | Content |
| --- | --- |
| `Sources/OrbitKeysCore/` | All logic, no permission needed: `Chord.swift`, `Token.swift`, `ChordParser.swift`, `ChordConflict.swift`, `KeyCodes.swift` (grammar v2), `KeyState.swift`, `TapCounter.swift`, `HoldMachine.swift` and `HoldMachine+Chords.swift` (state machine and swallow rules), `ChordRecorder.swift` (chord capture), `Protocol.swift` (codec), `InsertPlanner.swift` (how to insert). |
| `Sources/orbit-keys/` | The executable: event tap, Accessibility, pasteboard, stdio. |
| `Tests/OrbitKeysCoreTests/` | 121 XCTest tests. They use simulated events and a fake inserter. They never post a real key. |
| `Tests/chord-fixtures.json` | Valid chords, invalid chords with their error code, and conflict cases. The Swift test (`ChordFixtureTests`) and the web test (`web/src/orbit/voice/chords.test.ts`) both read it, so the two parsers agree. |

## Build and test

    cd mac-helpers/orbit-keys
    swift build -c release
    swift test
    .build/release/orbit-keys --selftest

`--selftest` makes no event tap. It posts no input, shows no prompt and opens no window. It parses the default chords, round-trips the codec, reads the two permissions (read-only) and prints one JSON line. `scripts/build-app.sh` builds the helper and puts it in `Orbit.app/Contents/MacOS/orbit-keys`. `.build/` is git-ignored.

## Protocol

Line-delimited JSON on stdio. UTF-8. One object per line. The longest input line is 128 KB. The helper never logs typed text or transcripts. Its error messages carry codes only. Diagnostics go to stderr as `orbit-keys: <code>`.

Commands to the helper:

| Command | Meaning |
| --- | --- |
| `{"cmd":"configure","dictate":"<chord>","talk":"<chord>","enabled":true}` | Set the chords and switch the listening on or off. A missing chord uses the default. |
| `{"cmd":"insert","id":"<requestId>","text":"..."}` | Put the text in the app in front. The id is 1 to 128 characters. The text is at most 20000 characters. |
| `{"cmd":"permissions"}` | Report the two permissions (read-only, no prompt). |
| `{"cmd":"requestPermissions"}` | Show the system prompts. This is the only command that prompts. macOS shows a prompt once: when a request returns false, System Settings opens on the first missing pane (Input Monitoring, then Accessibility). |
| `{"cmd":"captureChord","mode":"auto"\|"hold"\|"tap"}` | Record the next chord the person holds or taps (ADR-018, ADR-041). `mode` is optional (default `auto`). Any other value gives `bad_capture_mode`. Needs Input Monitoring. A running capture restarts. |
| `{"cmd":"cancelCapture"}` | Stop a running capture. The helper answers `captureCancelled`. |
| `{"cmd":"indicate","phase":"hidden"\|"preparing"\|"listening"\|"transcribing"\|"copied"\|"unheard"\|"failed"}` | Show the dictation state at the bottom of the screen, over the app in front. The words are fixed. The indicator takes no focus and no click. It stays hidden while Orbit is in front. `copied`, `unheard` and `failed` hide after 4 s. Any other phase gives `bad_indicator`. |
| `{"cmd":"quit"}` | Remove the tap and exit. End of stdin does the same. |

Events from the helper:

| Event | Meaning |
| --- | --- |
| `{"event":"ready","version":1,"swallow":bool}` | First line. `swallow` is true when the helper can stop the plain keys of an active chord from typing (Accessibility is granted, so the tap is active). |
| `{"event":"hold","id":"dictate"\|"talk","phase":"down"\|"up"\|"cancel","at":<ms epoch>}` | A hold started, ended, or was spoiled. |
| `{"event":"permissions","inputMonitoring":bool,"accessibility":bool,"swallow":bool}` | After `ready`, on request, and when a value changes (polled every 2 s). `swallow` is false while the tap is listen-only: then the keys of a chord also type, and the page must say so. |
| `{"event":"inserted","id":"<requestId>","ok":bool,"method":"accessibility"\|"paste"\|"clipboard","reason":"<code>"\|null}` | Result of an insert. |
| `{"event":"captureReady"}` | The capture runs: the tap is on and the helper hears keys (ADR-039). Sent once per `captureChord`, after the tap is installed. No `captureReady` means the helper is stuck: the web page gives up after 4 s. |
| `{"event":"capturePressed","keys":["rightOpt","rightCmd"]}` | The keys held now, in canonical order (below). Sent on every change during a capture, at most 60 per second. `keys` is empty when all keys are up. A change inside the 16 ms gap goes out late, so the last state is never lost. |
| `{"event":"captureTap","count":N,"token":"rightOpt"}` | A tap completed during a capture (N is 1 to 6). `count` 0 means a different token started the count again. |
| `{"event":"captured","chord":"<chord>"}` | The capture ended with a chord. The chord uses the grammar below, with sides (`rightOpt+rightCmd`, `opt*3`), in canonical order. |
| `{"event":"captureCancelled"}` | The capture ended with no chord: Esc, `cancelCapture`, 15 s, or a refusal. After `capture_single_tap` an `error` event comes first. The page also runs a 15 s clock and reports a timeout itself. |
| `{"event":"error","code":"...","message":"..."}` | A refused command or a system failure. |

Error codes: `bad_json`, `missing_cmd`, `unknown_cmd`, `line_too_long`, `bad_configure`, `bad_insert_id`, `bad_insert_text`, `text_too_long`, `bad_capture_mode`, `bad_indicator`, `chord_*` (a chord that does not parse, see the table below), `chord_conflict` (the two chords are the same chord, side-aware), `capture_too_many` (a 5th token press during a hold capture, or a 7th tap: ignored, the capture goes on), `capture_single_tap` (the capture ended on one tap: hold the keys or tap more; `captureCancelled` follows), `input_monitoring_denied` (the key tap cannot start; the helper retries every 2 s; `captureChord` without the permission also sends it and starts no capture).

Insert reasons (`ok:false` always has a reason): `no_accessibility`, `secure_field`, `modifiers_held`, `paste_failed`, `empty_text`. With `ok:false` the text is on the clipboard, except for `empty_text`.

## Chords

Grammar v2 (ADR-041). A chord is a hold or a tap. Tokens are case-insensitive.

    chord  := hold | tap
    hold   := token ('+' token){0,3}       1 to 4 tokens, no duplicate token, any mix, no modifier needed
    tap    := token '*' N ('+hold')?       ONE token, N is one digit from 2 to 6
    token  := modifier | key
    modifier := ctrl|control  opt|option|alt  shift  cmd|command  fn
                (not fn: an optional left or right prefix: leftCtrl, rightCmd)
    key    := a-z  0-9  space  return  tab  delete  left right up down  f1-f12
              minus equals comma period slash semicolon quote backslash bracketleft bracketright grave

`esc` is reserved (cancel) and `capslock` is refused. Examples: `fn+space`, `space+k`, `opt+shift+f4`, `rightCmd+rightOpt`, `f5`, `opt*3`, `opt*3+hold`, `rightOpt*2`.

Old chords keep their meaning: `rightOpt+rightCmd`, `ctrl+opt+space`, `fn`, `ctrl+opt`.

Canonical spelling (stable): modifiers in the order `ctrl`, `opt`, `shift`, `cmd`, `fn`, then the keys sorted by name. A tap is `token*N` or `token*N+hold`. The helper always writes it (`rightOpt+rightCmd`, `fn+space`, `k+space`). The web page rewrites every chord into it. The parser accepts any order and the aliases. One token per modifier family: `leftCtrl+rightCtrl` is a duplicate.

Constants (`Timing` in `TapCounter.swift`):

| Name | Value | Meaning |
| --- | --- | --- |
| `tapMaxPress` | 300 ms | A press shorter than this is a tap. 299 ms is short, 300 ms is not. |
| `tapMaxGap` | 350 ms | The next press must come less than this after the last release. 349 ms continues, 350 ms starts again. |
| `captureTapEnd` | 700 ms | Capture: a tap sequence ends this long after the last release. |
| `captureHoldAfter` | 300 ms | Capture, auto mode: a single token held this long is a hold. |
| arm delay | 80 ms dictate, 200 ms talk | Modifier-only holds only. |

Error codes of the parser. Extend, never rename. The fixture file lists a case for each.

| Code | Case |
| --- | --- |
| `chord_empty` | No token. |
| `chord_unknown_token` | A word that is not in the grammar (`banana`, `f13`, `enter`, a bare `hold`). |
| `chord_duplicate_modifier` | One modifier twice (`ctrl+ctrl`, `cmd+rightCmd`, `leftCtrl+rightCtrl`). |
| `chord_duplicate_token` | One key twice (`a+a`). |
| `chord_too_many_tokens` | 5 tokens or more in a hold. |
| `chord_reserved_key` | `esc` or `escape`. |
| `chord_unsupported_key` | `capslock`. |
| `chord_bad_side` | A side prefix on `fn`. |
| `chord_bad_tap_count` | `opt*1`, `opt*7`, `opt*x`, `opt*`, `opt*03`, `opt*3*2`. |
| `chord_tap_one_token` | A tap with a second token (`opt*3+shift`, `shift+opt*3`). |

`chord_two_keys` and `chord_key_needs_modifier` are retired: they are no longer an error.

`typesText` (`Chord.typesText`): true when the chord has no modifier and has a key that types text (letters, digits, space, punctuation, return, tab, delete). F keys and arrows do not. The page must warn: these keys also type into the app in front.

Conflicts (`Chord.conflicts(with:)`, symmetric, side-aware: a sideless modifier matches either side):

| Result | Meaning |
| --- | --- |
| `same` | Using one uses the other (equal token sets, or two taps of one token with one count). The helper refuses the pair (`chord_conflict`). The page refuses it too. |
| `shadowed` | The token set of one chord is inside the other (`rightOpt` and `rightOpt+rightCmd`), or two taps of one token have different counts. Warn. |
| `overlap` | A tap and a hold use the same token (`opt*3` and `ctrl+opt`). Warn. |
| `none` | Anything else. A modifier-only hold and a hold with a key never conflict: another key cancels the modifier-only hold. |

Defaults: dictate `rightOpt+rightCmd`, talk `ctrl+opt`.

## Hold rules

- Fn is read from modifier-change events only (the Fn flag). The Fn flag that macOS puts on arrow and F key events is never read. So `fn+space` works, `fn+left` means Fn really is held, and the arrow key alone is not Fn.
- A modifier-only hold arms after its modifiers have been down alone for 80 ms (dictate) or 200 ms (talk). A shorter press sends nothing.
- Any other key, or another modifier, while a modifier-only hold is active sends `cancel`. Esc cancels any chord.
- Releasing one of the chord modifiers sends `up`.
- After a `cancel` or an `up`, no modifier-only hold starts until every modifier is up.
- A hold with a key (`fn+space`, `space+k`, `ctrl+opt+space`) has no arm delay. It starts when all its tokens are down, in any order, and the modifiers held are exactly its modifier tokens (an extra modifier means a system shortcut, so the chord does not start). It sends `up` when any token goes up. Other keys do not cancel it.
- A tap sequence (`opt*3`) counts presses of one token. Each press must be shorter than 300 ms. The gap from one release to the next press must be less than 350 ms. Another key or modifier in between, or another modifier held during the press, resets the count. A long press resets it.
- Without `+hold`, a tap sequence is a toggle: the Nth release sends `down` and the chord stays on. The next full sequence sends `up`. Esc, a reset or a new `configure` sends `cancel`.
- With `+hold` (`opt*3+hold`) the Nth press sends `down` at its key down and `up` at its release, however long it is. This is push-to-talk. Other keys do not cancel it.
- Only one chord is active at a time. A second chord waits until the first one ends. A latched toggle blocks the other chord until it is turned off.
- If the tap is turned off by macOS (slow callback, Secure Event Input), the helper turns it on again and cancels any chord.
- The helper restarts with no chords. Orbit.app sends the last `configure` again after a restart.

## Swallowing

The helper stops the plain keys of an active chord from typing into the app in front. It needs an active event tap, which needs Accessibility. With no Accessibility it uses a listen-only tap, `swallow` is false, and the keys also type. A rule that applies:

- A key of a hold is swallowed (key down, auto-repeat and key up) when the chord has modifier tokens and exactly those modifiers are down (so Fn+Space swallows Space), or when the chord is active, or when this key press completes the chord.
- A key of a hold with no modifier (`space+k`) is swallowed only when it completes the chord. The first key types.
- A key of a tap sequence (`space*3`) is swallowed only on the press that completes the sequence (the Nth). The first presses type.
- A modifier is never swallowed: a modifier-only hold and a tap on a modifier swallow nothing.
- The key up and the repeats of a swallowed key down are swallowed too. A key up is never swallowed when its key down passed.
- Nothing is swallowed while Secure Event Input is on, during a chord capture, for the helper's own synthetic keys, or when the tap is listen-only.
- Esc is never swallowed.
- On any doubt the event passes. The helper never blocks a system shortcut: a chord with an extra modifier down does not match.

What still types: the first key of `space+k`, the first taps of `space*3`, a key of a chord whose release order lets the first press through (`space` pressed before `fn` in `fn+space`), and everything when `swallow` is false. A swallowed key press that does not complete a sequence (a long press as the Nth tap) is lost.

## Chord capture

- `captureChord` turns on the event tap if it is off, stops the hold machine, and records. A capture swallows no key.
- `mode` `hold`: records the tokens held at the peak (up to 4, any mix of modifiers and keys). It ends on the first release. A 5th token press is ignored and gives `error` `capture_too_many`. Both sides of one modifier count as one token.
- `mode` `tap`: records presses of ONE token with the tap rules above. Each completed tap sends `captureTap`. A different token starts again with `captureTap` count 0. It ends 700 ms after the last release with `token*N`, or `token*N+hold` when the last press was held for 300 ms or more. A 7th tap is ignored with `capture_too_many`. A count of 1 gives `capture_single_tap`.
- `mode` `auto` (default): it is a hold when a second token joins, or when a single token is held for 300 ms or more. A single quick tap switches to tap counting. A single tap that stays single for 700 ms gives `capture_single_tap`.
- `capture_single_tap` sends an `error` event and then `captureCancelled`. The helper never saves a one-tap chord.
- The side of a modifier comes from its key code. Both sides of one modifier in a hold give no side (`cmd`). `fn` has no side. A tap keeps the side of the key that was pressed (`rightOpt*3`).
- Fn is read from modifier-change events only, so `fn+space` and `fn+f5` record with Fn held. An arrow key alone records as the arrow.
- Esc cancels and is never part of a chord. No result in 15 s cancels, also in the middle of a tap sequence. After the end, the helper puts the hold machine back.
- `captureReady` follows the install of the tap. After it, every change of the held keys sends `capturePressed`.
- The result is always `captured` with the canonical chord of grammar v2.

## How insert works

1. No Accessibility permission: copy to the clipboard, reason `no_accessibility`.
2. A secure (password) field is focused: refuse, reason `secure_field`. The text goes to the clipboard so the owner can paste it by hand. The check runs again after the next step.
3. Wait up to 0.8 s for Cmd, Opt, Ctrl and Shift to be up. If one stays down: clipboard, reason `modifiers_held`.
4. Write through Accessibility (selected text) in a text field. The helper checks that the value changed.
5. Else paste: save the clipboard, put the text on it (marked transient and concealed), press Cmd+V, and restore the clipboard 0.5 s later. A concealed clipboard (a copied secret) is cleared, not restored.
6. If the paste event cannot be posted: clipboard, reason `paste_failed`.

Orbit itself in front is allowed (no special case).

## Permissions

| Permission | Needed for | Prompt |
| --- | --- | --- |
| Input Monitoring | The event tap (every chord, Esc, other keys). | `CGRequestListenEventAccess`, only on `requestPermissions`. |
| Accessibility | Making the tap active, so it can swallow the keys of an active chord (`swallow`). Reading the focused field, writing into it, posting Cmd+V. | `AXIsProcessTrustedWithOptions` with prompt, only on `requestPermissions`. |

The helper never changes the privacy database. It reads the two values with `CGPreflightListenEventAccess` and `AXIsProcessTrusted`.

## What the helper never does

- It never logs or prints typed text, transcripts or key codes.
- It never records keys outside a capture: the tap sees key codes to run the state machine, and nothing leaves the process except `hold` events. During a capture the helper sends the names of the held keys (`capturePressed`) and the final chord. The person asked for the capture.
- It never uses the microphone, the network or a window.
- It never changes a key. It only drops (swallows) the plain keys of an active chord, with an active tap, by the rules in Swallowing. With no Accessibility the tap is listen-only and drops nothing.
- It never prompts for a permission unless the command `requestPermissions` arrives.

## Hardware checklist (the owner does this)

An agent must not run these: they need the keyboard and a real app in front.

1. Build: `sh scripts/build-app.sh`. Open `core/target/debug/bundle/macos/Orbit.app`.
2. In the Orbit voice settings press the button that requests permissions (the web side sends `requestPermissions`). Allow Orbit under System Settings > Privacy & Security > Input Monitoring and Accessibility. If a second entry `orbit-keys` appears, allow it too. Quit and open Orbit again if macOS asks.
3. Hold Right Cmd + Right Opt for a moment. The web side must show a `hold down` (the mic indicator). Let go: `up`.
4. Tap Right Cmd + Right Opt for less than 80 ms. Nothing may start.
5. Hold Ctrl + Opt (talk). Press any letter while holding. The hold must cancel.
6. Hold a chord and press Esc. The hold must cancel.
7. Open TextEdit, click in a document, dictate a sentence. The text must appear at the cursor. The old clipboard content must be back after one second.
8. Open Safari or Chrome, click a text field on a page, dictate. The text must appear (this tests the paste path).
9. Click a password field (for example the Wi-Fi password sheet or a web login). Dictate. Nothing may be typed. The text is on the clipboard.
10. Revoke Accessibility, dictate: nothing is typed, the text is on the clipboard, the indicator says so, and the voice settings show the missing permission.
11. Quit Orbit. Run `pgrep -fl orbit-keys`. It must print nothing.

Chord capture (ADR-018, ADR-039). Open Orbit, go to Settings > Voice, and use the Record button of Dictate. Do not use Orbit shortcuts while you test.

12. Click Record. The field must say "Starting..." at once, then "Press and hold your keys". Hold Right Cmd + Right Option. While you hold, the key caps must show the keys you hold, as you press each one (no wait for the release). Let go. The field must say "Saved: Right Option + Right Cmd" with an Undo button, and Dictate must use it. Orbit must not run a shortcut (no new chat, no menu). Click Undo: the old chord must come back.
13. Click Record and hold Cmd + Space. The page must not open Spotlight search inside Orbit. Before it saves, a warning about Spotlight must show with "Use anyway" and Cancel. Press Cancel: nothing changes. (macOS itself may still open Spotlight: this is why the warning exists.)
14. Click Record and hold Ctrl + Opt + Space. The caps must show `Ctrl`, `Option`, `Space` as you press them, and the chord saves with no warning.
15. Click Record, hold Fn (Globe), and let go. The field must save `Fn` and show the Globe key hint. If the emoji picker opens, set "Press Globe key to" to Do Nothing in System Settings > Keyboard.
16. Click Record, then press Esc. The field must go back to the saved chord. Click Record and wait 15 s. The field must say "Timed out. Click Record to try again."
17. Click Record twice. The second click (the button says Cancel) must cancel.
18. Click each preset chip in both rows. A chip that the other row uses must be grey, and a tooltip must say "used by ...". Try to record the other row's chord in this row: the field must refuse, keep listening, keep the old value, and offer "Swap with Talk" (or Dictate). Click Swap: both rows must change.
19. Record a chord that overlaps the other row, for example Right Option while Dictate is Right Option + Right Cmd. A warning with plain words must show, and "Use anyway" must save it.
20. Revoke Input Monitoring. The banner "Orbit cannot hear keys yet." must show above the chord rows and Record must be off with a hint. Click "Allow in System Settings". System Settings must open on the Input Monitoring page. Allow Orbit, return: the banner must go away within about 2 s.
21. Click Record, then quit the helper from Terminal (`pkill -f orbit-keys`). The field must leave "Press and hold your keys" within about 1 s with the words "Orbit lost its key helper", not after 15 s. The helper restarts by itself: Record must work again after a few seconds.
22. Open Orbit, then click Record in the first second after the app opens (before sign-in settles). The click must wait ("Starting...") and then use the native helper, never the browser path. Do the same after a restart of the helper.
23. Click Start test in the Test row and hold the Talk chord, then the Dictate chord. The key caps of the held chord must light while you hold and go dark on release. No microphone indicator may show. Click Stop test: a Talk hold must use the microphone again.
24. While a capture runs, press Cmd+Q, Cmd+W and Cmd+H. Orbit must not quit, close, or hide, and the helper must not crash. (Not verified by an agent: menu keys may still reach the app, because a capture swallows no key. Write down what you see.)
25. Narrow the window to 375 px wide. The chord rows and chips must wrap with no sideways scroll.
26. Open the Orbit page in a plain browser tab (no app). Record must use browser keys, and the hint must say Fn needs a chip. Test must be off with the words "Needs the Orbit app".

Chord grammar v2 (ADR-041). Use a test chord on Talk. Allow Accessibility for Orbit first, so `swallow` is true. Open TextEdit with an empty document in front.

27. Set Talk to `fn+space` (record it: hold Fn and Space). Hold Fn, then press Space. The mic indicator must show, and no space may appear in TextEdit. Let go of Space: the hold must end. Press Space alone: a space must type. Try the other order (Space, then Fn): the first space may type, and the hold must start when Fn goes down.
28. Press an arrow key alone and an F key alone with Talk set to `fn`. Nothing may start (the Fn flag on these keys is not Fn). Hold Fn: the hold starts. Compare with a Mac keyboard that has a Globe key and with an external keyboard. Write down which keyboards work.
29. Record `space+k` (hold Space and K together). The page must warn that the keys also type. Hold Space, then K: the K must not type, and the mic must show. Type a normal sentence with spaces and the letter K: nothing may start unless both keys are down at once.
30. Record `opt+shift+f4` and `rightCmd+rightOpt+space` and use each: a hold starts when all keys are down in any order, and ends when one is let go. With a fourth modifier added the chord must not start (for example Cmd+Space must still open Spotlight when the chord is `space+k`).
31. Record `opt*3` with mode tap: tap Option three times quickly. The capture must show the count 1, 2, 3 and then save `leftOpt*3` (the side is the side you pressed; the page may drop the side). Use it: tap Option three times. The mic must start and stay on. Tap three times again: the mic must stop. Press Esc while it is on: it must stop.
32. Tap Option three times slowly (about half a second between taps): nothing may start. Press a letter between the taps: nothing may start. Hold Option for half a second between taps: nothing may start.
33. Record `opt*3+hold`: tap twice, then hold Option on the third press. The mic must start at the third press and stop when you let go of Option.
34. Record `space*3` with mode tap. Tap Space three times in TextEdit: the first two spaces type and the third must not. Write down what you see: this is the known limit of key taps.
35. In mode hold press five keys: the fifth must be ignored and the page must show the `capture_too_many` message. In mode auto tap Option once and wait: the page must show the `capture_single_tap` message and no chord must save.
36. Turn Accessibility off for Orbit and use `fn+space`: the keys now type too, the page must show the warning from `swallow:false`, and the hold must still start.
37. Focus a password field (Secure Event Input is on) and press the chord: nothing must be swallowed. Write down what happens.
38. Press the Globe key alone with Talk set to `fn`: check that the emoji picker does not open (set "Press Globe key to" to Do Nothing).

## Known limits

- Secure Event Input (a focused password field, some terminals) can stop the event tap. Holds then do not arrive until it ends.
- A modifier-only hold such as `ctrl+opt` is also a normal keyboard state in other apps. The 200 ms delay and the cancel rule keep most clashes away, but a slow typist can start a hold by accident.
- `fn` is the Globe key on new keyboards. macOS can map a press to the emoji picker or to Apple dictation. Turn those off in System Settings > Keyboard.
- The event tap is not run by the automated tests (it needs the permissions and a real keyboard). The pure machine, the recorder and the parser are.
- Modifiers cannot be swallowed, and the first presses of a key tap and the first key of a chord with no modifier type into the app. Choose a chord with a modifier when you must not type.
- The helper cannot know if a key of a hold is the start of a longer word: `ctrl+j+k` swallows `j` as soon as Ctrl is down.
