import type { Task } from "../api";

const MAX_DEPTH = 10;

/** Old servers send no parentId. Read it as null. */
const parentIdOf = (task: Task): string | null => task.parentId ?? null;

/** True when `id` is `task` itself or one of its ancestors (bounded, safe on a loop). */
function isSelfOrAncestor(tasks: ReadonlyArray<Task>, task: Task, id: string): boolean {
  let current: Task | undefined = task;
  for (let depth = 0; current && depth < MAX_DEPTH; depth += 1) {
    if (current.id === id) return true;
    const up = parentIdOf(current);
    current = up === null ? undefined : tasks.find((row) => row.id === up);
  }
  return false;
}

/** Direct children of a task, oldest first (then by id). A child never lists itself or an ancestor. */
export function subtasksOf(tasks: ReadonlyArray<Task>, id: string): ReadonlyArray<Task> {
  const self = tasks.find((row) => row.id === id);
  return tasks
    .filter((row) => parentIdOf(row) === id && row.id !== id && !(self && isSelfOrAncestor(tasks, self, row.id)))
    .toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
}

/** The parent of a task, or null when it has none, it is missing, or the link loops. */
export function parentOf(tasks: ReadonlyArray<Task>, task: Task): Task | null {
  const up = parentIdOf(task);
  if (up === null || up === task.id) return null;
  const parent = tasks.find((row) => row.id === up);
  if (!parent) return null;
  // A parent that is a descendant of this task means corrupt data.
  return isSelfOrAncestor(tasks, parent, task.id) ? null : parent;
}

/** "2 of 3 done". */
export const subtaskProgress = (children: ReadonlyArray<Task>): string =>
  `${children.filter((child) => child.state === "done").length} of ${children.length} done`;
