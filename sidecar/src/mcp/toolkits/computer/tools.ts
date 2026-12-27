import { OrchestratorMcpFailure } from "@orbit/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { TaskRunService } from "../../../taskRuns/TaskRunService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// ADR-038. Two tools and a halt. Field names equal core/orbit-computer/src/action.rs.
// The tools are listed only while the owner's switch is on (see McpHttpServer `capabilityOfTool`).
const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
  success: Schema.Struct({ text: Schema.String }),
};
const SessionId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));
const Text = Schema.String.check(Schema.isMaxLength(8_000));

const ComputerStartTool = Tool.make("computer_start", {
  ...shared,
  dependencies: [...shared.dependencies, TaskRunService],
  description:
    "Control real Mac apps. Prefer authorized direct tools. Give a goal and 1–10 bundle IDs. Settings enables sessions. Sensitive actions need owner review. Stop on refusal or OWNER_HALTED (30s). Returns session_id, learned controls and the window for one app. An exact owner request may already have run a command or recipe. Check the result and never repeat prior inputs.",
  parameters: Schema.Struct({
    goal: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_000)),
    apps: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(10),
    ),
  }),
})
  .annotate(Tool.Title, "Start computer session")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

// A batch step is one action object plus an optional `expect {label, value}`. The Rust hub parses every step with the same rules as a
// single action (core/orbit-computer/src/batch.rs), so the schema here only bounds the shape. This keeps the tool list small.
const BatchStep = Schema.Record(Schema.String, Schema.Unknown);

const ComputerDoTool = Tool.make("computer_do", {
  ...shared,
  description:
    "Use the latest window and element IDs. open {app} launches and reads a window. look {app, window_id?} lists other windows. For NO_WINDOW ask the owner to open one. Coach via point {element,label?,shape?}. Inputs return a fresh window. click {element}, type {element?,text} (defaults to focus), key {keys}, scroll {element?,dy}, set_value {element,value}. batch {steps} takes one or more clicks, types, keys or set_value by element or label (+role), optional expect {label,value}. On yield, verify the window and submit only remaining steps. Stop for owner approval if requested. Never repeat unconfirmed steps.",
  parameters: Schema.Struct({
    session_id: SessionId,
    action: Schema.Struct({
      kind: Schema.Literals(["look", "open", "click", "type", "key", "scroll", "set_value", "point", "batch"]),
      label: Schema.optional(Schema.String.check(Schema.isMaxLength(60))),
      shape: Schema.optional(Schema.Literals(["ring", "box", "underline", "arrow"])),
      app: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
      window_id: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000_000 }))),
      element: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000 }))),
      text: Schema.optional(Text),
      keys: Schema.optional(
        Schema.Array(Schema.String.check(Schema.isMaxLength(32))).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(6),
        ),
      ),
      dy: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: -50, maximum: 50 }))),
      value: Schema.optional(Text),
      steps: Schema.optional(Schema.Array(BatchStep).check(Schema.isMinLength(1))),
    }),
  }),
})
  .annotate(Tool.Title, "Use the computer")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

const ComputerHaltTool = Tool.make("computer_halt", {
  ...shared,
  description: "End the computer session now.",
  parameters: Schema.Struct({ session_id: SessionId }),
})
  .annotate(Tool.Title, "Halt computer session")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const ComputerTaskTool = Tool.make("computer_task", {
  ...shared,
  dependencies: [...shared.dependencies, TaskRunService],
  description: 'Automatically use for an owner asking to click several named buttons in order and check a quoted result in one Mac app. Example: In Calculator, click One then Two and verify "12". Pass the exact user message as goal and the app name or bundle ID exactly as written in apps. The session closes automatically. Report any stop without retrying.',
  parameters: Schema.Struct({
    goal: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    apps: Schema.Array(Schema.String.check(Schema.isMaxLength(200))).check(Schema.isMinLength(1), Schema.isMaxLength(1)),
  }),
}).annotate(Tool.Title, "Run a computer task").annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true).annotate(Tool.Idempotent, false).annotate(Tool.OpenWorld, true);

export const ComputerToolkit = Toolkit.make(ComputerTaskTool, ComputerStartTool, ComputerDoTool, ComputerHaltTool);
