import { OrchestratorMcpFailure } from "@orbit/contracts";
import * as Effect from "effect/Effect";

import { type AppText, describeApp, toAppCommand } from "../../../apps/AppReply.ts";
import { sendComputerCommand } from "../../../computer/ComputerClient.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { AppsToolkit } from "./tools.ts";

/** A success returns its words. Every other outcome is a failure, so no model reads it as done. */
const result = (outcome: AppText) =>
  outcome.ok
    ? Effect.succeed({ text: outcome.text })
    : Effect.fail(new OrchestratorMcpFailure({ code: "capability_denied", message: outcome.text }));

// The hub checks the page and records the proposal. This layer only words the outcome (ADR-076).
export const layer = McpToolAccess.toLayer(AppsToolkit, {
  app: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const command = toAppCommand(input);
      if ("ok" in command) return yield* result(command);
      const outcome = yield* Effect.promise(() => sendComputerCommand(command));
      return yield* result(describeApp(outcome, input.action));
    }),
  ),
});
