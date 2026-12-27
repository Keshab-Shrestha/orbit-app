import type { AppProposal, OrbitApp } from "../api";

// ADR-153. The chat card of an `app` tool call. These helpers are pure: they read the tool input and result, and say what state the artifact is in.

export type ArtifactAction = "create" | "update" | "remove";

export interface ArtifactCardModel {
  readonly action: ArtifactAction;
  readonly name: string | null;
  /** The artifact that an update or a remove names. */
  readonly appId: string | null;
  /** The id in the last result line `proposal: <id>`. Null in an old chat. */
  readonly proposalId: string | null;
  /** The ids in the result lines `artifact: <id>` and `version: <n>`: a create or update that applied at once. Null in an old chat or for a remove. */
  readonly artifactId: string | null;
  readonly version: number | null;
}

export type ArtifactStatus = "pending" | "ready" | "updated" | "removed" | "rejected" | "unknown";

export interface ArtifactCardState {
  readonly status: ArtifactStatus;
  /** The artifact the Open button shows. Null when there is none to open. */
  readonly appId: string | null;
  /** The version an instant update made. Null otherwise. */
  readonly version?: number | null;
}

const isAppTool = (toolName: string) => /(?:^|__|[.:/ ])app$/i.test(toolName.trim());
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

/** Every string inside a tool result: it can be plain text, `{ text }` or MCP content blocks. */
function strings(value: unknown, depth = 0): string[] {
  if (typeof value === "string") return [value];
  if (depth > 4 || value === null || typeof value !== "object") return [];
  return Object.values(value).flatMap((item) => strings(item, depth + 1));
}

/** The card of a tool call, or null when the call is not a create, update or remove of an artifact (list and read show no card). */
export function parseArtifactCall(toolName: string | null | undefined, input: unknown, output: unknown): ArtifactCardModel | null {
  if (toolName == null || !isAppTool(toolName)) return null;
  const fields = record(input);
  const action = fields?.action;
  if (action !== "create" && action !== "update" && action !== "remove") return null;
  const lines = strings(output);
  const field = (key: string) => lines.map((line) => new RegExp(`^${key}: (\\S+)\\s*$`, "m").exec(line)?.[1]).find((value) => value !== undefined) ?? null;
  const artifactId = action === "remove" ? null : field("artifact");
  const version = Number(field("version"));
  return {
    action,
    name: text(fields?.name),
    appId: text(fields?.id),
    proposalId: field("proposal"),
    artifactId,
    version: artifactId !== null && Number.isInteger(version) && version > 0 ? version : null,
  };
}

/** What the card says now, from the proposals that still wait and the artifacts that exist. */
export function resolveArtifactState(
  model: ArtifactCardModel,
  proposals: ReadonlyArray<Pick<AppProposal, "id">>,
  apps: ReadonlyArray<Pick<OrbitApp, "id" | "name">>,
): ArtifactCardState {
  // A create or update that applied at once has no proposal. It is Ready or Updated, unless the owner removed the artifact since.
  if (model.artifactId !== null && model.version !== null) {
    if (!apps.some((app) => app.id === model.artifactId)) return { status: "removed", appId: null };
    return { status: model.action === "update" ? "updated" : "ready", appId: model.artifactId, version: model.version };
  }
  const existing =
    model.appId !== null
      ? (apps.find((app) => app.id === model.appId) ?? null)
      : model.name === null
        ? null
        : (apps.find((app) => app.name === model.name) ?? null);
  const appId = existing?.id ?? null;
  if (model.proposalId !== null && proposals.some((proposal) => proposal.id === model.proposalId)) {
    return { status: "pending", appId };
  }
  // The proposal is decided, or this chat never stored its id.
  if (model.proposalId === null) return { status: "unknown", appId };
  if (model.action === "remove") return { status: existing ? "rejected" : "removed", appId };
  return { status: existing ? "ready" : "rejected", appId };
}

export const ARTIFACT_STATUS_TEXT: Readonly<Record<ArtifactStatus, string>> = {
  pending: "Waiting for your approval",
  ready: "Ready",
  updated: "Updated",
  removed: "Removed",
  rejected: "Rejected",
  unknown: "Proposed",
};

/** The words under the card title. An instant update names its version. */
export const artifactStatusText = (state: ArtifactCardState): string =>
  state.status === "updated" && state.version != null ? `Updated to version ${state.version}` : ARTIFACT_STATUS_TEXT[state.status];
