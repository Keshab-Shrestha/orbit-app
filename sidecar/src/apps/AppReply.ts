import type { ComputerOutcome } from "../computer/ComputerClient.ts";

// ADR-076, changed 2026-11-29: `create` and `update` apply at once (the owner can go back to an older version). `remove` still records a proposal that the owner approves.
// These helpers are pure. They build the socket command from the tool input and word every outcome.

export type AppAction = "list" | "read" | "create" | "update" | "remove";
/** ADR-177. What an artifact holds. `html` runs in the locked box. `markdown` and `svg` are shown, never run. The kind is set at creation. */
export type AppKind = "html" | "markdown" | "svg";

export interface AppInput {
  readonly action: AppAction;
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  /** The whole text of the artifact: a page, Markdown or an SVG, by `kind`. The field keeps its name `html`. */
  readonly html?: string | undefined;
  /** Only `create` reads it. Left out means `html`. */
  readonly kind?: AppKind | undefined;
  readonly ask?: boolean | undefined;
}

export interface AppText {
  readonly ok: boolean;
  readonly text: string;
}

export type AppCommand = {
  readonly cmd: "app";
  readonly op: AppAction;
  readonly id?: string;
  readonly name?: string;
  readonly description?: string;
  readonly html?: string;
  readonly kind?: AppKind;
  readonly can_ask?: boolean;
};

const need = (what: string): AppText => ({ ok: false, text: `${what} Fix it and call app again.` });

/** The socket command for a tool call, or the words that say what is missing. */
export const toAppCommand = (input: AppInput): AppCommand | AppText => {
  const { action, id, name, description, html, kind, ask } = input;
  if (action === "list") return { cmd: "app", op: "list" };
  if (action === "read" || action === "remove") {
    return id === undefined ? need(`${action} needs "id" of an app from the list.`) : { cmd: "app", op: action, id };
  }
  if (action === "update" && id === undefined) return need('update needs the "id" of an app from the list.');
  if (name === undefined || description === undefined || html === undefined) {
    return need(`${action} needs "name", "description" and "html" (the whole page, or the whole Markdown or SVG text).`);
  }
  return {
    cmd: "app",
    op: action,
    ...(id === undefined ? {} : { id }),
    name,
    description,
    html,
    // The kind is set at creation. An update keeps the kind of the artifact, so it is not sent.
    ...(action === "create" && kind !== undefined ? { kind } : {}),
    can_ask: ask === true,
  };
};

const UNAVAILABLE: AppText = {
  ok: false,
  text: "Apps are not available now (the Orbit helper is not connected). Tell the owner. Do not try again.",
};

const str = (value: unknown): string => (typeof value === "string" ? value : "");

interface ListedApp {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly version?: unknown;
  readonly kind?: unknown;
  readonly description?: unknown;
}

/** `, markdown` for a kind that is not a page. A page (or an old reply with no kind) adds nothing, so the old words stay. */
const kindSuffix = (kind: unknown): string => (kind === "markdown" || kind === "svg" ? `, ${kind}` : "");

/** One outcome of the helper socket, in words for the model. */
export const describeApp = (outcome: ComputerOutcome, action: AppAction): AppText => {
  if (outcome.kind === "unavailable") return UNAVAILABLE;
  const reply = outcome.reply;
  if (reply.ok !== true) {
    const message = str(reply.message);
    switch (reply.code) {
      case "APP_REJECTED":
        return { ok: false, text: `The app is not valid: ${message} Fix it and call app again.` };
      case "NOT_FOUND":
        return { ok: false, text: "No app has that id. Use action list." };
      case "REFUSED":
      case "BAD_REQUEST":
      case "CONFLICT":
        return { ok: false, text: message };
      case "STORE_UNAVAILABLE":
      case "INTERNAL":
        return { ok: false, text: "The Orbit store failed, so the app was not saved. Tell the owner. Do not try again." };
      default:
        return UNAVAILABLE;
    }
  }
  if (action === "list") {
    const apps = Array.isArray(reply.apps) ? (reply.apps as ReadonlyArray<ListedApp>) : [];
    const waiting = typeof reply.waiting === "number" ? reply.waiting : 0;
    const lines = apps.length
      ? apps.map((a) => `${str(a.id)}: ${str(a.name)} (v${String(a.version)}${kindSuffix(a.kind)}) - ${str(a.description)}`).join("\n")
      : "Orbit has no apps yet.";
    return { ok: true, text: waiting > 0 ? `${lines}\n${waiting} proposal(s) wait for the owner.` : lines };
  }
  if (action === "read") {
    const app = (reply.app ?? {}) as Record<string, unknown>;
    return { ok: true, text: `${str(app.name)} (v${String(app.version)}${kindSuffix(app.kind)}), ask ${String(app.canAsk)}:\n${str(app.html)}` };
  }
  // The last two lines are for the chat card (`artifact: <id>`, `version: <n>`).
  if (reply.applied === true) {
    const lines = `\nartifact: ${str(reply.id)}\nversion: ${String(reply.version)}`;
    return {
      ok: true,
      text:
        action === "create"
          ? `Created artifact "${str(reply.name)}" (version 1${kindSuffix(reply.kind)}). It is ready on the Artifacts page.${lines}`
          : `Updated artifact "${str(reply.name)}" to version ${String(reply.version)}. The owner can go back to an older version on the Artifacts page.${lines}`,
    };
  }
  // Old hubs and `remove`: a proposal. The last line is for the chat card (ADR-153): it finds the proposal by this id. Keep the form `proposal: <id>`.
  const proposal = str(reply.proposal_id);
  return {
    ok: true,
    text:
      "Proposed. Nothing changed yet: the owner must approve it on the Artifacts page. Tell the owner in one short sentence. Do not propose it again." +
      (proposal === "" ? "" : `\nproposal: ${proposal}`),
  };
};
