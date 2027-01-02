import { desktopRouting } from "../../../agents/SpecialistRouting.ts";
import { OrchestratorMcpClientRequestId, OrchestratorMcpFailure } from "@orbit/contracts";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { Tool, Toolkit } from "effect/ai";

import { ProjectService } from "../../../project/ProjectService.ts";
import * as GoalService from "../../../goals/GoalService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TaskRunService from "../../../taskRuns/TaskRunService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";

// ADR-082. One tool. The handler requires the caller's orchestration grant before
// listing agents or asking the hub to do work. Delegated work gets the caller's
// rights, and no more. The tool never waits for the answer. The answer comes back
// to this thread as a delegated task (ADR-125).
const AgentTool = Tool.make("agent", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    TaskRunService.TaskRunService,
    ProjectService,
    GoalService.GoalService,
    SqlClient.SqlClient,
    OrchestratorMcpService.OrchestratorMcpService,
  ],
  success: Schema.Struct({ text: Schema.String }),
  description:
    "Every action requires this chat's current Orbit orchestration grant. Calls from child/subagent contexts cannot use owner-only actions. " +
    (desktopRouting
      ? "In owner chats automatically delegate actionable work to existing Orbit teammates. In an assigned agent thread execute your own work directly. For an unnamed specialist use action run with a descriptive title and instructions. Omit agent to match the current soul and skills. Split portions may also omit agent. Honor explicit choices. Orbit alone copies a busy teammate. "
      : "Give work to another Orbit agent. Use it when the owner asks you to hand something to an agent (\"ask Mira to ...\", \"@Mira find ...\"). ") +
    (desktopRouting ? "In owner chats use action consult to ask a named or automatic specialist one read-only question in instructions. Include only shareable facts. Consult returns advice directly, has no tools or file access and cannot approve work. For coordinated local implementation, use action split with coordinated=true and one writer portion specifying outputs, instructions and criteria. Orbit automatically adds a tool-free designer and independent reviewer and can return defects once to the same writer. Honor named designer and reviewer choices. For a standalone question in a split use consultation=advice or design on a portion without outputs. Give the question, relevant evidence and dependsOn. For an explicit independent review of a single writer use reviewRole=review with correctOnce=true only when local corrections are authorized. Never add work or switch providers against owner instructions. " : "") +
    "action catalog returns the public worker control descriptions and Studio layout format. It reads no private state and grants no control. " +
    "For a teammate selected as @Name [id], use the exact bracketed id in agent and split. Quoted examples are not requests. " +
    (desktopRouting ? "Use action list when you need the roster. " : "action list shows the workers: call it first. ") +
    "The bot of a project plans broad goals in its own chats. The bot calls split {title, lessons?, portions: [{agent, title, instructions?, dependsOn?, proof: {kind, how}}]} (title is the name of the job; lessons holds the codes of your lessons that the plan uses; use as many portions as the work needs, and let parts that do not depend on each other run at once). proof says how the owner can see that the portion is really done. kind pictures: a page or a design, with pictures before and after. kind check: code, and how is the exact check command, for example npm test. kind file: text or research, and how names the file. kind answer: only a question or a search, with nothing to change. how is one short line in plain words. Orbit looks for the proof itself. In dependsOn, list the 1-based numbers of earlier results this assignment requires. Orbit schedules the work automatically, so end the turn after the split. " +
    (desktopRouting ? "Map each explicit deliverable and constraint in the original request to an assignment. Keep the user’s exact quantities and exclusions. For each assignment include criteria (one short check per requirement) and, only for file writers, outputs (specific relative file paths that must change, no directory or glob). In instructions list known project inputs on separate Source: path lines. Use Source: path -> output for links specific to one deliverable. Give each file one writer or explicitly sequence changes with dependsOn. Include a separate read-only reviewer for multi-part deliverables. For consequential work split preparation, independent verification and any authorized external action. Give the verifier reviewRole review with dependsOn pointing to preparation by a different agent. Mark the external action reviewRole after-review with dependsOn pointing to the review. Review does not grant permission. " : "") +
    "action run {agent, title, instructions?} makes a task for that agent (a name or an id from the list) and starts it in its own thread. " +
    (desktopRouting ? "Do not request agent creation. " :
    "action create {agent: the new name, role: one short line, soul?, department?} proposes a NEW worker for the whole app. " +
    "Use it only when action list shows no agent that fits. " +
    "The agent does not exist until the owner approves it on the Crew page, so end your turn after you propose it. " +
    "The soul is ONE Markdown text: who the agent is, how it works, its rules. " +
    "The proposal waits for the owner to approve it on the Crew page. There is no kit and there are no tool presets: the owner grants folders, browser and skills after approval. ") +
    "Give a clear title and put everything the agent needs in instructions: it does not see this chat. " +
    "action create_skill {skillName, skillDescription?, skillBody} makes an own skill at once: a Markdown text that says when to use it and the steps. Only a chat that the owner started may. No secret in the text. No agent has the skill until the owner gives it. " +
    "Choose the best specialist for each assignment. Orbit creates a teammate when that specialist is working and queues work when all four slots are in use. " +
    "run does not wait. The answer of the agent comes back to this thread automatically. The reply says how to read it early. " +
    "The task shows on the Board. You can call the same agent many times, and the called agent can call agents too. The called agent gets the same rights as this thread.",
  parameters: Schema.Struct({
    clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
    action: Schema.Literals(["catalog", "list", "run", "split", "consult", "create", "create_skill"]),
    skillName: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
    skillDescription: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
    skillBody: Schema.optional(Schema.String.check(Schema.isMaxLength(20_000))),
    agent: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
    role: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
    soul: Schema.optional(Schema.String.check(Schema.isMaxLength(20_000))),
    tier: Schema.optional(Schema.Literals(["manager", "agent"])),
    department: Schema.optional(Schema.String.check(Schema.isMaxLength(40))),
    reportsTo: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
    worker: Schema.optional(Schema.Struct({
      name: Schema.String.check(Schema.isMaxLength(80)),
      role: Schema.String.check(Schema.isMaxLength(200)),
      soul: Schema.optional(Schema.String.check(Schema.isMaxLength(20_000))),
    })),
    title: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
    instructions: Schema.optional(Schema.String.check(Schema.isMaxLength(20_000))),
    /** The codes of the lessons that the plan of a project bot uses. */
    lessons: Schema.optional(Schema.Array(Schema.String.check(Schema.isMaxLength(40))).check(Schema.isMaxLength(30))),
    coordinated: Schema.optional(Schema.Boolean),
    designer: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
    reviewer: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
    portions: Schema.optional(
      Schema.Array(
        Schema.Struct({
          dependsOn: Schema.optional(Schema.Array(Schema.Int)),
          proof: Schema.optional(Schema.Struct({
            kind: Schema.Literals(["pictures", "check", "file", "answer"]),
            how: Schema.String.check(Schema.isMaxLength(200)),
          })),
          outputs: Schema.optional(Schema.Array(Schema.String.check(Schema.isMaxLength(400)))),
          criteria: Schema.optional(Schema.Array(Schema.String.check(Schema.isMaxLength(500)))),
          consultation: Schema.optional(Schema.Literals(["advice","design"])),
          correctOnce: Schema.optional(Schema.Boolean),
          reviewRole: Schema.optional(Schema.Literals(["review","after-review"])),
          agent: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
          title: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
          instructions: Schema.optional(Schema.String.check(Schema.isMaxLength(20_000))),
        }),
      ),
    ),
    isolated: Schema.optional(Schema.Boolean),
  }),
})
  .annotate(Tool.Title, "Call an agent")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

export const AgentsToolkit = Toolkit.make(AgentTool);
