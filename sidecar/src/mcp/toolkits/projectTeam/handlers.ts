import { supervisedRequest, proposalInstruction } from "@orbit/shared/goalProgress";
import { desktopRouting } from "../../../agents/SpecialistRouting.ts";
import { requiredChecks } from "@orbit/shared/runEvidence";
import { verificationFor } from "../../../workspace/verification.ts";
import { type GoalError, NOTES_MAX_BYTES, OrchestratorMcpFailure, TrimmedNonEmptyString } from "@orbit/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as GoalService from "../../../goals/GoalService.ts";
import * as ProjectTeamService from "../../../goals/ProjectTeamService.ts";
import { NOTES_RELATIVE_PATH, appendNotes, readNotes } from "../../../projectNotes/ProjectNotes.ts";
import { notesBlock, workspaceRootOf } from "../../../projectNotes/ProjectNotesEffect.ts";
import * as TaskRunService from "../../../taskRuns/TaskRunService.ts";
import { RESERVED } from "../../../goals/GoalPortions.ts";
import { type PortionFacts, deliveryReport, runtimeRequestNeedsOwner, stateOfStatus } from "@orbit/shared/projectDelivery";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import { loadCaller } from "../../threadAccess.ts";
import { ProjectTeamToolkit } from "./tools.ts";

const refusal = (message: string) => new OrchestratorMcpFailure({ code: "capability_denied", message });
const goalFailure = (error: GoalError) => refusal(error.message);

export const NO_TEAM_TEXT =
  "This project has no team yet. Call agent list, pick a manager (an agent with a team), and call agent run for it with the objective. " +
  "That manager becomes the manager of this project. Later objectives go to the same manager with project_team open.";

export const NO_NOTES_TEXT =
  "This project has no folder that Orbit can keep notes in. Keep the notes in this chat and tell the owner that no notes file exists.";

/** The message that the manager chat gets for a new objective. */
export const objectiveMessage = (objective: string): string =>
  `A new objective for this project, sent by another chat:\n\n${objective.trim()}\n\n` +
  "Plan it. Call agent list, then call agent split with the portions, and end your turn. Orbit starts ready portions automatically.";

// ADR-181 (S1). The team of the project of the calling chat.
export const layer = McpToolAccess.toLayer(ProjectTeamToolkit, {
  project_team: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, threads, caller } = yield* loadCaller();
      if (caller === undefined) return yield* refusal("This call has no thread, so no project. Call project_team from a chat.");
      // ADR-181 (S3). The notes of the project. They need no team: any chat of the project may read them.
      if (input.action === "notes_read" || input.action === "notes_append") {
        const root = yield* workspaceRootOf(caller.projectId);
        if (root === null) return { text: NO_NOTES_TEXT };
        if (input.action === "notes_read") {
          const read = yield* Effect.promise(() => readNotes(root));
          if (!read.ok) return yield* refusal(read.message);
          if (!read.exists) return { text: "This project has no notes yet. Call project_team notes_append to start them." };
          return { text: `${read.text}${read.truncated ? `\n\n(The file is longer. Only the first ${NOTES_MAX_BYTES / 1024} KB are shown.)` : ""}` };
        }
        // A note changes a file in the repository. A chat that plans only, or whose changes need approval, may not do that.
        if (caller.runtimeMode === "approval-required" || caller.interactionMode === "plan") {
          return yield* refusal("This chat plans only or needs approval for each change, so it may not write the notes file. Ask the owner to write the note.");
        }
        const at = DateTime.toDateUtc(yield* DateTime.now);
        const added = yield* Effect.promise(() => appendNotes(root, input.text ?? "", at));
        if (!added.ok) return yield* refusal(added.message);
        return {
          text:
            `Note added to ${NOTES_RELATIVE_PATH}.` +
            (added.firstWrite
              ? " This note made the file. It shows in git status as a new file. Orbit does not commit it and does not add it to .gitignore. Tell the owner: the owner decides."
              : ""),
        };
      }

      const teams = yield* ProjectTeamService.ProjectTeamService;
      const goals = yield* GoalService.GoalService;

      const team =yield* teams.get(caller.projectId).pipe(Effect.mapError(goalFailure));
      if (team === null) return { text: NO_TEAM_TEXT };
      // A manager chat that is archived or deleted is not a team any more. The next `agent run` of a manager makes a new one.
      const shell = yield* threads.getThreadShell(team.managerThreadId).pipe(Effect.orElseSucceed(() => null));
      if (shell === null || shell.archivedAt != null || shell.deletedAt != null) {
        yield* teams.clear(caller.projectId).pipe(Effect.mapError(goalFailure));
        return { text: `The manager chat of this project is gone. ${NO_TEAM_TEXT}` };
      }

      if (input.action === "show") {
        const goal = yield* goals.get(team.goalTaskId).pipe(Effect.mapError(goalFailure));
        return {
          text: `The manager of this project is agent ${team.managerAgentId}, in chat ${team.managerThreadId}. The state of its goal is ${goal?.status ?? "unknown"}.`,
        };
      }

      // ADR-181 (S6). The delivery check: the state of each part of the last split, and the label that Orbit sets from its chat. Read only.
      if (input.action === "delivery") {
        const goal = yield* goals.get(team.goalTaskId).pipe(Effect.mapError(goalFailure));
        if (goal === null || (goal.status !== "approved" && !(goal.status === "proposed" && goal.portions.some((p) => p.approved)))) {
          return { text: `${deliveryReport([]).text}\nThe last objective has no approved split (its state is ${goal?.status ?? "unknown"}), so nothing can be delivered yet.` };
        }
        const taskRuns = yield* TaskRunService.TaskRunService;
        const { runs } = yield* taskRuns.list({}).pipe(Effect.mapError((cause) => new OrchestratorMcpFailure({ code: "orchestration_error", message: cause.message })));
        const parts = yield* Effect.forEach(goal.portions, (portion) =>
          Effect.gen(function* () {
            const base = { agentName: portion.agentName, title: portion.title };
            const started = portion.startedTaskId !== null && portion.startedTaskId !== RESERVED;
            const latest = started ? runs.find((row) => row.taskId === portion.startedTaskId) : undefined;
            if (latest === undefined) return { ...base, state: "not_started", items: [] } satisfies PortionFacts;
            const shell = yield* threads.getThreadShell(latest.threadId).pipe(Effect.orElseSucceed(() => null));
            if (shell === null || shell.deletedAt != null) return { ...base, state: "stopped", items: [] } satisfies PortionFacts;
            const detail=(yield* taskRuns.list({history:{runId:latest.id,limit:1}}).pipe(Effect.mapError(cause=>new OrchestratorMcpFailure({code:"orchestration_error",message:cause.message})))).runs[0]?.history;
            const state = stateOfStatus(detail?.status ?? shell.status, detail?.runtimeId===shell.latestRunId && runtimeRequestNeedsOwner(shell.pendingRuntimeRequest));
            if (state !== "done" && state !== "failed") return { ...base, state, approval:runtimeRequestNeedsOwner(shell.pendingRuntimeRequest),items: [] } satisfies PortionFacts;
            // No items read: no check is seen, so the part is Reported done and never Verified.
            const records = yield* threads.getThreadRecords(latest.threadId, ["turnItems"]).pipe(Effect.orElseSucceed(() => null));
            const items = records === null ? [] : records.turnItems.map((item) => ({ position: item.ordinal, visibility: "local", item }));
            const scoped=items.filter(({item})=>item.runId && detail?.runtimeIds.includes(item.runId));
            const required=latest.skillContext?.requiredChecks ?? requiredChecks(portion.instructions,...(portion.criteria??[]));
            const observed=state==="done" ? yield* Effect.promise(()=>verificationFor(detail?.checkout ?? null,scoped.map(e=>e.item),required)) : undefined;
            return { ...base, state, required, observed,items:scoped } satisfies PortionFacts;
          }),
        );
        return { text: deliveryReport(parts).text };
      }

      const objective = (input.objective ?? "").trim();
      if (objective === "") return yield* refusal("Give the objective in the field objective.");
      if (caller.id === team.managerThreadId) {
        return yield* refusal("This chat is the manager chat of the project. Plan the work here: call agent split.");
      }
      // ADR-181 (S3). The manager gets the notes of the project with the objective, so it does not start from nothing.
      const notes = yield* notesBlock(caller.projectId);
      const orchestration = yield* OrchestratorMcpService.OrchestratorMcpService;
      const supervised=desktopRouting?supervisedRequest((yield* threads.getThreadRecords(caller.id,["messages"],{messageRoles:["user"]}).pipe(Effect.mapError(()=>refusal("Unable to confirm the project objective.")))).messages):"";
      const sent = yield* goals.reopenAndSend(
        team.goalTaskId,
        () => orchestration.sendToThread(scope, { threadId: team.managerThreadId, message: TrimmedNonEmptyString.make((supervised?supervised+"\n\n"+proposalInstruction:objectiveMessage(objective)) + notes) }),
        caller.id,supervised,
      ).pipe(Effect.catchTag("GoalError", (error) => Effect.fail(goalFailure(error))));
      if(supervised)return {text:"Sent to the project manager for planning. Wait for owner approval on the Board."};
      return {
        text:
          `Sent to the manager chat ${team.managerThreadId} (${sent.delivery}). The manager splits the work and Orbit starts ready assignments automatically. ` +
          "Follow the work in the manager chat. The tool does not wait.",
      };
    }),
  ),
});
