// ADR-116. The facts that a task run gets from the owner's memory. Only when the owner turned it on. The pick is ranked and has a size limit,
// so a long memory cannot fill the first message. The rules are plain: no model decides what is recalled.

/** The most characters of facts in one run. A fact that does not fit is left out whole. */
export const RECALL_BUDGET_CHARS = 1500;
/** The most facts in one run. */
export const RECALL_MAX_FACTS = 8;

/** The part of a memory item that this file reads. */
export interface RecallFact {
  readonly id: string;
  readonly kind: string;
  readonly text: string;
  /** ISO time. A newer fact wins a tie. */
  readonly createdAt: string;
}

export type RecallExclusion = "not_a_fact" | "over_budget" | "over_count";

export interface RecallPick {
  readonly picked: ReadonlyArray<RecallFact>;
  readonly excluded: ReadonlyArray<{ readonly id: string; readonly reason: RecallExclusion }>;
  /** The block for the first message, or "" when nothing was picked. */
  readonly block: string;
}

const STOP_WORDS = new Set(["the", "and", "for", "with", "that", "this", "from", "have", "has", "was", "are", "you", "your", "not", "but", "can", "will", "all", "any", "about", "into", "when", "what", "which", "their", "them", "then", "than", "its"]);

/** Lower-case words of 3 letters or more, without the common small words. */
export function words(text: string): Set<string> {
  const found = text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return new Set(found.filter((word) => !STOP_WORDS.has(word)));
}

/** How many words of `fact` are also in `task`. */
export function overlap(fact: ReadonlySet<string>, task: ReadonlySet<string>): number {
  let count = 0;
  for (const word of fact) if (task.has(word)) count += 1;
  return count;
}

const HEADING = "What the owner told you before. Use it only when it helps this task:";

/**
 * Picks the facts for a run. Order: the most words in common with the task text first, then the newest. Only facts count (not episodes or notes).
 * A fact is added whole while the characters stay within the budget. One that does not fit is skipped, and a smaller one after it may still fit.
 */
export function pickRecall(
  items: ReadonlyArray<RecallFact>,
  taskText: string,
  options: { readonly budgetChars?: number; readonly maxFacts?: number } = {},
): RecallPick {
  const budget = options.budgetChars ?? RECALL_BUDGET_CHARS;
  const max = options.maxFacts ?? RECALL_MAX_FACTS;
  const task = words(taskText);
  const excluded: Array<{ id: string; reason: RecallExclusion }> = [];
  const facts = items.filter((item) => {
    if (item.kind === "fact" && item.text.trim() !== "") return true;
    excluded.push({ id: item.id, reason: "not_a_fact" });
    return false;
  });
  const ranked = facts
    .map((fact) => ({ fact, score: overlap(words(fact.text), task) }))
    .sort((a, b) => b.score - a.score || b.fact.createdAt.localeCompare(a.fact.createdAt) || a.fact.id.localeCompare(b.fact.id));
  const picked: RecallFact[] = [];
  let used = 0;
  for (const { fact } of ranked) {
    const size = fact.text.trim().length;
    if (picked.length >= max) excluded.push({ id: fact.id, reason: "over_count" });
    else if (used + size > budget) excluded.push({ id: fact.id, reason: "over_budget" });
    else {
      picked.push(fact);
      used += size;
    }
  }
  const block = picked.length === 0 ? "" : `${HEADING}\n${picked.map((fact) => `- ${fact.text.trim().replace(/\s*\n\s*/g, " ")}`).join("\n")}`;
  return { picked, excluded, block };
}
