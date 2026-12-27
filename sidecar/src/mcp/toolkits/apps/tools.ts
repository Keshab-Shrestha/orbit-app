import { OrchestratorMcpFailure } from "@orbit/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// ADR-076. One tool. create and update apply at once (the owner can go back to an older version); remove records a proposal that the owner approves on the Artifacts page.
// It carries no capability, so it is listed even when the computer switch is off (apps are not computer control).
const AppTool = Tool.make("app", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext.McpInvocationContext, ThreadManagementService.ThreadManagementService],
  success: Schema.Struct({ text: Schema.String }),
  description:
    "When the owner asks you to make an artifact (an app or a small tool) (a tracker, a timer, a list), use this, not html_render and not a file. It creates a small artifact that runs inside Orbit's window (Artifacts), or changes one. action list; read {id} (returns the HTML, to edit it); create {name, description, html, ask?}; update {id, name, description, html, ask?}; remove {id}. " +
    "An artifact is ONE complete HTML file with all CSS and JavaScript inline. It runs in a sandbox: no network (no fetch, external scripts, fonts or images: use data: images), no files, no other artifact's data. " +
    "In the page, window.orbit offers: await orbit.storage.get(key) (string or null), orbit.storage.set(key, string), orbit.storage.remove(key), orbit.storage.list(). Values are strings: use JSON.stringify. With ask:true the page may also await orbit.ask(question) for a short text answer. " +
    "Design for a small window, support light and dark (prefers-color-scheme), use large labelled buttons. create and update apply at once; the owner can go back to an older version on the Artifacts page. Keep one concern per update, and send the FULL html (the whole page, not a patch). remove needs the owner: it is a proposal and nothing is removed until the owner approves on the Artifacts page. " +
    "Other kinds: set kind on create (it cannot change later). kind 'markdown': a document to read (notes, a plan, a report). Put the whole Markdown text in `html`: headings, lists, bold, inline code and code blocks. Raw HTML in it is shown as text, never run. " +
    "kind 'svg': a picture (a diagram, a logo, a chart). Put the whole SVG, starting with <svg>, in `html`: plain shapes, text and inline styles only. No script, no event attributes, no foreignObject, no outside address. Use a Markdown or SVG artifact when nothing needs to run; use the default html only for something interactive.",
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "read", "create", "update", "remove"]),
    id: Schema.optional(Schema.String.check(Schema.isMaxLength(40))),
    name: Schema.optional(Schema.String.check(Schema.isMaxLength(40))),
    description: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
    html: Schema.optional(Schema.String.check(Schema.isMaxLength(200_000))),
    kind: Schema.optional(Schema.Literals(["html", "markdown", "svg"])),
    ask: Schema.optional(Schema.Boolean),
  }),
})
  .annotate(Tool.Title, "Make an artifact")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

export const AppsToolkit = Toolkit.make(AppTool);
