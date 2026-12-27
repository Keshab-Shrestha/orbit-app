import { OrchestratorMcpFailure } from "@orbit/contracts";
import * as Effect from "effect/Effect";

import { sendComputerCommand } from "../../../computer/ComputerClient.ts";
import { type RememberText, describeRemember, toRememberCommand } from "../../../memory/MemoryReply.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import * as TaskRunService from "../../../taskRuns/TaskRunService.ts";
import { MemoryToolkit } from "./tools.ts";

/** A success returns its words. Every other outcome is a failure, so no model reads it as saved. */
const result = (outcome: RememberText) =>
  outcome.ok
    ? Effect.succeed({ text: outcome.text })
    : Effect.fail(new OrchestratorMcpFailure({ code: "capability_denied", message: outcome.text }));

// The hub checks the text and records the suggestion. This layer only words the outcome (ADR-085).
export const layer = McpToolAccess.toLayer(MemoryToolkit, {
  remember: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const command = toRememberCommand(input);
      if ("ok" in command) return yield* result(command);
      const { caller, scope } = yield* loadCaller();
      const threadId = caller?.id ?? scope.thread?.threadId;
      const taskRuns = yield* TaskRunService.TaskRunService;
      const run = threadId
        ? yield* taskRuns.latestForThread(threadId).pipe(Effect.orElseSucceed(() => null))
        : null;
      const title = caller?.title.replace(/\s+/g, " ").trim();
      const outcome = yield* Effect.promise(() => sendComputerCommand(threadId ? {
        ...command,
        source_ref: {
          threadId,
          environmentId: scope.environmentId,
          ...(title ? { title: Array.from(title).slice(0, 200).join("") } : {}),
          ...(run ? { taskRunId: run.id } : {}),
        },
      } : command));
      return yield* result(describeRemember(outcome));
    }),
  ),
});
