// ADR-104. The fixed texts of the Telegram chat, and the rule that cuts a long answer into messages.

export const HELP_TEXT = [
  "Orbit chat. Send a message and your Orbit agent works on it.",
  "/new starts a new thread.",
  "/stop stops the turn that runs now.",
  "/status shows the project, the model and the power.",
  "/model lists models. Use /model <model> or /model <provider>/<model> to switch.",
  "/provider lists providers. Use /provider <id> to switch to its default model.",
  "/model default restores the Telegram default.",
  "/usage shows the latest recorded token usage for this thread.",
].join("\n");
export const NEW_THREAD_TEXT = "New thread. Send your message.";
export const BUSY_TEXT = "Busy. Send /stop to cancel, or wait.";
export const STOPPING_TEXT = "Stopping.";
export const NOTHING_RUNNING_TEXT = "Nothing is running.";
export const STOPPED_TEXT = "Stopped.";
export const DONE_TEXT = "Done.";
export const STILL_RUNNING_TEXT = "Still running. Send /stop to cancel.";
export const ONLY_TEXT = "Only text messages for now.";
export const PICK_MODEL_TEXT = "Pick a model in the Telegram card first.";
export const MODEL_GONE_TEXT = "The chosen model is not available. Pick a model in the Telegram card.";
export const PROJECT_GONE_TEXT = "The chosen project is gone. Pick a project in the Telegram card.";
export const START_FAILED_TEXT = "Orbit could not start the turn. Try again.";
export const LOST_TEXT = "Orbit lost track of this turn. Check the thread in Orbit.";
export const EXPIRED_TEXT = "Expired.";
export const APPROVED_TEXT = "Approved.";
export const DENIED_TEXT = "Denied.";
export const CUT_TEXT = "...(cut)";
export const FAILED_PREFIX = "Failed: ";

export const COMMANDS: ReadonlyArray<{ readonly command: string; readonly description: string }> = [
  { command: "new", description: "Start a new thread" },
  { command: "stop", description: "Stop the running turn" },
  { command: "status", description: "Show project, model and power" },
  { command: "model", description: "List or switch models for this chat" },
  { command: "provider", description: "List or switch providers for this chat" },
  { command: "usage", description: "Show the latest token usage for this thread" },
  { command: "help", description: "Show help" },
];

export const MESSAGE_MAX = 4096;
export const CHUNKS_MAX = 10;
export const FAILURE_MAX = 500;

const HIGH_SURROGATE = /[\ud800-\udbff]/u;

/** At most 10 messages of at most 4096 characters. A split prefers a newline. A cut answer ends with `...(cut)`. */
export const chunkText = (text: string): string[] => {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > MESSAGE_MAX && chunks.length < CHUNKS_MAX) {
    const newline = rest.lastIndexOf("\n", MESSAGE_MAX);
    let cut = newline > 0 ? newline : MESSAGE_MAX;
    if (newline <= 0 && HIGH_SURROGATE.test(rest.charAt(cut - 1))) cut -= 1;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(newline > 0 ? cut + 1 : cut);
  }
  if (chunks.length >= CHUNKS_MAX && rest.length > 0) {
    const last = chunks.length - 1;
    chunks[last] = `${chunks[last]!.slice(0, MESSAGE_MAX - CUT_TEXT.length - 1)}\n${CUT_TEXT}`;
    return chunks;
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
};

/** The failure text for the chat: cut to 500 characters, then `Failed: ` in front. */
export const failureReply = (failure: string | null): string =>
  `${FAILED_PREFIX}${Array.from((failure ?? "the run failed.").trim()).slice(0, FAILURE_MAX).join("")}`;
