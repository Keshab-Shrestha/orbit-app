import { botRequest, refreshBots, type Bot, type GuideLine } from "./useBots";
import { showToast } from "../knowledge/Toast";

export const GUIDE_KINDS = [
  { kind: "principle", title: "Principles", help: "Defaults, and what must never happen.", example: "Never delete data without asking me" },
  { kind: "goal", title: "Goals", help: "What matters most, and how you measure it.", example: "The app opens in under 2 seconds" },
  { kind: "research", title: "Research", help: "How to test an idea before it is built.", example: "Build two small versions and measure both" },
] as const;
export const GUIDE_LINE_MAX = 200;

type Change = { readonly op: "add"; readonly kind: GuideLine["kind"]; readonly text: string } | { readonly op: "keep" | "drop"; readonly line: number };

/** Sends one change of the guide. Gives false when Orbit refused it. */
export async function changeGuide(bot: Bot, change: Change): Promise<boolean> {
  try {
    await botRequest({ action: "guide", project: bot.project, ...change });
    return true;
  } catch (cause) {
    showToast({ text: cause instanceof Error ? cause.message : "The guide did not change.", tone: "error" });
    refreshBots();
    return false;
  }
}

/** Takes a line out. A kept line can come back with Undo. */
export async function dropLine(bot: Bot, line: GuideLine): Promise<boolean> {
  const dropped = await changeGuide(bot, { op: "drop", line: line.id });
  if (dropped && !line.waiting)
    showToast({ text: "Removed from the guide.", undo: () => void changeGuide(bot, { op: "add", kind: line.kind, text: line.text }) });
  return dropped;
}

export const waitingLines = (bot: Bot): ReadonlyArray<GuideLine> => bot.guide.filter((line) => line.waiting);
