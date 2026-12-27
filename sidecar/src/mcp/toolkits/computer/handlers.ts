import { OrchestratorMcpFailure } from "@orbit/contracts";
import * as Effect from "effect/Effect";

import {
  computerEnabled,
  newComputerSessionId,
  sendComputerCommand,
} from "../../../computer/ComputerClient.ts";
import {
  type ComputerText,
  createComputerReplies,
  describeHalt,
} from "../../../computer/ComputerReply.ts";
import { createScreenGuard } from "../../../computer/ScreenGuardSession.ts";
import { layaClient } from "../../../decision/layaClient.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { directShortcutRequest } from "../../../computer/shortcutOrigin.ts";
import { isOwnerChat } from "../../../agents/OwnerChat.ts";
import { TaskRunService } from "../../../taskRuns/TaskRunService.ts";
import { parseTask, runTask } from "../../../computer/ComputerTask.ts";
import { observeStart, observeInput, endObservation } from "../../../computer/StandardEvidence.ts";
import {
  claimComputer,
  computerChoice,
  finishComputer,
  standardSession,
} from "../../../computer/ExecutionRoute.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { desktopRouting } from "../../../agents/SpecialistRouting.ts";
import { lazyPlanner, localUsage, openComputerPlanner } from "../../../provider/ComputerPlanner.ts";
import { ComputerToolkit } from "./tools.ts";

const OFF =
  "Computer control is off. Only the owner can turn it on, in Settings, Computer. Do not try again and do not find another way.";

/** A success returns its words. Every other outcome is a failure, so no model reads it as done. */
const result = (outcome: ComputerText) =>
  outcome.ok
    ? Effect.succeed({ text: outcome.text })
    : Effect.fail(new OrchestratorMcpFailure({ code: "capability_denied", message: outcome.text }));

/** The real gate is the Rust hub. This stops a call early while the switch is off (hidden tools stay refused). */
const requireOn = Effect.promise(() => computerEnabled()).pipe(
  Effect.filterOrFail(
    (enabled) => enabled,
    () => new OrchestratorMcpFailure({ code: "capability_denied", message: OFF }),
  ),
);

// ADR-175. The screen guard: when the owner turned it on, the local Laya model scores the text of a look, and a suspicious score taints the session.
// The state and the check live in ScreenGuardSession.ts. One guard serves every session of this sidecar.
const replies = createComputerReplies();
const screenGuard = createScreenGuard(layaClient.predict);

const attempted = new Set<string>();
const plannedRuns = new Map<string, string>();

const ownerGoal = Effect.fn("computer.ownerGoal")(
  function* (caller: McpInvocationContext.McpThreadCaller, goal: string, planner = false) {
    const service = yield* ThreadManagement.ThreadManagementService;
    if (caller.subagent || caller.threadId.startsWith("quick-")) return false;
    const shell = yield* service.getThreadShell(caller.threadId);
    if (
      !shell ||
      shell.deletedAt !== null ||
      shell.archivedAt ||
      shell.interactionMode === "plan" ||
      !isOwnerChat(shell)
    )
      return false;
    const taskRuns = yield* TaskRunService;
    if ((yield* taskRuns.latestForThread(caller.threadId)) !== null) return false;
    const { runs } = yield* service.getThreadRecords(caller.threadId, ["runs"], {
      runStatuses: ["running"],
    });
    const run = runs[0];
    if (
      !run ||
      runs.length !== 1 ||
      run.threadId !== caller.threadId ||
      shell.activeRunId !== run.id ||
      run.providerInstanceId !== caller.providerInstanceId
    )
      return false;
    const { messages } = yield* service.getThreadRecords(caller.threadId, ["messages"], {
      messageIds: [run.userMessageId],
    });
    const message = messages[0];
    if (
      !message ||
      message.id !== run.userMessageId ||
      message.runId !== run.id ||
      !directShortcutRequest(run, message) ||
      message.attachments.length ||
      message.text.trim() !== goal ||
      attempted.has(run.id)
    )
      return false;
    if (attempted.size >= 512) attempted.delete(attempted.values().next().value!);
    attempted.add(run.id);
    if (planner) {
      if (plannedRuns.size >= 512) plannedRuns.delete(plannedRuns.keys().next().value!);
      plannedRuns.set(caller.threadId, run.id);
    }
    return true;
  },
  Effect.orElseSucceed(() => false),
);

const withWarning = (described: ComputerText, warning: string): ComputerText =>
  warning === "" ? described : { ok: described.ok, text: `${described.text}${warning}` };

export const layer = McpToolAccess.toLayer(
  ComputerToolkit,
  Effect.gen(function* () {
    // The setting is read per look, so a switch in Settings counts at once. A settings error means off.
    const {
      getSettings,
      managedPolicy,
      verifiedGuardOff = Effect.succeed(false),
    } = yield* ServerSettings.ServerSettingsService;
    const connection = yield* Effect.serviceOption(SqlClient.SqlClient);
    const db = desktopRouting && connection._tag === "Some" ? connection.value : null;
    const guardOn = getSettings.pipe(
      Effect.map((settings) => settings.screenGuard),
      Effect.orElseSucceed(() => false),
    );
    return {
      computer_task: McpToolAccess.actsAsCaller(({ goal, apps }) =>
        Effect.gen(function* () {
          yield* requireOn;
          const caller = (yield* McpInvocationContext.McpInvocationContext).thread;
          const task = parseTask(goal, apps[0] ?? "");
          const current = getSettings.pipe(Effect.orElseSucceed(() => null));
          const settings = yield* current;
          const fallback = {
            text: "Planner unavailable. No planner input sent. Use the standard computer tools only if authorized.",
          };
          if (
            managedPolicy ||
            !task ||
            !caller ||
            caller.providerInstanceId !== "claudeAgent" ||
            !settings ||
            !settings.computerPlanner ||
            settings.computerPlanner === "off"
          )
            return yield* result({ ok: false, text: fallback.text });
          const connect = yield* openComputerPlanner(settings);
          if (!connect) return fallback;
          if (!(yield* ownerGoal(caller, goal, true)))
            return yield* result({
              ok: false,
              text: "No new direct owner request. Stop and do not repeat prior actions.",
            });
          const session_id = newComputerSessionId();
          const run = plannedRuns.get(caller.threadId)!;
          const method = db
            ? yield* claimComputer(db, run, caller.threadId, session_id).pipe(
                Effect.orElseSucceed(() => null),
              )
            : "planner";
          if (!method)
            return yield* result({
              ok: false,
              text: "No eligible new computer task. Stop and do not repeat any actions.",
            });
          let target = task.app;
          if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/iu.test(target)) {
            const resolved = yield* Effect.promise((signal) =>
              sendComputerCommand({ cmd: "planner_resolve", app: target }, signal),
            );
            if (
              resolved.kind !== "reply" ||
              !resolved.reply.ok ||
              typeof resolved.reply.bundle !== "string"
            ) {
              if (db)
                yield* finishComputer(
                  db,
                  session_id,
                  settings.computerPlanner,
                  localUsage(),
                  "ambiguous",
                ).pipe(Effect.ignoreCause);
              return {
                text: "Stopped before input. Could not uniquely identify this running Mac app. Ask the owner to open it or give its bundle ID. Do not retry.",
              };
            }
            target = resolved.reply.bundle;
          }
          const threads = yield* ThreadManagement.ThreadManagementService;
          const enabledLimit = Effect.gen(function* () {
            const now = yield* current;
            const active = yield* threads
              .getThreadShell(caller.threadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (
              !active ||
              active.activeRunId !== run ||
              active.archivedAt ||
              active.deletedAt ||
              active.providerInstanceId !== caller.providerInstanceId ||
              active.interactionMode === "plan" ||
              !now ||
              now.computerPlanner !== settings.computerPlanner ||
              now.screenGuard !== settings.screenGuard ||
              now.providerInstances[caller.providerInstanceId]?.enabled === false ||
              screenGuard.isTainted(session_id) ||
              !(yield* Effect.promise(() => computerEnabled()))
            )
              return 0;
            return (yield* verifiedGuardOff) ? 8 : now.screenGuard ? 1 : 0;
          });
          if (!(yield* enabledLimit)) {
            if (db)
              yield* finishComputer(
                db,
                session_id,
                settings.computerPlanner,
                localUsage(),
                "guard",
              ).pipe(Effect.ignoreCause);
            return { text: "Stopped before input because settings changed. Do not retry." };
          }
          const limit = Effect.gen(function* () {
            const status = yield* Effect.promise(() => sendComputerCommand({ cmd: "status" }));
            if (
              status.kind !== "reply" ||
              !status.reply.ok ||
              !status.reply.enabled ||
              !status.reply.live
            )
              return 0;
            const active = status.reply.activeSession as
              | { id?: string; phase?: string; tainted?: boolean }
              | undefined;
            if (active?.id !== session_id || active.phase !== "active" || active.tainted !== false)
              return 0;
            return yield* enabledLimit;
          });
          let reason = "interrupted";
          return yield* Effect.acquireUseRelease(
            Effect.sync(() => lazyPlanner(connect)),
            (planner) =>
              runTask(task, planner, {
                record: (_, why) => {
                  reason = why;
                },
                direct: method === "direct",
                start: Effect.promise((signal) =>
                  sendComputerCommand(
                    {
                      cmd: "start",
                      session_id,
                      goal,
                      apps: [target],
                      chat_id: caller.threadId,
                    },
                    signal,
                  ),
                ),
                limit,
                safe: Effect.fn("computer.safe")(function* (
                  outcome: import("../../../computer/ComputerClient.ts").ComputerOutcome,
                ) {
                  if (
                    outcome.kind !== "reply" ||
                    outcome.reply.ok !== true ||
                    outcome.reply.session_id !== session_id
                  )
                    return false;
                  const warning = yield* screenGuard.warning(
                    Effect.succeed(settings.screenGuard),
                    session_id,
                    outcome,
                    true,
                  );
                  return !warning && !screenGuard.isTainted(session_id) && (yield* limit) > 0;
                }),
                batch: (action) =>
                  Effect.promise((signal) =>
                    sendComputerCommand({ cmd: "do", session_id, action }, signal),
                  ),
              }).pipe(
                Effect.map((text) => ({
                  text: `Computer task session_id: ${session_id}. Planner USD ${planner.reportedUsd ?? "unavailable"}, ${text}`,
                })),
              ),
            (planner) =>
              Effect.gen(function* () {
                screenGuard.forget(session_id);
                yield* Effect.promise(() => sendComputerCommand({ cmd: "halt", session_id })).pipe(
                  Effect.ensuring(Effect.sync(() => planner.close())),
                );
                if (db && planner.usage)
                  yield* finishComputer(
                    db,
                    session_id,
                    settings.computerPlanner,
                    planner.usage,
                    reason,
                  ).pipe(Effect.ignoreCause);
              }),
          );
        }),
      ),
      computer_start: McpToolAccess.actsAsCaller(({ goal, apps }) =>
        Effect.gen(function* () {
          yield* requireOn;
          const sessionId = newComputerSessionId();
          // ADR-055: the hub remembers the owner's approval for this chat. The id is the caller's thread from the credential.
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const chatId = scope.thread?.threadId;
          let standardRun: string | undefined;
          if (db && chatId) {
            const threadService = yield* ThreadManagement.ThreadManagementService;
            const shell = yield* threadService
              .getThreadShell(chatId)
              .pipe(Effect.orElseSucceed(() => null));
            const decision = shell?.activeRunId
              ? yield* computerChoice(db, shell.activeRunId, chatId).pipe(
                  Effect.orElseSucceed(() => null),
                )
              : null;
            if (shell?.activeRunId && decision && !decision.session)
              standardRun = shell.activeRunId;
            if (
              (decision?.session && decision.actual !== "standard") ||
              decision?.chosen === "native" ||
              decision?.chosen === "mcp"
            )
              return yield* result({
                ok: false,
                text: decision.session
                  ? "The task already started. Do not retry."
                  : "This read-only request uses a direct tool. Do not operate the desktop.",
              });
          }
          if (chatId && plannedRuns.has(chatId)) {
            const threadService = yield* ThreadManagement.ThreadManagementService;
            const active = yield* threadService
              .getThreadShell(chatId)
              .pipe(Effect.orElseSucceed(() => null));
            if (!active || active.activeRunId === plannedRuns.get(chatId))
              return yield* result({
                ok: false,
                text: "This turn already used the planner. Report its outcome and wait for a new owner request.",
              });
            plannedRuns.delete(chatId);
          }
          const unguarded = yield* verifiedGuardOff;
          const outcome = yield* Effect.promise(() =>
            sendComputerCommand({
              cmd: "start",
              session_id: sessionId,
              goal,
              apps: [...apps],
              ...(chatId === undefined ? {} : { chat_id: chatId }),
            }),
          );
          const warning = yield* screenGuard.warning(guardOn, sessionId, outcome);
          if (
            db &&
            standardRun &&
            scope.thread &&
            apps.length === 1 &&
            !warning &&
            outcome.kind === "reply" &&
            outcome.reply.started === true &&
            parseTask(goal) &&
            (yield* ownerGoal(scope.thread, goal)) &&
            (yield* standardSession(db, standardRun, scope.thread.threadId, sessionId).pipe(
              Effect.orElseSucceed(() => false),
            ))
          ) {
            observeStart(sessionId, goal, outcome.reply);
          }
          if (
            scope.thread &&
            apps.length === 1 &&
            goal.length <= 500 &&
            !/\p{Cc}/u.test(goal) &&
            outcome.kind === "reply" &&
            outcome.reply.started === true &&
            outcome.reply.live === true &&
            outcome.reply.refreshed === true &&
            !outcome.reply.ended &&
            unguarded &&
            !warning &&
            !screenGuard.isTainted(sessionId) &&
            (yield* ownerGoal(scope.thread, goal)) &&
            (yield* verifiedGuardOff)
          ) {
            const command = yield* Effect.promise(() =>
              sendComputerCommand({ cmd: "reflex", session_id: sessionId, screen_guard: false }),
            );
            if (command.kind !== "reply" || command.reply.matched !== false) {
              const alert = yield* screenGuard.warning(guardOn, sessionId, command);
              if (alert || !(yield* verifiedGuardOff)) {
                yield* Effect.promise(() =>
                  sendComputerCommand({ cmd: "block_shortcuts", session_id: sessionId }),
                );
              }
              const kind =
                command.kind === "reply"
                  ? String(command.reply.command_kind ?? "command")
                  : "command";
              const response = replies.action(command, kind, sessionId);
              return yield* result(
                withWarning(
                  {
                    ok: response.ok,
                    text: `Session started. session_id: ${sessionId}. ${kind === "batch" ? "Recipe replay" : "Instant command"} attempted. Do not repeat prior inputs. ${response.text}`,
                  },
                  alert,
                ),
              );
            }
          }
          return yield* result(withWarning(replies.start(outcome, sessionId), warning));
        }),
      ),
      computer_do: McpToolAccess.actsAsCaller(({ session_id, action }) =>
        Effect.gen(function* () {
          yield* requireOn;
          const chat = (yield* McpInvocationContext.McpInvocationContext).thread;
          if (db && chat) {
            const service = yield* ThreadManagement.ThreadManagementService;
            const shell = yield* service
              .getThreadShell(chat.threadId)
              .pipe(Effect.orElseSucceed(() => null));
            const decision = shell?.activeRunId
              ? yield* computerChoice(db, shell.activeRunId, chat.threadId).pipe(
                  Effect.orElseSucceed(() => null),
                )
              : null;
            if (
              decision?.chosen === "native" ||
              decision?.chosen === "mcp" ||
              (decision?.session && decision.actual !== "standard") ||
              (shell?.activeRunId && plannedRuns.get(chat.threadId) === shell.activeRunId)
            )
              return yield* result({
                ok: false,
                text: "This request does not allow additional computer actions. Report the current result.",
              });
          }
          const guardOff = (yield* verifiedGuardOff) && !screenGuard.isTainted(session_id);
          const guarded = action.kind === "batch" && !guardOff;
          const outcome = yield* Effect.promise(() =>
            sendComputerCommand({
              cmd: "do",
              session_id,
              ...(guardOff ? { guard_off: true } : {}),
              action: guarded ? { ...action, screen_guard: true } : action,
              ...(screenGuard.isTainted(session_id) ? { tainted: true } : {}),
            }),
          );
          const warning = yield* screenGuard.warning(guardOn, session_id, outcome);
          const observed = observeInput(
            session_id,
            action,
            outcome,
            !warning && !screenGuard.isTainted(session_id),
          );
          if (db && observed)
            yield* finishComputer(db, session_id, "", localUsage(), observed).pipe(
              Effect.ignoreCause,
            );
          if (guardOff && (warning || !(yield* verifiedGuardOff))) {
            yield* Effect.promise(() =>
              sendComputerCommand({ cmd: "block_shortcuts", session_id }),
            );
          }
          return yield* result(
            withWarning(replies.action(outcome, action.kind, session_id), warning),
          );
        }),
      ),
      // A halt is the safe direction, so it goes to the hub even when the status says off.
      computer_halt: McpToolAccess.actsAsCaller(({ session_id }) =>
        Effect.gen(function* () {
          screenGuard.forget(session_id);
          if (db && endObservation(session_id))
            yield* finishComputer(db, session_id, "", localUsage(), "unverified").pipe(
              Effect.ignoreCause,
            );
          replies.forget();
          const outcome = yield* Effect.promise(() =>
            sendComputerCommand({ cmd: "halt", session_id }),
          );
          return yield* result(describeHalt(outcome));
        }),
      ),
    };
  }),
);
