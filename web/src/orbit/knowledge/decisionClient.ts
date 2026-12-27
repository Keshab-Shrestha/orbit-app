import {beginOperation} from "../setup/operations";
import {noteExecution} from "../setup/assignments";
import {macDesktop} from "../../lib/macDefaults";
import { TASK_CATEGORIES, type DecisionModel, type TaskCategory } from "@orbit/contracts";

// ADR-119. Ask the sidecar for a System 1 decision. The answer only proposes; the owner decides. The server holds the key. This never throws.

export type TaskKindDecision =
  | { readonly ok: true; readonly kind: TaskCategory; readonly reason: string }
  | { readonly ok: false; readonly code: string; readonly error: string };

const fail = (code: string, error: string): TaskKindDecision => ({ ok: false, code, error });

export async function runTaskKindDecision(
  input: { readonly title: string; readonly detail: string },
  model: DecisionModel,
): Promise<TaskKindDecision> {
  const finish=macDesktop?beginOperation("Decisions","Suggest task kind",model.provider==="laya"?"This Mac":"Cloud · "+model.provider):null;
  try {
    const res = await fetch("/api/decision/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "task_kind", provider: model.provider, model: model.model, input }),
    });
    const body = (await res.json()) as Record<string, unknown> | null;
    if (!res.ok || body?.ok !== true) {
      return fail(
        typeof body?.code === "string" ? body.code : "provider_error",
        typeof body?.error === "string" ? body.error : `The decision model answered ${res.status}.`,
      );
    }
    const kind = body.kind;
    if (typeof kind !== "string" || !(TASK_CATEGORIES as ReadonlyArray<string>).includes(kind)) {
      return fail("invalid_output", "The decision model gave a kind of work that Orbit does not know.");
    }
    if(finish?.("Completed","Suggestion ready for review."))noteExecution("Task decision",model.provider,model.model,body.reportedModel);
    return { ok: true, kind: kind as TaskCategory, reason: typeof body.reason === "string" ? body.reason : "" };
  } catch (cause) {
    return fail("unreachable", cause instanceof Error ? cause.message : String(cause));
  }finally{finish?.("Failed","No valid suggestion received.")}
}
