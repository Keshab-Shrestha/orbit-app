import { ProviderInstanceId, type TelegramModelRef } from "@orbit/contracts";

import type { ApprovalAsk, BeginInput, ThreadApi, TurnView } from "./ThreadApi.ts";

// ADR-104. A fake thread API for the tests. No Orbit service, no network. `gate` holds a turn until a test lets it end.

export const SCRATCH_ID = "project-scratch";
export const MODEL: TelegramModelRef = { instanceId: "codex" as never, model: "gpt-test" };

export const makeFakeThreadApi = () => {
  const begins: BeginInput[] = [];
  const interrupts: Array<{ threadId: string }> = [];
  const responses: Array<{ requestId: string; approve: boolean; threadId: string }> = [];
  const usageRequests: Array<{ projectId: string; threadId: string }> = [];
  const state = {
    projects: new Map<string, string>([["project-a", "Alpha"]]),
    defaultModel: MODEL as TelegramModelRef | null,
    models: new Set<string>(["codex/gpt-test", "codex/gpt-other"]),
    beginOk: true,
    interruptOk: true,
    respondOk: true,
    /** What `watch` answers next. A waiting entry blocks until `release` runs. */
    views: [] as Array<TurnView>,
    hold: null as Promise<void> | null,
    watchFails: 0,
  };
  const defaultView: TurnView = { state: "completed", text: "all done", failure: null, approvals: [] };
  let release: () => void = () => undefined;
  const api: ThreadApi = {
    resolveProject: async (projectId) =>
      projectId === null
        ? { projectId: SCRATCH_ID, name: "Scratch folder" }
        : state.projects.has(projectId)
          ? { projectId, name: state.projects.get(projectId)! }
          : null,
    defaultModel: async () => state.defaultModel,
    listProviders: async () => [
      { instanceId: MODEL.instanceId, name: "Codex", models: [{ slug: "gpt-test", isDefault: true }, { slug: "gpt-other" }] },
      { instanceId: ProviderInstanceId.make("claude"), name: "Claude", models: [{ slug: "vendor/sonnet", isDefault: true }] },
    ],
    latestUsage: async (projectId, threadId) => {
      usageRequests.push({ projectId, threadId });
      return { usedTokens: 50, maxTokens: 100, inputTokens: 30, outputTokens: 20, updatedAt: "2026-11-18T12:00:00Z" };
    },
    checkModel: async (model) => state.models.has(`${model.instanceId}/${model.model}`),
    begin: async (input) => {
      begins.push(input);
      return state.beginOk;
    },
    watch: async (_input, signal) => {
      if (state.watchFails > 0) {
        state.watchFails -= 1;
        throw new Error("read failed");
      }
      if (state.hold !== null) {
        const aborted = new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
        await Promise.race([state.hold, aborted]);
      }
      return state.views.shift() ?? defaultView;
    },
    interrupt: async (input) => {
      interrupts.push({ threadId: input.threadId });
      if (state.interruptOk) release();
      return state.interruptOk;
    },
    respond: async (input) => {
      responses.push({ requestId: input.requestId, approve: input.approve, threadId: input.threadId });
      return state.respondOk;
    },
  };
  return {
    api,
    begins,
    interrupts,
    responses,
    usageRequests,
    state,
    /** Blocks `watch` until `release()`. After release the next view is `views[0]` or the default. */
    gate: () => {
      state.hold = new Promise<void>((resolve) => {
        release = () => {
          state.hold = null;
          resolve();
        };
      });
    },
    release: () => release(),
    ask: (requestId: string, prompt = "Run ls?"): ApprovalAsk => ({ requestId, prompt }),
  };
};

export type FakeThreadApi = ReturnType<typeof makeFakeThreadApi>;
