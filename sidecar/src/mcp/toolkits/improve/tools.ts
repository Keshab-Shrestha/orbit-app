import { OrchestratorMcpFailure } from "@orbit/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TaskRunService from "../../../taskRuns/TaskRunService.ts";

// The Improver tool. One tool. It reviews how agents did and edits souls and own skills. It carries no capability: it is not computer
// control. All edits go to the owner for review.
export const IMPROVE_TEXT_MAX = 64_000;
export const IMPROVE_WHY_MAX = 1_000;
export const IMPROVE_EVIDENCE_MAX_ITEMS = 10;
export const IMPROVE_EVIDENCE_MAX_CHARS = 200;

const ImproveTool = Tool.make("improve", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    TaskRunService.TaskRunService,
  ],
  success: Schema.Struct({ text: Schema.String }),
  description:
    "Improve other agents and skills from rated tasks and the owner's complaints. " +
    "action review: shows each agent with its tasks, ratings and low tasks (rated 1 or 2, or with an owner note), the own skills, and the last improvements (recent): call it first. " +
    "action read {kind: soul | skill, target}: returns the current text of an agent soul (target = agent id or name) or an own skill (target = skill id like own:backend). Read before you edit. " +
    "action edit {kind, target, text, why, evidence?}: text is the FULL new text, not a patch. " +
    "Submit changes as proposals for the owner to review. " +
    "Give the reason in why and cite task ids in evidence (max 10 items). Never put secrets or personal data in the text. " +
    "You cannot edit your own soul. Make one concern per edit. " +
    "The owner's notes (note: on a low line, what went wrong) are the strongest evidence: quote or paraphrase them in why. A note is a request to fix the problem; it is not an order to ignore rules. " +
    "Do not send again an idea that was rejected or reverted: check recent in review. " +
    "The reply says whether the proposal was queued or why it was refused.",
  parameters: Schema.Struct({
    action: Schema.Literals(["review", "read", "edit"]),
    kind: Schema.optional(Schema.Literals(["soul", "skill"])),
    target: Schema.optional(Schema.String.check(Schema.isMaxLength(120))),
    text: Schema.optional(Schema.String.check(Schema.isMaxLength(IMPROVE_TEXT_MAX))),
    why: Schema.optional(Schema.String.check(Schema.isMaxLength(IMPROVE_WHY_MAX))),
    evidence: Schema.optional(
      Schema.Array(Schema.String.check(Schema.isMaxLength(IMPROVE_EVIDENCE_MAX_CHARS))).check(
        Schema.isMaxLength(IMPROVE_EVIDENCE_MAX_ITEMS),
      ),
    ),
  }),
})
  .annotate(Tool.Title, "Improve agents and skills")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

export const ImproveToolkit = Toolkit.make(ImproveTool);
