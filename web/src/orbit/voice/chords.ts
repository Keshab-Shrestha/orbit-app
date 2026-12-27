// Chord strings shared with the native helper (grammar v2, ADR-041). An exact port of `Chord.swift`,
// `ChordParser.swift` and `ChordConflict.swift`. The shared fixture
// `mac-helpers/orbit-keys/Tests/chord-fixtures.json` is read by both test suites.
//
//   chord  := hold | tap
//   hold   := token ('+' token){0,3}      1 to 4 tokens, any mix of modifiers and keys, no modifier needed
//   tap    := token '*' N ('+hold')?      ONE token, N is one digit from 2 to 6
//   Modifiers: ctrl|control, opt|option|alt, shift, cmd|command, fn. A side prefix (left/right) is allowed, but not on fn.
//   Keys: a-z 0-9 space return tab delete left right up down f1-f12 minus equals comma period slash semicolon quote
//         backslash bracketleft bracketright grave. `esc` is reserved. `capslock` is refused.
//   Canonical order: ctrl, opt, shift, cmd, fn, then the keys sorted by name. A tap is `token*N` or `token*N+hold`.

export const DEFAULT_TALK_CHORD = "ctrl+opt";
export const DEFAULT_DICTATE_CHORD = "rightOpt+rightCmd";

export const MAX_HOLD_TOKENS = 4;
export const TAP_COUNT_MIN = 2;
export const TAP_COUNT_MAX = 6;

export type ModifierName = "ctrl" | "opt" | "shift" | "cmd" | "fn";
export type Side = "any" | "left" | "right";

/** Canonical order of modifiers. */
export const MODIFIER_ORDER: readonly ModifierName[] = ["ctrl", "opt", "shift", "cmd", "fn"];

const MODIFIER_ALIASES: Readonly<Record<string, ModifierName>> = {
  ctrl: "ctrl",
  control: "ctrl",
  opt: "opt",
  option: "opt",
  alt: "opt",
  shift: "shift",
  cmd: "cmd",
  command: "cmd",
  fn: "fn",
};
const MODIFIER_WORD: Readonly<Record<ModifierName, string>> = { ctrl: "Ctrl", opt: "Opt", shift: "Shift", cmd: "Cmd", fn: "Fn" };

const F_KEYS = Array.from({ length: 12 }, (_, i) => `f${i + 1}`);
const KEY_NAMES: ReadonlySet<string> = new Set([
  ..."abcdefghijklmnopqrstuvwxyz0123456789",
  "space",
  "return",
  "tab",
  "delete",
  "left",
  "right",
  "up",
  "down",
  ...F_KEYS,
  "minus",
  "equals",
  "comma",
  "period",
  "slash",
  "semicolon",
  "quote",
  "backslash",
  "bracketleft",
  "bracketright",
  "grave",
]);
/** Keys that cannot type text: arrows and F keys. */
const NON_TEXT_KEYS: ReadonlySet<string> = new Set(["left", "right", "up", "down", ...F_KEYS]);

/** The codes match `ChordError.code` in Swift. `chord_two_keys` and `chord_key_needs_modifier` are retired. */
export type ChordErrorCode =
  | "chord_empty"
  | "chord_unknown_token"
  | "chord_duplicate_modifier"
  | "chord_duplicate_token"
  | "chord_too_many_tokens"
  | "chord_reserved_key"
  | "chord_unsupported_key"
  | "chord_bad_side"
  | "chord_bad_tap_count"
  | "chord_tap_one_token";

const REASONS: Readonly<Record<ChordErrorCode, (token: string) => string>> = {
  chord_empty: () => "Press or type at least one key.",
  chord_unknown_token: (token) => `"${token}" is not a key Orbit knows. Use a letter, a digit, a modifier, Space, an arrow or F1 to F12.`,
  chord_duplicate_modifier: () => "Each modifier can be used once. Remove the extra one.",
  chord_duplicate_token: () => "Each key can be used once. Remove the extra one.",
  chord_too_many_tokens: () => "Up to 4 keys. Remove one.",
  chord_reserved_key: () => "Esc is used to cancel. Pick another key.",
  chord_unsupported_key: () => "Caps Lock cannot be used. Pick another key.",
  chord_bad_side: () => "Fn has no left or right side. Use plain Fn.",
  chord_bad_tap_count: () => "Tap a key 2 to 6 times, for example Option*3.",
  chord_tap_one_token: () => "A tap uses one key, for example Option*3. Remove the others, or hold the keys instead.",
};

/** Plain words for the capture codes of the helper (not parser codes). */
export const SINGLE_TAP_MESSAGE = "One tap is not enough. Hold your keys, or tap the same key again.";
export const TOO_MANY_KEYS_NOTICE = "Up to 4 keys.";
export const BAD_CAPTURE_MODE_MESSAGE = "Orbit could not use that recording mode. Pick Hold keys, Tap a key or Auto, then click Record.";

export interface ChordToken {
  /** Canonical spelling: `ctrl`, `rightOpt`, `fn`, `space`. */
  readonly name: string;
  readonly kind: "modifier" | "key";
  readonly modifier: ModifierName | null;
  readonly side: Side;
}

/** A parsed chord. `tokens` are in canonical order. */
export interface ParsedChord {
  readonly canonical: string;
  readonly tokens: readonly ChordToken[];
  readonly isTap: boolean;
  /** 0 for a hold, else 2 to 6. */
  readonly tapCount: number;
  readonly holdAfterTap: boolean;
  /** True when the chord has no modifier and a key that types text. */
  readonly typesText: boolean;
}

export type ChordCheck =
  | { readonly ok: true; readonly chord: ParsedChord }
  | { readonly ok: false; readonly code: ChordErrorCode; readonly message: string };

/** Thrown inside the parser, caught in `parseChord`. */
class ParseFailure {
  constructor(
    readonly code: ChordErrorCode,
    readonly token = "",
  ) {}
}

const stripSeparators = (text: string) => text.replace(/[ \-_]/g, "");

/** Lower case, without spaces, `-` and `_`. A `*` keeps what follows as typed (only spaces go). */
function clean(part: string): string {
  const lower = part.toLowerCase();
  const star = lower.indexOf("*");
  if (star < 0) return stripSeparators(lower);
  return stripSeparators(lower.slice(0, star)) + lower.slice(star).replace(/ /g, "");
}

function modifierToken(modifier: ModifierName, side: Side): ChordToken {
  const realSide = modifier === "fn" ? "any" : side;
  const name = realSide === "any" ? modifier : `${realSide}${MODIFIER_WORD[modifier]}`;
  return { name, kind: "modifier", modifier, side: realSide };
}
const keyToken = (name: string): ChordToken => ({ name, kind: "key", modifier: null, side: "any" });

function parseToken(token: string): ChordToken {
  let name = token;
  let side: Side = "any";
  if (name.startsWith("left") && MODIFIER_ALIASES[name.slice(4)] !== undefined) {
    side = "left";
    name = name.slice(4);
  } else if (name.startsWith("right") && MODIFIER_ALIASES[name.slice(5)] !== undefined) {
    side = "right";
    name = name.slice(5);
  }
  const modifier = MODIFIER_ALIASES[name];
  if (modifier !== undefined) {
    if (side !== "any" && modifier === "fn") throw new ParseFailure("chord_bad_side", token);
    return modifierToken(modifier, side);
  }
  if (KEY_NAMES.has(name)) return keyToken(name);
  if (name === "esc" || name === "escape") throw new ParseFailure("chord_reserved_key");
  if (name === "capslock") throw new ParseFailure("chord_unsupported_key");
  throw new ParseFailure("chord_unknown_token", token);
}

function sortTokens(tokens: readonly ChordToken[]): ChordToken[] {
  const rank = (token: ChordToken) => (token.kind === "modifier" ? MODIFIER_ORDER.indexOf(token.modifier!) : 100);
  return [...tokens].sort((a, b) => {
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    return a.kind === "key" ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : 0;
  });
}

function build(tokens: readonly ChordToken[], tapCount: number, holdAfterTap: boolean): ParsedChord {
  const sorted = sortTokens(tokens);
  const isTap = tapCount >= TAP_COUNT_MIN;
  const body = sorted.map((token) => token.name).join("+");
  const hasModifier = sorted.some((token) => token.kind === "modifier");
  return {
    canonical: isTap ? `${body}*${tapCount}${holdAfterTap ? "+hold" : ""}` : body,
    tokens: sorted,
    isTap,
    tapCount,
    holdAfterTap,
    typesText: !hasModifier && sorted.some((token) => token.kind === "key" && !NON_TEXT_KEYS.has(token.name)),
  };
}

function parseTap(parts: readonly string[]): ParsedChord {
  const hold = parts.length === 2 && parts[1] === "hold";
  if (!(parts.length === 1 || hold) || !parts[0]!.includes("*")) throw new ParseFailure("chord_tap_one_token");
  const pieces = parts[0]!.split("*");
  if (pieces.length !== 2) throw new ParseFailure("chord_bad_tap_count");
  const token = parseToken(pieces[0]!);
  // N is one digit, 2 to 6: no sign, no leading zero, no space.
  if (!/^[2-6]$/.test(pieces[1]!)) throw new ParseFailure("chord_bad_tap_count");
  return build([token], Number(pieces[1]), hold);
}

const sameFamily = (a: ChordToken, b: ChordToken) =>
  a.kind === b.kind && (a.kind === "modifier" ? a.modifier === b.modifier : a.name === b.name);

function parseThrowing(text: string): ParsedChord {
  const parts = text
    .split("+")
    .map(clean)
    .filter((part) => part !== "");
  if (parts.length === 0) throw new ParseFailure("chord_empty");
  if (parts.some((part) => part.includes("*"))) return parseTap(parts);
  const tokens: ChordToken[] = [];
  for (const part of parts) {
    const token = parseToken(part);
    if (tokens.some((seen) => sameFamily(seen, token)))
      throw new ParseFailure(token.kind === "modifier" ? "chord_duplicate_modifier" : "chord_duplicate_token");
    tokens.push(token);
  }
  if (tokens.length > MAX_HOLD_TOKENS) throw new ParseFailure("chord_too_many_tokens");
  return build(tokens, 0, false);
}

/** Parses a chord typed or captured. Returns it in canonical order, or a short reason with a stable code. */
export function parseChord(input: string): ChordCheck {
  try {
    return { ok: true, chord: parseThrowing(input) };
  } catch (error) {
    if (error instanceof ParseFailure) return { ok: false, code: error.code, message: REASONS[error.code](error.token) };
    throw error;
  }
}

/** The chord in canonical order, or the text unchanged when it does not parse (a stored value may be old). */
export function canonicalChord(input: string): string {
  const checked = parseChord(input);
  return checked.ok ? checked.chord.canonical : input;
}

export interface ChordPreset {
  readonly chord: string;
  readonly label: string;
}

/** Safe chords, offered as chips. Both Talk and Dictate offer the same list. Any other chord is allowed through Record. */
export const CHORD_PRESETS: readonly ChordPreset[] = [
  { chord: "rightOpt+rightCmd", label: "Right Cmd + Right Option" },
  { chord: "ctrl+opt", label: "Ctrl + Option" },
  { chord: "rightOpt", label: "Right Option" },
  { chord: "rightCmd", label: "Right Cmd" },
  { chord: "fn", label: "Fn" },
];

/** Shown under a chord that uses Fn. macOS gives the Globe key other jobs by default. */
export const FN_HINT =
  "On a Mac with a Globe key: open System Settings > Keyboard and set \"Press Globe key to\" to Do Nothing. Then Orbit hears Fn.";

/** The preset with exactly these keys (same sides), if any. */
export function presetFor(chord: string): ChordPreset | undefined {
  const canonical = canonicalChord(chord);
  return CHORD_PRESETS.find((preset) => preset.chord === canonical);
}

const WORDS: Readonly<Record<string, string>> = {
  ctrl: "Ctrl",
  opt: "Option",
  cmd: "Cmd",
  fn: "Fn",
  shift: "Shift",
  minus: "-",
  equals: "=",
  comma: ",",
  period: ".",
  slash: "/",
  semicolon: ";",
  quote: "'",
  backslash: "\\",
  bracketleft: "[",
  bracketright: "]",
  grave: "`",
};

/** Words for one token: `rightOpt` is "Right Option", `f5` is "F5". */
export function tokenLabel(token: string): string {
  const side = /^(left|right)(ctrl|opt|shift|cmd)$/i.exec(token);
  const name = (side ? side[2]! : token).toLowerCase();
  const word = WORDS[name] ?? name.replace(/^./, (c) => c.toUpperCase());
  return side ? `${side[1]!.toLowerCase() === "left" ? "Left" : "Right"} ${word}` : word;
}

/** Words for a chord: "Right Option + Right Cmd", "Option × 3", "Option × 3 (hold)". */
export function chordLabel(chord: string): string {
  const checked = parseChord(chord);
  if (checked.ok && checked.chord.isTap) {
    const { tokens, tapCount, holdAfterTap } = checked.chord;
    return `${tokenLabel(tokens[0]!.name)} × ${tapCount}${holdAfterTap ? " (hold)" : ""}`;
  }
  return chord.split("+").map(tokenLabel).join(" + ");
}

export type ChordConflict = "same" | "shadowed" | "overlap" | "none";

/** Same family, or the same key. A sideless modifier matches either side. */
function tokensMatch(a: ChordToken, b: ChordToken): boolean {
  if (a.kind === "key" || b.kind === "key") return a.kind === b.kind && a.name === b.name;
  return a.modifier === b.modifier && (a.side === "any" || b.side === "any" || a.side === b.side);
}
/** Every token of `small` matches a token of `big`. */
const covers = (big: readonly ChordToken[], small: readonly ChordToken[]) => small.every((s) => big.some((b) => tokensMatch(b, s)));
const isModifierOnly = (chord: ParsedChord) => chord.tokens.every((token) => token.kind === "modifier");

/** Symmetric and side-aware. Same rules as `Chord.conflicts(with:)`. */
export function conflictOf(a: ParsedChord, b: ParsedChord): ChordConflict {
  if (a.isTap && b.isTap) {
    if (!tokensMatch(a.tokens[0]!, b.tokens[0]!)) return "none";
    return a.tapCount === b.tapCount ? "same" : "shadowed";
  }
  if (!a.isTap && !b.isTap) {
    if (isModifierOnly(a) !== isModifierOnly(b)) return "none";
    const inside = covers(b.tokens, a.tokens);
    const outside = covers(a.tokens, b.tokens);
    if (inside && outside && a.tokens.length === b.tokens.length) return "same";
    return inside || outside ? "shadowed" : "none";
  }
  const [tap, hold] = a.isTap ? [a, b] : [b, a];
  return hold.tokens.some((token) => tokensMatch(tap.tokens[0]!, token)) ? "overlap" : "none";
}

/** How two chord strings relate. A chord that does not parse relates to nothing. */
export function chordConflict(a: string, b: string): ChordConflict {
  const [x, y] = [parseChord(a), parseChord(b)];
  return x.ok && y.ok ? conflictOf(x.chord, y.chord) : "none";
}

/** True when two chords are the same chord. The native helper refuses an equal pair. */
export const chordsConflict = (a: string, b: string) => chordConflict(a, b) === "same";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A plain-words warning for a `shadowed` or `overlap` pair, or null. `otherName` is the other row ("Dictate"). */
export function overlapWarning(chord: string, other: string, otherName: string): string | null {
  const [a, b] = [parseChord(chord), parseChord(other)];
  if (!a.ok || !b.ok) return null;
  const relation = conflictOf(a.chord, b.chord);
  if (relation === "overlap") {
    const [tap, hold] = a.chord.isTap ? [a.chord, b.chord] : [b.chord, a.chord];
    return `${chordLabel(tap.canonical)} and ${chordLabel(hold.canonical)} share ${tokenLabel(tap.tokens[0]!.name)}, so ${otherName} may start by accident.`;
  }
  if (relation !== "shadowed") return null;
  if (a.chord.isTap) {
    const [more, fewer] = a.chord.tapCount > b.chord.tapCount ? [a.chord, b.chord] : [b.chord, a.chord];
    return `Tapping ${chordLabel(more.canonical)} first taps ${plural(fewer.tapCount, "time")}, so ${otherName} may start by accident.`;
  }
  const [bigger, smaller] = a.chord.tokens.length > b.chord.tokens.length ? [a.chord, b.chord] : [b.chord, a.chord];
  return `Holding ${chordLabel(bigger.canonical)} also holds ${chordLabel(smaller.canonical)}, so a ${otherName} hold may start by accident.`;
}

const ORDINALS: Readonly<Record<number, string>> = { 2: "2nd", 3: "3rd", 4: "4th", 5: "5th", 6: "6th" };

/** One line that tells what a tap chord does, or null for a hold. */
export function tapExplanation(chord: ParsedChord): string | null {
  if (!chord.isTap) return null;
  const n = chord.tapCount;
  if (chord.holdAfterTap) return `Tap ${plural(n - 1, "time")}, then hold on the ${ORDINALS[n]} tap, release to stop.`;
  return `Tap ${tokenLabel(chord.tokens[0]!.name)} ${n} times to start. Tap ${n} times again to stop.`;
}

export const TYPING_WARNING = "These keys also type text in other apps while you use this shortcut.";
export const ACCESSIBILITY_LINE = "Allow Accessibility so Orbit can keep these keys from typing.";

/**
 * The typing warning of a chord, or null. It shows when the chord types text (`typesText`), when it is a tap of a key,
 * or when the helper cannot swallow keys (`swallow` false) and the chord has a key. `needsAccessibility` adds the fix.
 */
export function typingWarning(chord: ParsedChord, swallow: boolean | null): { text: string; needsAccessibility: boolean } | null {
  const hasKey = chord.tokens.some((token) => token.kind === "key");
  const show = chord.typesText || (chord.isTap && hasKey) || (swallow === false && hasKey);
  return show ? { text: TYPING_WARNING, needsAccessibility: swallow === false && hasKey } : null;
}
