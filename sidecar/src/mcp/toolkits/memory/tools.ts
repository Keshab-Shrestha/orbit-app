import { OrchestratorMcpFailure } from "@orbit/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TaskRunService from "../../../taskRuns/TaskRunService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// ADR-085, ADR-086. One tool. It queues one fact for owner review. The store refuses secrets, repeats, forgotten facts and a full memory.
// It carries no capability, so it is listed even when the computer switch is off (a memory is not computer control).
const RememberTool = Tool.make("remember", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext.McpInvocationContext, ThreadManagementService.ThreadManagementService, TaskRunService.TaskRunService],
  success: Schema.Struct({ text: Schema.String }),
  description:
    "Suggest one lasting fact for the owner to review in Memory. Call it yourself whenever you learn something in the chat that stays true and will help later: a preference, a decision, a person, a project fact, a habit. " +
    "Send one short fact in plain words in text, and a short source such as the chat title. Do not save passing details, guesses, or what you only did in this chat. " +
    "Never save a secret, password, key, token or private number: the tool refuses them. The owner can review the suggestion and choose whether to keep it. A fact that is known or forgotten is not saved again, so do not retry.",
  parameters: Schema.Struct({
    text: Schema.String.check(Schema.isMaxLength(2_000)),
    source: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  }),
})
  .annotate(Tool.Title, "Suggest a memory")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

export const MemoryToolkit = Toolkit.make(RememberTool);
