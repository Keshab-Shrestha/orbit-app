// The web channel of computer control (ADR-037, ADR-038): one WebSocket on the same origin, `/__orbit/computer`.
// It observes cards and sends halt only. The native host answers cards. This file has no React: a pure frame parser and reducer,
// and a small client with reconnect. Wire shapes: core/API.md, "Web channel". The channel uses snake_case names.
import type { ComputerStatus } from "../api";
import { decodeComputerStatus } from "../api/computerLive";

export const COMPUTER_CHANNEL_PATH = "/__orbit/computer";
/** The hub closes an older page with this code when a newer page connects. */
export const CLOSE_REPLACED = 4000;
export const MAX_STEPS_SHOWN = 20;
const BACKOFF_MS = [500, 1000, 2000, 5000, 10_000, 30_000] as const;
/** A plain browser tab gets 404 forever: stop knocking after a few tries when no frame was ever heard. */
const GIVE_UP_AFTER = 3;

export interface ComputerCard {
  readonly cardId: string;
  readonly kind: "start" | "action";
  readonly sessionId: string;
  readonly code: string;
  /** When the card ends, in the page clock: the time of the frame plus `expires_in_s`. */
  readonly expiresAt: number;
  readonly dryRun: boolean;
  readonly readOnly?: boolean;
  readonly live?: boolean;
  readonly goal?: string;
  readonly apps?: ReadonlyArray<string>;
  readonly maxSteps?: number;
  readonly maxMinutes?: number;
  readonly summary?: string;
}

export interface ComputerStep {
  /** A number that only grows on this page, for list keys. */
  readonly key: number;
  readonly sessionId: string;
  readonly step: number;
  readonly actionKind: string;
  readonly app: string | null;
  readonly decision: string;
  readonly code: string;
  readonly effect: string | null;
  readonly ended: boolean;
}

export type ComputerEnd = "owner" | "sidecar" | "disabled" | "channel_lost" | "ended";

export type ComputerConnection = "connecting" | "open" | "lost" | "replaced";

export interface ComputerChannelState {
  readonly connection: ComputerConnection;
  readonly status: ComputerStatus | null;
  readonly card: ComputerCard | null;
  readonly steps: ReadonlyArray<ComputerStep>;
  /** Why the last session ended, until the owner dismisses the panel. */
  readonly ended: ComputerEnd | null;
  /** The last `error` code of the hub. */
  readonly error: string | null;
  readonly counter: number;
}

export const initialChannelState: ComputerChannelState = {
  connection: "connecting",
  status: null,
  card: null,
  steps: [],
  ended: null,
  error: null,
  counter: 0,
};

export type ComputerFrame =
  | { readonly type: "status"; readonly status: ComputerStatus }
  | { readonly type: "card"; readonly card: Omit<ComputerCard, "expiresAt">; readonly expiresInS: number }
  | { readonly type: "card_closed"; readonly cardId: string; readonly reason: string }
  | { readonly type: "step"; readonly step: Omit<ComputerStep, "key"> }
  | { readonly type: "halted"; readonly sessionId: string; readonly reason: string }
  | { readonly type: "error"; readonly code: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max = 4000): string | undefined => (typeof value === "string" ? value.slice(0, max) : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** Reads one frame. Anything that does not fit gives `null`: the page ignores it. */
export function parseFrame(raw: unknown): ComputerFrame | null {
  if (typeof raw !== "string") return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  switch (value.type) {
    case "status":
      return isRecord(value.status) && typeof value.status.enabled === "boolean" ? { type: "status", status: decodeComputerStatus(value.status as unknown as ComputerStatus) } : null;
    case "card": {
      const cardId = text(value.card_id, 64);
      const sessionId = text(value.session_id, 64);
      const expiresInS = num(value.expires_in_s);
      if (cardId === undefined || sessionId === undefined || expiresInS === undefined || (value.kind !== "start" && value.kind !== "action")) return null;
      const goal = text(value.goal);
      const summary = text(value.summary);
      const maxSteps = num(value.max_steps);
      const maxMinutes = num(value.max_minutes);
      return {
        type: "card",
        expiresInS,
        card: {
          cardId,
          kind: value.kind,
          sessionId,
          code: text(value.code, 64) ?? "",
          dryRun: value.dry_run === true,
          readOnly: value.read_only === true,
          live: value.live === true,
          ...(goal === undefined ? {} : { goal }),
          ...(Array.isArray(value.apps) ? { apps: value.apps.filter((a): a is string => typeof a === "string").slice(0, 10).map((a) => a.slice(0, 200)) } : {}),
          ...(maxSteps === undefined ? {} : { maxSteps }),
          ...(maxMinutes === undefined ? {} : { maxMinutes }),
          ...(summary === undefined ? {} : { summary }),
        },
      };
    }
    case "card_closed": {
      const cardId = text(value.card_id, 64);
      return cardId === undefined ? null : { type: "card_closed", cardId, reason: text(value.reason, 32) ?? "" };
    }
    case "step": {
      const sessionId = text(value.session_id, 64);
      const step = num(value.step);
      if (sessionId === undefined || step === undefined) return null;
      return {
        type: "step",
        step: {
          sessionId,
          step,
          actionKind: text(value.action_kind, 32) ?? "unknown",
          app: text(value.app, 64) ?? null,
          decision: text(value.decision, 32) ?? "",
          code: text(value.code, 64) ?? "",
          effect: text(value.effect, 32) ?? null,
          ended: value.ended === true,
        },
      };
    }
    case "halted":
      return { type: "halted", sessionId: text(value.session_id, 64) ?? "", reason: text(value.reason, 32) ?? "" };
    case "error":
      return { type: "error", code: text(value.code, 32) ?? "unknown" };
    default:
      return null;
  }
}

const END_REASONS: ReadonlyArray<ComputerEnd> = ["owner", "sidecar", "disabled", "channel_lost"];
const asEnd = (reason: string): ComputerEnd => END_REASONS.find((r) => r === reason) ?? "ended";

const closeSession = (status: ComputerStatus | null): ComputerStatus | null => {
  if (status === null) return null;
  const { activeSession: _closed, ...rest } = status;
  return rest;
};

export type ComputerAction =
  | { readonly type: "frame"; readonly frame: ComputerFrame; readonly now: number }
  | { readonly type: "connection"; readonly connection: ComputerConnection }
  | { readonly type: "dismiss" };

/**
 * The page never answers a card by itself. This reducer only records what the hub said.
 * A lost or replaced channel drops the card (the hub counts it as no answer and halts the session).
 */
export function reduceChannel(state: ComputerChannelState, action: ComputerAction): ComputerChannelState {
  if (action.type === "dismiss") return { ...state, ended: null, error: null, steps: state.status?.activeSession ? state.steps : [] };
  if (action.type === "connection") {
    if (action.connection === "open") return { ...state, connection: "open", status: null };
    const hadSession = state.card !== null || state.status?.activeSession !== undefined;
    return {
      ...state,
      connection: action.connection,
      card: null,
      status: closeSession(state.status),
      ended: hadSession ? "channel_lost" : state.ended,
    };
  }
  const { frame, now } = action;
  switch (frame.type) {
    case "status":
      return { ...state, status: frame.status, ended: frame.status.activeSession === undefined ? state.ended : null };
    case "card":
      return { ...state, ended: null, card: { ...frame.card, expiresAt: now + Math.max(0, frame.expiresInS) * 1000 } };
    case "card_closed":
      return state.card?.cardId === frame.cardId ? { ...state, card: null } : state;
    case "step": {
      const counter = state.counter + 1;
      const same = state.steps.at(-1)?.sessionId === frame.step.sessionId;
      return { ...state, counter, steps: [...(same ? state.steps : []), { ...frame.step, key: counter }].slice(-MAX_STEPS_SHOWN) };
    }
    case "halted":
      return { ...state, card: null, ended: asEnd(frame.reason), status: closeSession(state.status) };
    case "error":
      return { ...state, error: frame.code };
  }
}

export function channelUrl(location: { protocol: string; host: string }): string {
  return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${COMPUTER_CHANNEL_PATH}`;
}

/** The part of WebSocket the client uses. Tests pass a fake. */
export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number }) => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}

export interface ChannelDeps {
  readonly createSocket: (url: string) => SocketLike;
  readonly setTimer: (fn: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly now: () => number;
  readonly url: string;
}

/** One socket with reconnect and backoff. A page that was replaced (4000) does not reconnect: one page at a time. */
export class ComputerChannel {
  private socket: SocketLike | undefined;
  private retry = 0;
  private failures = 0;
  private heard = false;
  private timer: unknown;
  private stopped = true;
  constructor(
    private readonly deps: ChannelDeps,
    private readonly dispatch: (action: ComputerAction) => void,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.deps.clearTimer(this.timer);
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      socket.onclose = socket.onerror = socket.onmessage = socket.onopen = null;
      socket.close();
    }
  }

  /** True only while the socket is open. A closed channel can send nothing. */
  private send(message: object): boolean {
    if (this.socket === undefined || !this.opened) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }
  private opened = false;

  halt(): boolean {
    return this.send({ type: "halt" });
  }

  private connect(): void {
    if (this.stopped) return;
    let socket: SocketLike;
    try {
      socket = this.deps.createSocket(this.deps.url);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.socket = socket;
    this.opened = false;
    socket.onopen = () => {
      this.opened = true;
      this.retry = 0;
      this.dispatch({ type: "connection", connection: "open" });
    };
    socket.onmessage = ({ data }) => {
      const frame = parseFrame(data);
      if (frame === null) return;
      this.heard = true;
      this.dispatch({ type: "frame", frame, now: this.deps.now() });
    };
    socket.onerror = () => undefined; // onclose follows
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      const wasOpen = this.opened;
      this.opened = false;
      if (!wasOpen && !this.heard) this.failures += 1;
      if (event.code === CLOSE_REPLACED) {
        this.stopped = true; // a newer page owns the channel
        this.dispatch({ type: "connection", connection: "replaced" });
        return;
      }
      this.dispatch({ type: "connection", connection: "lost" });
      this.scheduleRetry();
    };
  }

  private scheduleRetry(): void {
    if (this.stopped) return;
    if (!this.heard && this.failures >= GIVE_UP_AFTER) return;
    const delay = BACKOFF_MS[Math.min(this.retry, BACKOFF_MS.length - 1)]!;
    this.retry += 1;
    this.timer = this.deps.setTimer(() => this.connect(), delay);
  }
}
