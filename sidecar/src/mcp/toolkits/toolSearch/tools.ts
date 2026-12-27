import { OrchestratorMcpFailure } from "@orbit/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";

const ToolSearchTool = Tool.make(McpToolExposure.TOOL_SEARCH, {
  description:
    "Load Orbit tools you do not have yet, then call them by name. Search by name or purpose: threads (orbit_thread_*), projects (orbit_project_*), worktrees, preview_* browser, device_*, app (make or change an artifact, a small app the owner keeps in Artifacts: use it, not html_render, when asked to make an app or tool), plan (split a big goal into a plan of portions that the owner approves in Work > Plans), agent (give a task to another Orbit agent: list the agents, then run one, no limit on calls), remember (save a lasting fact about the owner at once: the owner sees it on the Memory page), reply_draft (save a reply draft for the owner on the Replies page, for example for a Gmail message: it never sends),html_preview/html_render, schedule_task, pull requests and guides, attachments, request_secret, environment links. Exact names work too.",
  parameters: Schema.Struct({ query: Schema.String.check(Schema.isMaxLength(500)) }),
  success: Schema.Struct({
    tools: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String })),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext.McpInvocationContext, McpToolExposure.McpToolExposure],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const ToolSearchToolkit = Toolkit.make(ToolSearchTool);
