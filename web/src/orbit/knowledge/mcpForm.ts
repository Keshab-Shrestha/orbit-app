// Pure helpers of the Plugins page: the add-server form and the paste-JSON import.
export type ServerMode = "command" | "url";

export interface ServerDraft {
  readonly name: string;
  readonly mode: ServerMode;
  readonly command: string;
  /** Arguments as one line, for example `--read-only --port 8080`. */
  readonly args: string;
  readonly url: string;
}

export const EMPTY_DRAFT: ServerDraft = { name: "", mode: "command", command: "", args: "", url: "" };

export interface ServerEntry {
  readonly name: string;
  /** The command line, or the URL. This is what the Plugin keeps as `source`. */
  readonly source: string;
}

export type FormErrors = Partial<Record<"name" | "command" | "url", string>>;

const MAX_NAME = 60;

function isHttpUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function validateServer(draft: ServerDraft, existingNames: ReadonlyArray<string>): FormErrors {
  const errors: { name?: string; command?: string; url?: string } = {};
  const name = draft.name.trim();
  if (name === "") errors.name = "Give the server a name.";
  else if (name.length > MAX_NAME) errors.name = `Use at most ${MAX_NAME} characters.`;
  else if (existingNames.some((existing) => existing.toLowerCase() === name.toLowerCase())) {
    errors.name = "A server with this name exists.";
  }
  if (draft.mode === "command" && draft.command.trim() === "") errors.command = "Type the command to start.";
  if (draft.mode === "url") {
    if (draft.url.trim() === "") errors.url = "Type the address of the server.";
    else if (!isHttpUrl(draft.url.trim())) errors.url = "Use an address that starts with http:// or https://.";
  }
  return errors;
}

export function draftToEntry(draft: ServerDraft): ServerEntry {
  const name = draft.name.trim();
  return draft.mode === "url"
    ? { name, source: draft.url.trim() }
    : { name, source: [draft.command.trim(), draft.args.trim()].filter((part) => part !== "").join(" ") };
}

const quote = (arg: string) => (/\s/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg);

export type ImportResult =
  | { readonly ok: true; readonly servers: ReadonlyArray<ServerEntry>; readonly skipped: ReadonlyArray<string>; readonly envIgnored: number }
  | { readonly ok: false; readonly error: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function entryOf(name: string, raw: unknown): { entry: ServerEntry | null; env: number } {
  if (!isRecord(raw)) return { entry: null, env: 0 };
  const env = isRecord(raw.env) ? Object.keys(raw.env).length : 0;
  if (typeof raw.url === "string" && isHttpUrl(raw.url.trim())) {
    return { entry: { name, source: raw.url.trim() }, env };
  }
  if (typeof raw.command === "string" && raw.command.trim() !== "") {
    const args = Array.isArray(raw.args) ? raw.args.filter((arg): arg is string => typeof arg === "string") : [];
    return { entry: { name, source: [raw.command.trim(), ...args.map(quote)].join(" ") }, env };
  }
  return { entry: null, env };
}

/**
 * Reads a Claude Desktop style config: the whole file (`{"mcpServers": {...}}`), a map of
 * servers, or one server (`{"command": ...}`). Secret values in `env` are counted and dropped.
 */
export function parseMcpJson(text: string): ImportResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: "This is not valid JSON. Check the commas and quotes." };
  }
  if (!isRecord(data)) return { ok: false, error: "Paste a JSON object." };
  const single = "command" in data || "url" in data;
  const map = isRecord(data.mcpServers) ? data.mcpServers : single ? { [typeof data.name === "string" && data.name.trim() ? data.name.trim() : "imported-server"]: data } : data;
  const servers: ServerEntry[] = [];
  const skipped: string[] = [];
  let envIgnored = 0;
  for (const [name, raw] of Object.entries(map)) {
    const { entry, env } = entryOf(name.trim().slice(0, MAX_NAME), raw);
    envIgnored += env;
    if (entry && entry.name !== "") servers.push(entry);
    else skipped.push(name);
  }
  if (servers.length === 0) {
    return { ok: false, error: "No server found. A server needs a command or an http(s) address." };
  }
  return { ok: true, servers, skipped, envIgnored };
}
