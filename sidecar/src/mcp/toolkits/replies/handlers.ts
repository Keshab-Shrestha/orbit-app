import { OrchestratorMcpFailure } from "@orbit/contracts";
import * as Effect from "effect/Effect";

import { sendComputerCommand } from "../../../computer/ComputerClient.ts";
import { type ReplyDraftText, describeReplyDraft, toReplyDraftCommand } from "../../../replies/ReplyDraftReply.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { RepliesToolkit } from "./tools.ts";

/** A success returns its words. Every other outcome is a failure, so no model reads it as saved. */
const result = (outcome: ReplyDraftText) =>
  outcome.ok
    ? Effect.succeed({ text: outcome.text })
    : Effect.fail(new OrchestratorMcpFailure({ code: "capability_denied", message: outcome.text }));

// The hub checks the input and saves the draft. This layer only words the outcome (ADR-102).
export const layer = McpToolAccess.toLayer(RepliesToolkit, {
  reply_draft: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const command = toReplyDraftCommand(input);
      if ("ok" in command) return yield* result(command);
      const outcome = yield* Effect.promise(() => sendComputerCommand(command));
      return yield* result(describeReplyDraft(outcome));
    }),
  ),
});
