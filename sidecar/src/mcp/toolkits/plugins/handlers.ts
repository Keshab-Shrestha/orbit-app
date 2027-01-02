import { OrchestratorMcpFailure } from "@orbit/contracts";
import * as Effect from "effect/Effect";
import type { PluginRequest } from "../../../plugins/ChatPlugins.ts";
import { isOwnerChat } from "../../../agents/OwnerChat.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import { loadCaller } from "../../threadAccess.ts";
import { PluginToolkit } from "./tools.ts";

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const handle = Effect.fn("plugins.handle")(function* (request: PluginRequest) {
  const context = yield* loadCaller();
  yield* assertNotLinked(context, "use connected apps");
  const host = context.scope.thread?.chatPlugins;
  if (
    !context.caller ||
    !isOwnerChat(context.caller) ||
    !host ||
    context.scope.thread?.subagent === true
  ) {
    return yield* denied("Connected apps require a local, owner-authorized chat.");
  }
  const project = context.caller.projectId;
  const text = yield* Effect.tryPromise({
    try: (signal) => host(project, request, signal),
    catch: () =>
      denied(
        request.tool
          ? "Call declined, failed, or outcome unknown. Check plugin activity before retrying."
          : "Check this chat’s plugin selection, account sign-in and connection test.",
      ),
  });
  return { text };
});

export const layer = McpToolAccess.toLayer(PluginToolkit, {
  plugin_tools: McpToolAccess.actsAsCaller((input) => handle({ server: input.server })),
  plugin_call: McpToolAccess.actsAsCaller((input) => handle(input)),
});
