import {macDesktop} from "../../lib/macDefaults";
import { createContext, use, useLayoutEffect, useSyncExternalStore } from "react";
import { BackgroundThreadContext } from "../../components/chat/backgroundThread";
import { ORBIT_PAGES } from "../orbitPages";

import type { SettingsPath } from "../../components/settings/settingsSections";

export const spokenSettings = {
  "/settings/general": "General",
  "/settings/appearance": "Appearance",
  "/settings/keybindings": "Keyboard",
  "/settings/voice": "Voice",
  "/settings/providers": "Models",
  "/settings/browser": "Agents",
  "/settings/projects": "Projects",
  "/settings/connections": "Connections",
  "/settings/secrets": "Secrets",
  "/settings/maintenance": "Privacy & security",
  "/settings/about": "About",
} satisfies Record<SettingsPath, string>;

export const destinations = [
  ...ORBIT_PAGES.map((page) => ({ label: page.label, path: page.path })),
  { label: "Git", path: "/git" },
  { label: "Pull requests", path: "/pull-requests" },
  // The pages had these names before. Keep the spoken names. Search does not list them.
  { label: "Source control", path: "/pull-requests", old: true },
  { label: "Agents", path: "/orbit/agents", old: true },
  { label: "Team", path: "/orbit/agents", old: true },
  { label: "Settings", path: "/settings" },
  ...(Object.keys(spokenSettings) as SettingsPath[]).map((path) => ({
    label: spokenSettings[path] + " settings",
    path,
  })),
  ...(macDesktop ? [{label:"Agent defaults",path:"/settings/browser" as const}, {label:"Agent defaults settings",path:"/settings/browser" as const}] : []),
  { label:"Agent browser settings",path:"/settings/browser" },
  { label:"Projects and code settings",path:"/settings/projects" },
  { label:"Channels and access settings",path:"/settings/connections" },
  { label:"Privacy and security settings",path:"/settings/maintenance" },
  { label: "Appearance", path: "/settings/appearance" },
  { label: "Usage", path: "/usage" },
] as const;

export function normalizeSpeech(text: string) {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "")
    .replace(/^(?:orbit,?\s+|please\s+)+/, "")
    .replace(/\s+/g, " ");
  // Restrict spelling variants to known commands. Keep dictated content literal.
  return normalized
    .replace(/^(?:which agents are (?:currently )?working|who is working),? and what(?:[’']s| is) taking the longest$/, "read team progress")
    .replace(/^(show|read) plug[- ]?in activit(?:y|ies)$/, "$1 plugin activity")
    .replace(
      /^(select|stop|confirm|cancel) plug[- ]in process( stop| \d+)?$/,
      "$1 plugin process$2",
    );
}

export function destinationFor(text: string) {
  const name = normalizeSpeech(text).match(
    /^(?:open|show|go to|take me to) (?:my |the )?(.+)$/,
  )?.[1];
  return destinations.find((entry) => entry.label.toLowerCase() === name);
}

export interface VoiceAction {
  available?: () => boolean;
  phrases: string[];
  prefix?: string;
  run: (value: string) => string | Promise<string>;
}

export const ActivityScope = createContext(false);
const foreground = new Set<readonly VoiceAction[]>();
const scopes = new Set<readonly VoiceAction[]>();
const replayScopes = new Set<readonly VoiceAction[]>();
export const replayActive = () => replayScopes.size > 0;

// Non-React scopes follow the same lifetime and replay restrictions as mounted views.
export function registerVoiceScope(actions: readonly VoiceAction[]) {
  scopes.add(actions);
  refreshCommands();
  return () => {
    scopes.delete(actions);
    refreshCommands();
  };
}

// Register only mounted actions. Resolve against the active context at execution time.
export function useVoiceActions(actions: readonly VoiceAction[], replay = false) {
  const background = use(BackgroundThreadContext);
  const inActivity = use(ActivityScope);
  useLayoutEffect(() => {
    if (background) return;
    if (inActivity) foreground.add(actions);
    const registry = replay ? replayScopes : scopes;
    registry.add(actions);
    refreshCommands();
    return () => {
      foreground.delete(actions);
      registry.delete(actions);
      refreshCommands();
    };
  }, [actions, replay, background, inActivity]);
}

// Observed Kokoro → Parakeet homophones. Only these complete read requests
// and a preview qualify. Never rewrite confirmations, names or dictated text.
const workerAliases = new Map([
  ["read walkers", "read workers"],
  ["read walker history", "read worker history"],
  ["read walker alerts", "read worker alerts"],
  ["resume walker", "resume worker"],
]);

export function currentVoiceAction(
  text: string,
  available = [...(replayActive() ? replayScopes : scopes)].flat(),
) {
  const heard = normalizeSpeech(text);
  const numbers = [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
  ];
  const extended=macDesktop?heard.replace(/^(inspect memory owner|inspect quiet assignment|pause process|resume process|stop process|review telegram delivery|review merged skill|merge into skill|restore checkpoint|restore handoff|read history result|open history result|pin history result|use history result|open review item|draft skill idea|dismiss skill idea|snooze skill idea|read skill idea|select plugin request|select plugin restriction|select plugin job|select plugin|choose plugin agent|review detected plugin|read step|show step|show assignment|switch to tab|choose option|confirm option|compare writer|review suggestion|review memory suggestion|rate this result|rate this task|review skill change) ([a-z]+)$/, (all,verb,n)=>numbers.indexOf(n)>0?verb+" "+numbers.indexOf(n):all):heard;
  const indexed = extended.replace(
    /^((?:preview suggestion|dismiss suggestion|explain suggestion|open blocked agents|open failed assignments|select graph node|open graph node|open worker change|select worker|select remote job|select plugin process|open process|inspect process|read process|open workflow step|show machine number|preview layout version) )([a-z]+)$/,
    (original, prefix: string, word: string) => {
      const number = numbers.indexOf(word);
      return number > 0 ? prefix + number : original;
    },
  );
  const normalized = workerAliases.get(heard) ?? indexed;
  available = available.filter((action) => action.available?.() !== false);
  // Resolve a short follow-up only when the current screen exposes one exact target.
  const contextual: Record<string, string[]> = {
    "pause this": [
      "pause workflow run",
      "pause selected worker",
      "pause assignment",
      "pause this schedule",
    ],
    "resume this": [
      "resume workflow run",
      "resume selected worker",
      "resume assignment",
      "resume this schedule",
    ],
    "read this": [
      "read selected memory",
      "read selected process",
      "read selected worker",
      "read selected code",
    ],
    "show its history": ["show worker history", "show git history"],
  };
  const aliases = contextual[normalized];
  let matches = available.filter(
    (action) =>
      action.phrases.some(
        (phrase) =>
          normalizeSpeech(phrase) === normalized || aliases?.includes(normalizeSpeech(phrase)),
      ) ||
      (action.prefix && normalized.startsWith(action.prefix + " ")),
  );
  if (!replayActive() && foreground.size && matches.length) {
    const priority = new Set([...foreground].flat());
    const local = matches.filter((action) => priority.has(action));
    if (local.length) matches = local;
    else if (
      /^(?:pause|resume|confirm|stop|cancel|interrupt|force quit|approve|reject|retry|restart)\b/.test(
        normalized,
      ) &&
      /\b(?:worker|assignment|process|plugin|workflow|schedule|run|child|job|this|provider)\b/.test(
        normalized,
      )
    )
      return () => "Select a supported target in Diagnostics or close Settings first.";
  }
  if (macDesktop && matches.length>1 && /^select plugin (request|restriction|job|process) /.test(normalized)) {
    matches=matches.filter(action=>action.prefix!=="select plugin");
  }
  if (matches.length > 1)
    return () => "More than one item matches. Select the intended item first.";
  const action = matches[0];
  if (action) {
    let value = "";
    if (action.prefix && normalized.startsWith(action.prefix + " ")) {
      value = text.trim().replace(/^(?:orbit,?\s+|please\s+)+/i, "");
      for (const _ of action.prefix.split(" ")) value = value.replace(/^\S+\s+/, "");
    }
    if (
      action.prefix &&
      (extended !== heard || [
        "review telegram delivery",
        "open worker change",
        "select worker",
        "select remote job",
        "select plugin process",
        "select plugin request",
        "select plugin job",
        "select plugin restriction",
        "select plugin",
        "choose plugin agent",
        "review detected plugin",
      ].includes(action.prefix)) &&
      (indexed !== heard || (macDesktop && /^\d+$/.test(indexed.slice(action.prefix.length + 1))))
    )
      value = indexed.slice(action.prefix.length + 1);
    return () => action.run(value);
  }
  const help = normalized.match(
    /^(?:voice help|what can i say|what can i do(?: here)?|list commands)(?: page (\d+))?$/,
  );
  if (help) {
    const examples = [
      ...(replayActive() ? [] : ["Show Home", "Show approvals", "Read my briefing", "Go back"]),
      ...available.map((action) => action.phrases[0]),
    ];
    const unique = [...new Set(examples.filter(Boolean))];
    const page = Number(help[1] ?? 1);
    const pages = Math.ceil(unique.length / 8);
    if (!page || page > pages) return () => "There are " + pages + " command pages.";
    return () =>
      "Try " +
      unique.slice((page - 1) * 8, page * 8).join(". ") +
      "." +
      (page < pages ? " For more, say voice help page " + (page + 1) + "." : "");
  }
  return null;
}

const subscribers = new Set<() => void>();
function subscribe(refresh: () => void) {
  subscribers.add(refresh);
  return () => {
    subscribers.delete(refresh);
  };
}

let pending = false;
function refreshCommands() {
  if (pending || !subscribers.size) return;
  pending = true;
  queueMicrotask(() => {
    pending = false;
    for (const refresh of subscribers) refresh();
  });
}

function commandSnapshot() {
  const replay = replayActive();
  const registered = [...(replay ? replayScopes : scopes)].flatMap((actions) =>
    actions
      .filter((action) => action.available?.() !== false)
      .flatMap((action) => (action.prefix ? [action.prefix + " …"] : action.phrases)),
  );
  const common = replay
    ? []
    : [
        "Show activity",
        "Close activity",
        "Show worker recovery",
        "Open Studio",
        "Export action timings",
        "Show action timings",
        "Read action timings",
        "Clear action timings",
        "Stop speaking here",
        "Cancel that",
        "What changed here",
        "Scroll up",
        "Scroll down",
        "A little more",
        "Where do I change the font",
        "Where am I",
        "Read status",
        "Open iPhone settings",
        "Open plugins",
        "Show processes",
        "Show background activity",
        "Read shortcut history",
        "Clear shortcut history",
        "Show approvals",
        "Read my briefing",
        "Go back",
        "Repeat that",
        "Open chat",
        "Show board",
        "Show run history",
        "Show inbox",
        ...destinations.flatMap((entry) => ("old" in entry ? [] : ["Open " + entry.label])),
      ];
  return JSON.stringify([...new Set([...registered, ...common])]);
}

export function useCommandExamples(): string[] {
  return JSON.parse(useSyncExternalStore(subscribe, commandSnapshot, () => "[]"));
}

// Invalidate in-flight audio even when a user switches away and back at the same URL.
// Keep only an opaque revision in the speech service, never the draft or question contents.
let targetRevision = Symbol();
export const voiceTargetRevision = () => targetRevision;
export function useVoiceTarget(identity: string | null) {
  const background = use(BackgroundThreadContext);
  useLayoutEffect(() => {
    if (background || identity === null) return;
    targetRevision = Symbol();
    return () => {
      targetRevision = Symbol();
    };
  }, [background, identity]);
}
