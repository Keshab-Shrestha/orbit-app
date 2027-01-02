import { computerName } from "../../lib/macDefaults";
export async function discoveryRequest<T>(data: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/rag/workflow-discovery", {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    ...(signal ? { signal } : {}),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body)
    throw new Error(body?.error ?? `Workflow history is unavailable on this ${computerName}.`);
  return body;
}
