const MAX_PREVIOUS_CHARS = 4000;

/** The text of a step: its prompt, and the answer of the step before it when there is one. */
export function stepDetail(prompt: string, previous: { readonly title: string; readonly text: string } | null): string {
  if (previous === null || previous.text.trim() === "") return prompt;
  const text = previous.text.trim();
  const cut = text.length > MAX_PREVIOUS_CHARS ? `${text.slice(0, MAX_PREVIOUS_CHARS)}…` : text;
  return `${prompt}\n\nThe step before this one ("${previous.title}") answered:\n${cut}`;
}

/**
 * The text of a step that waits for several steps (ADR-114): its prompt, then the answer of each step it waited for.
 * With none the prompt stays as it is, and with one the text is the same as `stepDetail`. The answers share the limit of one answer.
 */
export function joinedStepDetail(prompt: string, previous: ReadonlyArray<{ readonly title: string; readonly text: string }>): string {
  const answered = previous.filter((entry) => entry.text.trim() !== "");
  const [only] = answered;
  if (only !== undefined && answered.length === 1) return stepDetail(prompt, only);
  if (answered.length === 0) return prompt;
  const each = Math.floor(MAX_PREVIOUS_CHARS / answered.length);
  const parts = answered.map((entry) => {
    const text = entry.text.trim();
    return `Step "${entry.title}" answered:\n${text.length > each ? `${text.slice(0, each)}…` : text}`;
  });
  return `${prompt}\n\nThe steps before this one answered:\n\n${parts.join("\n\n")}`;
}
