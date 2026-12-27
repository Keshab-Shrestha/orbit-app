import { TASK_CATEGORIES, type CategoryModels, type ModelSelection, type TaskCategory } from "@orbit/contracts";

// ADR-115. The kind of work of a task, kept as a label "cat:<kind>" on the Board task (no new column). The owner picks a model and an effort for
// each kind in Settings. A run of a task with a kind that has a model starts with that model. Nothing here picks a model by itself:
// no kind, or a kind with no model, means the project default, as before (ADR-043). A failed run is never retried with another model by Orbit (ADR-097).

const PREFIX = "cat:";

export const CATEGORY_LABELS: Readonly<Record<TaskCategory, string>> = {
  deep: "Deep thinking",
  quick: "Quick",
  writing: "Writing",
  research: "Research",
};

/** One line for each kind, for the picker. */
export const CATEGORY_HINTS: Readonly<Record<TaskCategory, string>> = {
  deep: "Hard problems, plans and reviews. Use your strongest model and a high effort.",
  quick: "Small, clear jobs. Use a fast model and a low effort.",
  writing: "Drafts, briefs and replies.",
  research: "Reading and summarizing sources.",
};

const isCategory = (value: string): value is TaskCategory => (TASK_CATEGORIES as ReadonlyArray<string>).includes(value);

/** The kind of a task from its labels, or null. When there are several `cat:` labels the first valid one counts. */
export function categoryOf(labels: ReadonlyArray<string>): TaskCategory | null {
  for (const label of labels) {
    if (!label.startsWith(PREFIX)) continue;
    const kind = label.slice(PREFIX.length);
    if (isCategory(kind)) return kind;
  }
  return null;
}

/** The labels with the kind set to `kind`, or with no kind when `kind` is null. Other labels stay, in order. */
export function withCategory(labels: ReadonlyArray<string>, kind: TaskCategory | null): string[] {
  const others = labels.filter((label) => !label.startsWith(PREFIX));
  return kind === null ? others : [...others, `${PREFIX}${kind}`];
}

/** The model that the owner chose for the kind of this task, or undefined. Undefined means: let the project default decide. */
export function modelForTask(labels: ReadonlyArray<string>, categoryModels: CategoryModels): ModelSelection | undefined {
  const kind = categoryOf(labels);
  return kind === null ? undefined : categoryModels[kind];
}
