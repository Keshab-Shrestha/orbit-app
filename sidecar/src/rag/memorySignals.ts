// @effect-diagnostics nodeBuiltinImport:off -- Stable local identifiers keep the existing decision history valid.
import { createHash } from "node:crypto";

export const fold = (text: string) =>
  text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export const temporary =
  /\b(?:this (?:chat|conversation|session|turn|task|time) only|only (?:for|in) this (?:chat|conversation|session|turn|task)|just (?:this once|for now)|(?:do not|don['’]t) (?:store|remember|save|share|recall)|off the record|temporary context)\b/i;
export const marker =
  /^(decision|architecture decision|architectural decision|adr|constraint|next step|goal|preference|agent memory)(?: \[([^\]\n]{1,60})\])?:\s*([\s\S]+)/i;
const topics: [string, RegExp][] = [
  ["Theme", /\b(?:themes?|dark mode|light mode|colo[u]?rs?|golden|purpl(e|ish))\b/i],
  [
    "Response style",
    /\b(?:answers?|replies|responses?|concise|brief|detailed|bullet points?|verbosity)\b/i,
  ],
  ["Interface", /\b(?:layout|interface|sidebar|dock|menu bar|clutter|outline|visual design)\b/i],
  ["Platform", /\b(?:macos|mac first|mac-first|linux|windows|ios|android)\b/i],
  [
    "Workflow",
    /\b(?:workflow|rebuild|restart|testing|tests|approvals?|delegation|autonom(?:y|ous|ously)|existing functionality|important decisions|bring .* attention)\b/i,
  ],
];

export function signal(text: string) {
  const body = text.trim();
  if (temporary.test(body)) return null;
  const match = marker.exec(body);
  if (match) {
    const architecture = /^(?:architectur(?:e|al) decision|adr)$/i.test(match[1]!);
    const kind = architecture ? "decision" : match[1]!.toLowerCase();
    const field = match[2]?.trim();
    if (!match[3]!.trim() || (kind === "agent memory" && !field)) return null;
    return {
      kind,
      field,
      value: match[3]!.trim(),
      title: (architecture ? "Decision" : match[1]!) + (field ? " · " + field : ""),
    };
  }
  if (
    body.length > 300 ||
    /[\n\r?\x60]|https?:\/\//i.test(body) ||
    !/^(?:(?:actually|correction|from now on)[,:]?\s+)?(?:i (?:prefer|always prefer|like|dislike|don['’]t like|do not like|no longer want|want you to always)|my preference is|(?:please )?(?:always|never)|(?:please )?(?:keep|preserve) (?:the )?existing)\s+/i.test(
      body,
    )
  )
    return null;
  const field = topics.find(([, pattern]) => pattern.test(body))?.[0];
  return field ? { kind: "preference", field, value: body, title: "Preference · " + field } : null;
}

type Source = { id: string; version: string; date: string; body: string };
export type Choice = {
  topic: string;
  fingerprint: string;
  selected: string;
  shared: number;
  verified: number | null;
};
export function consolidate<T extends Source>(
  entries: readonly T[],
  choices: readonly Choice[],
  now: number,
) {
  const groups = new Map<
    string,
    { title: string; kind: string; agent?: string | undefined; entries: T[] }
  >();
  for (const entry of entries) {
    const item = signal(entry.body);
    if (!item) continue;
    const topic = digest(fold(item.title) + (item.field ? "" : "\n" + fold(item.value)));
    const group = groups.get(topic) ?? {
      title: item.title,
      kind: item.kind,
      agent: item.kind === "agent memory" ? item.field : undefined,
      entries: [] as T[],
    };
    group.entries.push(entry);
    groups.set(topic, group);
  }
  const index = new Map(choices.map((c) => [c.topic, c]));
  return [...groups].map(([topic, group]) => {
    const fingerprint = digest(JSON.stringify(group.entries.map((e) => [e.id, e.version, e.body])));
    const choice = index.get(topic);
    const valid =
      !!choice &&
      choice.fingerprint === fingerprint &&
      group.entries.some((e) => e.id === choice.selected);
    const hidden = choice?.selected === "";
    const distinct = new Map<string, T & { occurrences: number }>();
    for (const e of group.entries) {
      const key = fold(signal(e.body)!.value).replace(/[.!]+$/, "");
      const old = distinct.get(key);
      if (!old || choice?.selected === e.id)
        distinct.set(key, { ...e, occurrences: (old?.occurrences ?? 0) + 1 });
      else old.occurrences++;
    }
    const conflict = !hidden && !valid && (distinct.size > 1 || !!choice);
    const suggested = group.kind === "preference" || group.kind === "agent memory";
    const current = valid
      ? group.entries.find((e) => e.id === choice.selected)!
      : group.entries[0]!;
    const verified = valid ? choice.verified : null;
    const stale = now - (verified ?? Date.parse(current.date)) >= 90 * 86400000;
    const pending = !hidden && !conflict && ((suggested && !valid) || stale);
    const selected = hidden || conflict || pending ? "" : current.id;
    return {
      ...group,
      entries: [...distinct.values()],
      topic,
      fingerprint,
      selected,
      hidden,
      conflict,
      pending,
      stale,
      verified,
      confidence: hidden
        ? "Excluded"
        : conflict
          ? "Conflicting"
          : valid
            ? "Confirmed"
            : suggested
              ? "Suggested"
              : "Explicit",
      shared: !!selected && valid && choice.shared === 1 && group.kind !== "preference",
    };
  });
}
