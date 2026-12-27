import { parseTask } from "./ComputerTask.ts";
import type { ComputerOutcome, ComputerReply } from "./ComputerClient.ts";

type Row = Record<string, unknown>;
type Evidence = {
  task: NonNullable<ReturnType<typeof parseTask>>;
  window: string;
  count: number;
  controls: Map<number, string>;
};
const observations = new Map<string, Evidence>();
const rows = (v: unknown): Row[] =>
  Array.isArray(v) ? v.filter((item) => item && typeof item === "object") : [];
function controls(view: ComputerReply) {
  const map = new Map<number, string>();
  for (const row of rows(view.elements)) {
    if (row.role !== "AXButton" || typeof row.id !== "number" || typeof row.label !== "string")
      continue;
    if (map.has(row.id)) return new Map<number, string>();
    map.set(row.id, row.label);
  }
  return map;
}
const fresh = (view: ComputerReply, id: string) =>
  view.session_id === id &&
  view.ok === true &&
  view.live === true &&
  view.refreshed === true &&
  !view.ended &&
  Array.isArray(view.texts) &&
  view.texts.length < 20;
const visible = (view: ComputerReply, value: string) =>
  rows(view.texts).some(
    (row) =>
      typeof row.value === "string" && row.value.trim().toLowerCase() === value.toLowerCase(),
  );

export function observeStart(id: string, goal: string, view: ComputerReply) {
  const task = parseTask(goal);
  const key = view.window_key;
  if (!task || typeof key !== "string" || !key || !fresh(view, id) || visible(view, task.evidence))
    return;
  if (observations.size >= 16) observations.delete(observations.keys().next().value!);
  observations.set(id, { task, window: key, count: 0, controls: controls(view) });
}

export function observeInput(id: string, action: Row, outcome: ComputerOutcome, safe: boolean) {
  const state = observations.get(id);
  if (!state) return null;
  observations.delete(id);
  if (
    !safe ||
    outcome.kind !== "reply" ||
    !fresh(outcome.reply, id) ||
    outcome.reply.window_key !== state.window
  )
    return "stopped";
  const view = outcome.reply;
  const actions = action.kind === "batch" ? rows(action.steps) : [action];
  const reports = action.kind === "batch" ? rows(view.steps) : [view];
  if (action.kind !== "look") {
    if (
      !reports.length ||
      reports.length > actions.length ||
      (action.kind === "batch" &&
        (view.reported_steps !== reports.length ||
          (view.stopped !== null && view.stopped !== "yield")))
    )
      return "stopped";
    for (const [i, report] of reports.entries()) {
      const step = actions[i]!;
      const name = typeof step.element === "number" ? state.controls.get(step.element) : step.label;
      if (
        step.kind !== "click" ||
        name !== state.task.buttons[state.count] ||
        !name ||
        !["allowed", "owner_allowed"].includes(String(report.decision)) ||
        !["confirmed", "unverifiable"].includes(String(report.effect))
      )
        return "unverified";
      state.count++;
    }
  }
  if (visible(view, state.task.evidence))
    return state.count === state.task.buttons.length &&
      rows(view.texts).some((t) => t.label === "" && t.value === state.task.evidence)
      ? "verified"
      : "unverified";
  state.controls = controls(view);
  observations.set(id, state);
  return null;
}
export const endObservation = (id: string) => observations.delete(id);
