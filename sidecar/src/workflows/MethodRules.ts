import * as Effect from "effect/Effect";
import { needsWorkflowApproval } from "@orbit/shared/workflowPlan";
import { projectInstructions } from "../goals/ProjectFiles.ts";
import { decisions, initialize } from "../rag/continuity.ts";
import { digest, type DB } from "./OperationStore.ts";

const deny = /\b(?:no|never|avoid|without|do not|don't|must not|cannot|forbid|disable|prohibit)\b/i;
const banned = /\b(?:forbidden|prohibited|disabled|not allowed|disallowed)\b/i;
const restrictions = [
  [
    /\b(?:cross[- ]project|sharing|shared methods?|reuse|reusing|imports?|transfer)\b/i,
    "Local instructions restrict cross-project reuse.",
  ],
  [
    /\b(?:write|writing|modify|edit|editing|changes?|delet\w*|mutat\w*)\b/i,
    "Local instructions restrict edits.",
  ],
  [
    /\b(?:external|network|internet|online|publish\w*|upload\w*|browser|send\w*)\b/i,
    "Local instructions restrict external actions.",
  ],
  [/\b(?:tests?|testing|test suites?)\b/i, "Local instructions restrict running tests."],
  [/\b(?:delegat\w*|sub[- ]?agents?|multi[- ]agent)\b/i, "Local instructions restrict delegation."],
] as const;
export const methodRules = Effect.fn("methods.rules")(function* (
  db: DB,
  project: string,
  root: string,
) {
  yield* initialize(db);
  const [enabled] =
    yield* db`SELECT project FROM mac_continuity WHERE enabled=1 AND project=${project}`;
  const groups = enabled
    ? (yield* decisions(db, project)).filter(
        (g) => !g.hidden && !g.agent && g.kind !== "preference",
      )
    : [];
  const local = yield* Effect.promise(() => projectInstructions(root));
  const entries = groups.flatMap((g) =>
    g.entries.filter((e) => e.id === g.selected).map((e) => e.body),
  );
  const lines = [local ?? "", ...entries]
    .join("\n")
    .normalize("NFKC")
    .split(/[\n.;]+/);
  const version = digest([local, entries.sort()]);
  const denied = restrictions.map(([pattern]) =>
    lines.some((line) => pattern.test(line) && (deny.test(line) || banned.test(line))),
  );
  const issue = (
    prompts: readonly string[],
    write: boolean,
    delegated: boolean,
    external = false,
  ) => {
    if (local === null) return "Review the destination AGENTS.md. Orbit could not read its rules.";
    if (groups.some(g=>g.stale && g.kind==="constraint")) return "Review outdated project constraints in Project Context first.";
    if (groups.some((g) => g.conflict))
      return "Resolve conflicting local decisions in Project Context first.";
    const text = prompts.join("\n");
    const flags = [
      true,
      write || /\b(?:write files?|edit files?|delete|modify|overwrite)\b/i.test(text),
      external ||
        prompts.some((p) => needsWorkflowApproval(p)) ||
        /\b(?:network|browser|fetch|online|internet|download)\b/i.test(text),
      /\b(?:test|tests|testing|pytest|vitest)\b/i.test(text),
      delegated,
    ];
    if (flags[1] && lines.some((l) => /\bread[- ]only\b/i.test(l)))
      return "The destination is read-only.";
    const conflict = prompts
      .map(stageFor)
      .find(
        ([label, pattern]) =>
          label !== "Process" &&
          lines.some((line) => pattern.test(line) && (deny.test(line) || banned.test(line))),
      );
    if (conflict) return "Local instructions restrict this stage · " + conflict[0];
    return restrictions.find((_, i) => denied[i] && flags[i])?.[1] ?? "";
  };
  return { version, issue };
});

const patterns = [
  [
    "Translate",
    /\b(?:translat\w*|locali[sz]\w*|glossary)\b/i,
    "Translate the requested content using local terminology",
    "Check coverage and consistent terminology",
  ],
  [
    "Review",
    /\b(?:verify|review|check|validate|audit|proofread)\b/i,
    "Review the work independently against the request",
    "Cite evidence for each requirement and identify omissions",
  ],
  [
    "Recover",
    /\b(?:debug|repair|recover|retry|fix)\b/i,
    "Identify the cause of the failure and propose the smallest safe correction",
    "Recheck the original failure and report remaining risks",
  ],
  [
    "Research",
    /\b(?:research|sources?|citations?|investigate)\b/i,
    "Collect relevant evidence from permitted material",
    "Separate supported findings from assumptions",
  ],
  [
    "Plan",
    /\b(?:plan|design|outline|architecture)\b/i,
    "Plan the work and identify dependencies",
    "Check that the plan covers the requested deliverables",
  ],
  [
    "Implement",
    /\b(?:code|implement|refactor|develop|build)\b/i,
    "Prepare the requested implementation within local constraints",
    "Check behavior against the stated requirements",
  ],
  [
    "Draft",
    /\b(?:draft|writ\w*|article|documentation|rewrite|summari[sz]\w*)\b/i,
    "Prepare a draft for the requested audience",
    "Check accuracy, completeness and local style",
  ],
  [
    "Analyze",
    /\b(?:analy\w*|compar\w*|extract\w*|classif\w*)\b/i,
    "Analyze the requested material",
    "Check the findings against the available evidence",
  ],
  [
    "Process",
    /./,
    "Process the requested item under local instructions",
    "Check the result against the requested outcome",
  ],
] as const;
export const stageFor = (prompt: string) => {
  const body = prompt.replace(/^Orbit (?:check|output|approval):.*$/gim, "").trim();
  return patterns.find(([, pattern]) => pattern.test(body)) ?? patterns[patterns.length - 1]!;
};
