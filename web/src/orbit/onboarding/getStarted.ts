// The "Get started" checklist on Home. Pure logic: the card reads real data and these functions decide what is done.

export const GET_STARTED_DISMISSED_KEY = "orbit.getStarted.dismissed";

export type GetStartedId = "provider" | "project" | "chat" | "agent" | "memory";

export type GetStartedTarget =
  | { readonly kind: "route"; readonly to: string }
  | { readonly kind: "first-chat-provider" }
  | { readonly kind: "add-project" };

/** What is true now. `null` means not known yet (still loading): the card then shows nothing. */
export interface GetStartedInput {
  readonly providerReady: boolean | null;
  /** Projects that are not the scratch project. */
  readonly projectCount: number | null;
  readonly threadCount: number | null;
  /** Agents the owner made: the live store seeds none. */
  readonly agentCount: number | null;
  readonly factCount: number | null;
}

export interface GetStartedItem {
  readonly id: GetStartedId;
  readonly label: string;
  readonly help: string;
  readonly action: string;
  readonly target: GetStartedTarget;
  readonly done: boolean;
  /** False while the data for this item is not loaded. */
  readonly known: boolean;
}

const positive = (n: number | null): boolean | null => (n === null || !Number.isFinite(n) ? null : n > 0);

export function getStartedItems(input: GetStartedInput): GetStartedItem[] {
  const state = (value: boolean | null) => ({ done: value === true, known: value !== null });
  return [
    {
      id: "provider",
      label: "Connect a provider",
      help: "A provider is the AI service Orbit talks to.",
      action: "Connect",
      target: { kind: "first-chat-provider" },
      ...state(input.providerReady),
    },
    {
      id: "project",
      label: "Add a project",
      help: "Point Orbit at a folder so agents can work in it.",
      action: "Add project",
      target: { kind: "add-project" },
      ...state(positive(input.projectCount)),
    },
    {
      id: "chat",
      label: "Send your first message",
      help: "Ask Orbit a question. You can start without a project.",
      action: "Open Chat",
      target: { kind: "route", to: "/" },
      ...state(positive(input.threadCount)),
    },
    {
      id: "agent",
      label: "Create your own agent",
      help: "An agent has a role, a soul and its own tools.",
      action: "Create agent",
      target: { kind: "route", to: "/orbit/agents" },
      ...state(positive(input.agentCount)),
    },
    {
      id: "memory",
      label: "Keep a fact in memory",
      help: "Orbit remembers facts about you across chats.",
      action: "Open memory",
      target: { kind: "route", to: "/orbit/memory" },
      ...state(positive(input.factCount)),
    },
  ];
}

export const doneCount = (items: ReadonlyArray<GetStartedItem>): number => items.filter((item) => item.done).length;

export const progress = (items: ReadonlyArray<GetStartedItem>): string => `${doneCount(items)} of ${items.length}`;

export const allKnown = (items: ReadonlyArray<GetStartedItem>): boolean => items.every((item) => item.known);

export const allDone = (items: ReadonlyArray<GetStartedItem>): boolean => items.every((item) => item.done);

export function firstChatStep(items: ReadonlyArray<GetStartedItem>): GetStartedItem | undefined {
  const provider = items.find((item) => item.id === "provider");
  const chat = items.find((item) => item.id === "chat");
  if (!provider?.known || !chat?.known || chat.done) return undefined;
  return provider.done ? chat : provider;
}

/** The first chat needs only provider and chat status. The optional checklist waits for all counts. */
export const shouldShow = (items: ReadonlyArray<GetStartedItem>, dismissed: boolean): boolean =>
  !dismissed && (firstChatStep(items) !== undefined || (allKnown(items) && !allDone(items)));

/** The way back after "Hide": only when the card would show if it were not hidden. */
export const canRestore = (items: ReadonlyArray<GetStartedItem>, dismissed: boolean): boolean =>
  dismissed && shouldShow(items, false);

export function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(GET_STARTED_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeDismissed(dismissed: boolean): void {
  try {
    if (dismissed) window.localStorage.setItem(GET_STARTED_DISMISSED_KEY, "1");
    else window.localStorage.removeItem(GET_STARTED_DISMISSED_KEY);
  } catch {
    // Private window or blocked storage: the choice lasts until the window closes.
  }
}
