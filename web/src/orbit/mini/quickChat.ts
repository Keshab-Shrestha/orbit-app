import {macDesktop} from "../../lib/macDefaults";
import {quickPin,validatePin} from "../setup/assignments";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import { runAtomCommand, squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@orbit/client-runtime/state/shell";
import { AuthOrchestrationOperateScope, ThreadId, type EnvironmentId } from "@orbit/contracts";
import { newMessageId, newThreadId } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShells } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { environmentServerConfigsAtom } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { quickTitleSeed } from "./miniLogic";
import { NO_MODEL_MESSAGE, resolveQuickLaunch } from "./quickLaunch";

// A dedicated namespace keeps ordinary scratch drafts, Telegram and project work separate.
const prefix = "quick-";
export function quickChats(threads: readonly EnvironmentThreadShell[], environmentId: EnvironmentId | null) {
  const activity = (thread: EnvironmentThreadShell) =>
    Date.parse(thread.latestUserMessageAt ?? thread.createdAt);
  return threads.filter(thread => thread.environmentId === environmentId &&
    thread.id.startsWith(prefix) && thread.archivedAt === null && thread.deletedAt === null)
    .sort((a, b) => activity(b) - activity(a));
}

type Request = { expected?: ThreadId | null; fresh?: boolean; text?: string; signal?: AbortSignal };

export async function quickChat(environmentId: EnvironmentId | null, request: Request = {}) {
  if (!environmentId || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
    throw new Error("Connect to the local Orbit engine to use Quick Chat.");
  }
  const run = async () => {
    const { signal, text } = request;
    signal?.throwIfAborted();
    const scratch = projectEnvironment.openScratch;
    const opened = await runAtomCommand(appAtomRegistry, scratch, { environmentId, input: {} },
      { label: scratch.label, reportFailure: false, reportDefect: true });
    if (opened._tag !== "Success") throw squashAtomCommandFailure(opened);
    const project = opened.value;
    if (!appAtomRegistry.get(threadEnvironment.snapshotAtom(environmentId))) {
      throw new Error("Quick Chat is still syncing. Try again in a moment.");
    }
    const latest = request.fresh ? undefined : quickChats(readThreadShells(), environmentId)
      .find(thread => thread.projectId === project.id && thread.worktreePath === null);
    if (!request.fresh && request.expected !== undefined && request.expected !== (latest?.id ?? null)) {
      throw new Error("Quick Chat changed. Review the conversation before sending again.");
    }
    const pin=!latest&&macDesktop?quickPin(environmentId):null;
    const config=appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
    const plan=latest??resolveQuickLaunch(config,project,Date.now(),pin);
    if(pin&&(!plan||!validatePin(pin,config?.providers??[])))
      throw Error("Your Quick Chat model is unavailable. Check Model assignments in Settings → Models.");
    if (!plan) throw new Error(NO_MODEL_MESSAGE);
    const threadId = latest?.id ?? ThreadId.make(prefix + newThreadId());
    const ref = scopeThreadRef(environmentId, threadId);
    const options = {
      modelSelection: plan.modelSelection,
      runtimeMode: plan.runtimeMode,
      interactionMode: latest?.interactionMode ?? "default" as const,
    };
    signal?.throwIfAborted();
    if (!latest && !text) {
      const create = threadEnvironment.create;
      const created = await runAtomCommand(appAtomRegistry, create, {
        environmentId,
        input: { threadId, projectId: project.id, ...options, title: "Quick Chat", branch: null, worktreePath: null },
      }, { label: create.label, reportFailure: false, reportDefect: true });
      if (created._tag !== "Success") throw squashAtomCommandFailure(created);
    }
    if (!text) return { ref, messageId: null };
    signal?.throwIfAborted();
    const messageId = newMessageId();
    const send = threadEnvironment.startTurn;
    const createdAt = new Date().toISOString();
    const title = quickTitleSeed(text);
    const result = await runAtomCommand(appAtomRegistry, send, {
      environmentId,
      input: {
        threadId, ...options,
        message: { messageId, role: "user", text, attachments: [] },
        ...(!latest?.latestUserMessageAt ? { titleSeed: title } : {}),
        ...(latest ? { dispatchMode: "queue" as const } : {
          bootstrap: { createThread: {
            ...options, projectId: project.id, title, branch: null, worktreePath: null, createdAt,
          } },
        }),
        createdAt,
      },
    }, { label: send.label, reportFailure: false, reportDefect: true });
    if (result._tag !== "Success") throw squashAtomCommandFailure(result);
    return { ref, messageId };
  };
  // The menu bar, floating panel and main window can all submit at once.
  return navigator.locks ? navigator.locks.request("orbit-quick-" + environmentId, run) : run();
}
