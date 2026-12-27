// ADR-069: one plain line for each step of a computer session, for the chat. The wording follows the line that the earlier assistant
// showed ("Looking at Mail", "Typing in TextEdit"). It names the action and the app. It never shows typed text or screen content.
// The result word comes from the reply of the tool (`Action look: allowed (ALLOW).`), which Orbit writes in `ComputerReply.ts`.

const COMPUTER_TOOL = /(?:^|[._])computer_(start|do|halt)$/u;
const MAX_APP_CHARS = 40;
const MAX_KEYS_CHARS = 30;
const MAX_TEXT_DEPTH = 4;
const MAX_TEXT_CHARS = 4_000;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The input of a tool call is an object, or the JSON text of one. */
function inputRecord(input: unknown): Record<string, unknown> | undefined {
  if (typeof input !== "string") return asRecord(input);
  try {
    return asRecord(JSON.parse(input));
  } catch {
    return undefined;
  }
}

/** All the text of a tool result: a string, a list of content blocks, or an object that holds them. */
function outputText(value: unknown, depth = 0): string {
  if (depth > MAX_TEXT_DEPTH || value === null || value === undefined) return "";
  if (typeof value === "string") return value.slice(0, MAX_TEXT_CHARS);
  if (Array.isArray(value)) {
    return value
      .map((part) => outputText(part, depth + 1))
      .filter(Boolean)
      .join("\n")
      .slice(0, MAX_TEXT_CHARS);
  }
  const record = asRecord(value);
  if (record === undefined) return "";
  return outputText(record.text ?? record.content ?? record.structuredContent ?? record.output, depth + 1);
}

function short(text: string, max: number): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** The app that the reply names: `App: "Brave Browser".` */
function appOfOutput(text: string): string | undefined {
  const match = /App: ("(?:[^"\\]|\\.)*")/u.exec(text);
  if (match?.[1] === undefined) return undefined;
  try {
    const app = JSON.parse(match[1]);
    return typeof app === "string" && app.trim() !== "" ? short(app, MAX_APP_CHARS) : undefined;
  } catch {
    return undefined;
  }
}

/** What happened, in a few words, from the reply of the tool. Nothing while the step runs or when the reply has no head line. */
function resultOf(text: string): string {
  const head = /Action [a-z_]+: ([a-z_]+) \(([A-Z_]+)\)/u.exec(text);
  if (head?.[1] === undefined) return "";
  const [, decision, code] = head;
  if (decision === "denied") return ` — refused (${code})`;
  if (decision === "owner_declined" || decision === "no_answer") return " — declined";
  if (decision === "driver_failed") return " — failed";
  const effect = /Effect: ([a-z_]+)/u.exec(text)?.[1];
  if (effect === "unverifiable") return " — not confirmed";
  if (effect === "suspected_noop") return " — no effect";
  if (effect === "refused") return " — refused";
  return "";
}

function actionTitle(action: Record<string, unknown>, app: string | undefined): string {
  const inApp = app === undefined ? "" : ` in ${app}`;
  switch (action.kind) {
    case "look":
      return app === undefined ? "Looking at the screen" : `Looking at ${app}`;
    case "open":
      return app === undefined ? "Opening an app" : `Opening ${app}`;
    case "click":
      return `Clicking${inApp}`;
    case "type":
      return `Typing${inApp}`;
    case "set_value":
      return `Filling in a field${inApp}`;
    case "point":
      return `Pointing${inApp}`;
    case "key": {
      const keys = Array.isArray(action.keys)
        ? action.keys.filter((key): key is string => typeof key === "string").join("+")
        : "";
      return keys === "" ? `Pressing a key${inApp}` : `Pressing ${short(keys, MAX_KEYS_CHARS)}${inApp}`;
    }
    case "scroll":
      return typeof action.dy === "number" && action.dy < 0 ? `Scrolling up${inApp}` : `Scrolling down${inApp}`;
    case "batch": {
      const steps = Array.isArray(action.steps) ? action.steps.length : 0;
      return steps > 0 ? `Running ${steps} steps${inApp}` : `Running steps${inApp}`;
    }
    default:
      return `Using the computer${inApp}`;
  }
}

/** The title of a step of the computer tool, or `undefined` for any other tool. `output` is optional: a step that still runs has none. */
export function computerStepTitle(
  toolName: string | null | undefined,
  input: unknown,
  output?: unknown,
): string | undefined {
  const tool = toolName === null || toolName === undefined ? undefined : COMPUTER_TOOL.exec(toolName)?.[1];
  if (tool === undefined) return undefined;
  if (tool === "start") return "Starting a computer session";
  if (tool === "halt") return "Ending the computer session";
  const action = asRecord(inputRecord(input)?.action);
  if (action === undefined) return "Using the computer";
  const text = outputText(output);
  const named = typeof action.app === "string" && action.app.trim() !== "" ? short(action.app, MAX_APP_CHARS) : undefined;
  const app = appOfOutput(text) ?? named;
  return `${actionTitle(action, app)}${resultOf(text)}`;
}
