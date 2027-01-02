import { computerName } from "../../lib/macDefaults";
import {
  isTelegramTokenShape,
  type TelegramActionInput,
  type TelegramChatEntry,
  type TelegramMode,
  type TelegramModelRef,
  type TelegramPower,
  type TelegramStatus,
} from "@orbit/contracts";

import { openAtLoginView, type OpenAtLoginView } from "./openAtLogin.logic";

// ADR-103. What the Telegram inbox card shows for each status. No React here, so a test can check each state.

export type TelegramChipVariant = "success" | "warning" | "error" | "secondary";

export interface TelegramCardView {
  readonly chipLabel: string;
  readonly chipVariant: TelegramChipVariant;
  /** The text under the title: the error text, or a hint. */
  readonly note: string | null;
  readonly canStart: boolean;
  readonly canStop: boolean;
  readonly startLabel: string;
  readonly tokenLabel: string;
  readonly canSaveToken: (draft: string) => boolean;
  readonly canClearToken: boolean;
  readonly pending: ReadonlyArray<TelegramChatEntry>;
  readonly allowed: ReadonlyArray<TelegramChatEntry>;
  /** The buttons of the lists wait while an action runs. */
  readonly canChangeLists: boolean;
  readonly mode: TelegramMode;
  readonly power: TelegramPower;
  /** The plain warning under the Power select. Null unless Full access is chosen. */
  readonly powerWarning: string | null;
  /** Value of the project select: SCRATCH_VALUE or a project id. */
  readonly projectValue: string;
  readonly projectLabel: string;
  readonly modelLabel: string;
  readonly hasModel: boolean;
  /** The mode, power, project and model controls wait while an action runs or before the first status. */
  readonly canChangeSettings: boolean;
  /** The text under each allowed chat. */
  readonly allowedNote: string;
  /** ADR-105. The toggles wait while an action runs or before the first status. */
  readonly autoStart: boolean;
  readonly keepAwake: boolean;
  readonly canChangeAuto: boolean;
  /** The fixed text under the keep awake toggle when the system cannot do it. */
  readonly keepAwakeNote: string | null;
  /** ADR-106. The login item toggle. */
  readonly openAtLogin: OpenAtLoginView;
}

/** ADR-105. One text for the state of the bot. The card and the Chats section both show it. */
export function telegramStateText(status: TelegramStatus | null): string {
  if (status === null || !status.hasToken) return "Off";
  if (status.state === "running") return status.botUsername ? `Running @${status.botUsername}` : "Running";
  if (status.state === "starting") return "Starting";
  if (status.state === "error" && status.retryInSec !== null) return `Retrying in ${status.retryInSec} s`;
  if (status.state === "error") return `Error: ${status.message ?? "The Telegram inbox could not start."}`;
  return status.pausedThisSession ? "Paused" : "Off";
}

export const TELEGRAM_FULL_ACCESS_WARNING =
  `Anyone who controls your Telegram account can run commands on this ${computerName}. Turn on two-step verification in Telegram.`;
export const TELEGRAM_MODE_LABELS: Record<TelegramMode, string> = { chat: "Chat", drafts: "Drafts" };
export const TELEGRAM_POWER_LABELS: Record<TelegramPower, string> = {
  "full-access": "Full access",
  "approval-required": "Ask in Telegram",
};
export const SCRATCH_VALUE = "__scratch__";
const SCRATCH_LABEL = "Scratch folder";

export const TELEGRAM_HELP =
  "Create a bot with @BotFather, paste its token here. Send your bot a message. Allow your chat below. Pause ends the polling until you click Start or reopen Orbit: a turn that runs keeps running in Orbit.";
export const TELEGRAM_CHAT_NOTE = "Allowed. This chat talks to an Orbit agent. A new thread starts each day, and with /new.";
export const TELEGRAM_DRAFTS_NOTE = "Allowed. Orbit saves what this chat sends as a reply draft.";
export const TELEGRAM_AUTO_NOTE = `Orbit must be open and your ${computerName} awake for Telegram to reach it.`;
export const TELEGRAM_KEEP_AWAKE_NOTE = `Keep this ${computerName} from idle sleep while the bot runs. Uses a little power.`;
export const TELEGRAM_PAUSED_NOTE = "Paused until you click Start or reopen Orbit.";
export const TELEGRAM_IDLE_NOTE = "Paste the bot token from @BotFather, then click Start.";

/** `status` is null before the first answer. `busy` is true while one action runs. */
export function telegramCardView(status: TelegramStatus | null, busy: boolean, starting: boolean): TelegramCardView {
  const state = starting ? "starting" : (status?.state ?? "stopped");
  const running = state === "running";
  const hasToken = status?.hasToken ?? false;
  const retryInSec = status?.retryInSec ?? null;
  const paused = state === "stopped" && (status?.pausedThisSession ?? false);
  const chip =
    state === "running"
      ? { label: status?.botUsername ? `Running @${status.botUsername}` : "Running", variant: "success" as const }
      : state === "starting"
        ? { label: "Starting", variant: "warning" as const }
        : state === "error" && retryInSec !== null
          ? { label: `Retrying in ${retryInSec} s`, variant: "warning" as const }
          : state === "error"
            ? { label: "Error", variant: "error" as const }
            : paused
              ? { label: "Paused", variant: "secondary" as const }
              : { label: "Stopped", variant: "secondary" as const };
  const note =
    state === "error"
      ? (status?.message ?? "The Telegram inbox could not start.")
      : running || state === "starting"
        ? null
        : paused && (status?.autoStart ?? false)
          ? TELEGRAM_PAUSED_NOTE
          : hasToken
            ? null
            : TELEGRAM_IDLE_NOTE;
  return {
    chipLabel: chip.label,
    chipVariant: chip.variant,
    note,
    canStart: !busy && status !== null && hasToken && (state === "stopped" || state === "error"),
    canStop: !busy && (running || state === "starting"),
    startLabel: state === "error" ? "Try again" : "Start",
    autoStart: status?.autoStart ?? false,
    keepAwake: status?.keepAwake ?? false,
    canChangeAuto: !busy && status !== null,
    keepAwakeNote: status?.keepAwakeNote ?? null,
    openAtLogin: openAtLoginView(status?.openAtLogin ?? null, busy),
    tokenLabel: hasToken ? "Token saved" : "No token saved",
    canSaveToken: (draft) => !busy && isTelegramTokenShape(draft.trim()),
    canClearToken: !busy && hasToken,
    pending: status?.pending ?? [],
    allowed: status?.allowedChats ?? [],
    canChangeLists: !busy && status !== null,
    mode: status?.mode ?? "chat",
    power: status?.power ?? "full-access",
    powerWarning: (status?.power ?? "full-access") === "full-access" ? TELEGRAM_FULL_ACCESS_WARNING : null,
    projectValue: status?.projectId ?? SCRATCH_VALUE,
    projectLabel: status?.projectLabel ?? SCRATCH_LABEL,
    modelLabel: status?.modelLabel ?? "Server default",
    hasModel: status?.modelSelection != null,
    canChangeSettings: !busy && status !== null,
    allowedNote: (status?.mode ?? "chat") === "drafts" ? TELEGRAM_DRAFTS_NOTE : TELEGRAM_CHAT_NOTE,
  };
}

export interface ProjectChoice {
  readonly value: string;
  readonly label: string;
}

interface ProjectLike {
  readonly id: string;
  readonly title: string;
  readonly isScratch?: true | undefined;
  readonly archivedAt?: string | null | undefined;
}

/** The scratch folder first, then the projects by title. A saved project that is gone stays in the list, so the select shows it. */
export function telegramProjectChoices(
  projects: ReadonlyArray<ProjectLike>,
  current: { readonly projectId: string | null; readonly label: string },
): ReadonlyArray<ProjectChoice> {
  const listed = projects
    .filter((project) => project.isScratch !== true && (project.archivedAt ?? null) === null)
    .map((project) => ({ value: project.id, label: project.title }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
  const kept =
    current.projectId === null || listed.some((choice) => choice.value === current.projectId)
      ? []
      : [{ value: current.projectId, label: current.label }];
  return [{ value: SCRATCH_VALUE, label: SCRATCH_LABEL }, ...listed, ...kept];
}

/** The action for a project or model change. A null model keeps the server default. */
export function telegramTargetAction(
  status: Pick<TelegramStatus, "projectId" | "modelSelection">,
  change: {
    readonly projectValue?: string;
    readonly model?: TelegramModelRef | null;
  },
): TelegramActionInput {
  const projectValue = change.projectValue ?? status.projectId ?? SCRATCH_VALUE;
  const model = change.model === undefined ? status.modelSelection : change.model;
  return {
    action: "setTarget",
    projectId: projectValue === SCRATCH_VALUE ? null : projectValue,
    instanceId: model === null ? null : model.instanceId,
    model: model === null ? null : model.model,
  };
}
