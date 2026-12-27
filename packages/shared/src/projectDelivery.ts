import { type EvidenceItem, runEvidence } from "./runEvidence.ts";

// ADR-181 (S6). The delivery check of the CEO. For each part of the last split, the state of its run and the label that Orbit sees: "Verified" means a test,
// type or build command ran after the last file change and exited with 0 (ADR-112). "Reported done" means the agent said so and no check showed it.
// The labels come from this code and the shared rule, never from a model. Pure rules, no services.

export type PortionState = "not_started" | "working" | "done" | "stopped" | "failed";

/** What the handler read about one part: who has it, the state of its run, and the items of its chat. */
export interface PortionFacts {
  readonly agentName: string;
  readonly title: string;
  readonly state: PortionState;
  readonly items: ReadonlyArray<EvidenceItem>;
  readonly required?: readonly string[] | undefined;
  readonly approval?: boolean;
  readonly observed?: ReturnType<typeof runEvidence> | undefined;
}

export interface DeliveryLine {
  readonly agentName: string;
  readonly title: string;
  readonly state: PortionState;
  /** "Verified", "Reported done", "Check failed", "Failed", "Working", "Stopped" or "Not started". */
  readonly label: string;
  readonly detail: string;
}

export interface DeliveryReport {
  /** Every part is done and none has a failed check. */
  readonly complete: boolean;
  readonly verified: number;
  readonly lines: ReadonlyArray<DeliveryLine>;
  /** The words for the model. It must tell the owner the verdict and the labels as they are. */
  readonly text: string;
}

/** Authentication refresh is handled separately from questions and approvals. */
export const runtimeRequestNeedsOwner = (request: { readonly kind: string } | null): boolean =>
  request !== null && request.kind !== "auth_refresh";

/** The state of a run from the status of its chat. The same words as `runView` in the window. A chat that waits for the owner still works. */
export const stateOfStatus = (status: string | undefined, needsYou: boolean): PortionState => {
  if (status === undefined) return "stopped";
  if (needsYou) return "working";
  switch (status) {
    case "preparing":
    case "queued":
    case "starting":
    case "running":
    case "waiting":
      return "working";
    case "failed":
      return "failed";
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return "stopped";
    default:
      return "done";
  }
};

const lineOf = (facts: PortionFacts): DeliveryLine => {
  const base = { agentName: facts.agentName, title: facts.title, state: facts.state };
  switch (facts.state) {
    case "not_started":
      return { ...base, label: "Not started", detail: "No agent started this part." };
    case "working":
      if (facts.approval) return {...base,label:"Needs approval",detail:"Waiting for owner approval."};
      return { ...base, label: "Working", detail: "The agent still works, or waits for the owner." };
    case "stopped":
      return { ...base, label: "Stopped", detail: "The run was stopped, or its chat is gone." };
    case "failed":
    case "done": {
      const evidence = facts.observed ?? runEvidence(facts.state, facts.items,{required:facts.required});
      return { ...base, label: evidence?.label ?? "Reported done", detail: evidence?.detail ?? "" };
    }
  }
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The delivery report of a split. An empty split is not complete. */
export function deliveryReport(parts: ReadonlyArray<PortionFacts>): DeliveryReport {
  const lines = parts.map(lineOf);
  const done = lines.filter((line) => line.state === "done");
  const verified = done.filter((line) => line.label === "Verified").length;
  const checkFailed = done.filter((line) => line.label === "Check failed").length;
  const unresolved = done.filter(line=>["Stale","Check required","Needs approval"].includes(line.label)).length;
  const complete = lines.length > 0 && done.length === lines.length && checkFailed + unresolved === 0;

  const rows = lines.map((line, index) => `${index + 1}. ${line.agentName} - ${line.title}: ${line.label}. ${line.detail}`.trim());
  let verdict: string;
  if (lines.length === 0) {
    verdict = "NOT COMPLETE: there is no approved split with parts.";
  } else if (complete) {
    const unverified = done.length - verified;
    verdict = `COMPLETE: ${count(verified, "part is", "parts are")} Verified${unverified > 0 ? `, ${count(unverified, "part is", "parts are")} only Reported done (no check showed it)` : ""}.`;
  } else {
    const problems = [
      [lines.filter((line) => line.state === "working").length, "still works"],
      [lines.filter((line) => line.state === "not_started").length, "is not started"],
      [lines.filter((line) => line.state === "stopped").length, "was stopped"],
      [lines.filter((line) => line.state === "failed").length, "failed"],
      [checkFailed, "has a failed check"],
      [unresolved, "needs current evidence"],
    ] as const;
    verdict = `NOT COMPLETE: ${problems.filter(([n]) => n > 0).map(([n, what]) => `${count(n, "part", "parts")} ${what}`).join(", ")}.`;
  }
  const text = [
    `Delivery check (${count(lines.length, "part", "parts")}):`,
    ...rows,
    verdict,
    "Tell the owner the verdict and each label as written here. Say Verified only for a part that is Verified. Do not call the project done when the verdict is NOT COMPLETE.",
  ].join("\n");
  return { complete, verified, lines, text };
}
