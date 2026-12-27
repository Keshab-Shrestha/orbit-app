import { OrchestratorMcpFailure, type SuggestionSource } from "@orbit/contracts";
import * as Effect from "effect/Effect";

import { sendComputerCommand } from "../../../computer/ComputerClient.ts";
import { type ImproveText, describeImprove, toImproveCommand } from "../../../improve/ImproveReply.ts";
import * as TaskRunService from "../../../taskRuns/TaskRunService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import { ImproveToolkit } from "./tools.ts";

/** A success returns its words. Every other outcome is a failure the model reads as text, never a crash. */
const result = (outcome: ImproveText) =>
  outcome.ok
    ? Effect.succeed({ text: outcome.text })
    : Effect.fail(new OrchestratorMcpFailure({ code: "capability_denied", message: outcome.text }));

export interface ImproveLayerOptions {
  readonly sendCommand?: typeof sendComputerCommand;
}

// The hub records the edit for review. This layer only finds the calling task (the hub refuses a self edit) and words the outcome.
export const layerWith = (options: ImproveLayerOptions = {}) => {
  const sendCommand = options.sendCommand ?? sendComputerCommand;
  return McpToolAccess.toLayer(ImproveToolkit, {
    improve: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        // The task of the calling run, found as the agent tool finds it. The main chat has no task.
        let callerTaskId: string | undefined;
        let sourceRef: SuggestionSource | undefined;
        if (input.action === "edit") {
          const { caller, scope } = yield* loadCaller();
          const threadId = caller?.id ?? scope.thread?.threadId;
          if (threadId) {
            const taskRuns = yield* TaskRunService.TaskRunService;
            const run = yield* taskRuns.latestForThread(threadId).pipe(Effect.orElseSucceed(() => null));
            callerTaskId = run?.taskId;
            const title = caller?.title.replace(/\s+/g, " ").trim();
            sourceRef = {
              threadId,
              environmentId: scope.environmentId,
              ...(title ? { title: Array.from(title).slice(0, 200).join("") } : {}),
              ...(run ? { taskRunId: run.id } : {}),
            };
          }
        }
        const command = toImproveCommand(input, callerTaskId);
        if ("ok" in command) return yield* result(command);
        const outcome = yield* Effect.promise(() => sendCommand(command.op === "edit" && sourceRef ? { ...command, source_ref: sourceRef } : command));
        return yield* result(describeImprove(outcome, input.action));
      }),
    ),
  });
};

export const layer = layerWith();
