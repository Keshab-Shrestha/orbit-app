import { Link } from "@tanstack/react-router";

import type { Task } from "../api";
import { Section, StatusDot } from "../ui";
import { taskTone } from "./format";
import { parentOf, subtaskProgress, subtasksOf } from "./subtasks";

export interface TaskFamilyProps {
  readonly task: Task;
  readonly tasks: ReadonlyArray<Task>;
  readonly agentNameOf: (agentId: string) => string;
}

const OPEN_CLASS = "underline underline-offset-4 text-[length:var(--orbit-text-caption)]";

const OpenLink = ({ id, children }: { readonly id: string; readonly children: React.ReactNode }) => (
  <Link to="/orbit/work" search={{ tab: "board" }} hash={id} className={OPEN_CLASS}>
    {children}
  </Link>
);

/** The parent line and the subtasks of one task. Renders nothing for a task with neither. */
export function TaskFamily({ task, tasks, agentNameOf }: TaskFamilyProps) {
  const parent = parentOf(tasks, task);
  const children = subtasksOf(tasks, task.id);
  if (parent === null && children.length === 0) return null;
  return (
    <>
      {parent ? (
        <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)] [overflow-wrap:anywhere]">
          Part of: <OpenLink id={parent.id}>{parent.title}</OpenLink>
        </p>
      ) : null}
      {children.length > 0 ? (
        <Section title={`Subtasks (${children.length})`}>
          <p className="mb-1.5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
            {subtaskProgress(children)}
          </p>
          <ul aria-label="Subtasks" className="flex flex-col gap-1.5">
            {children.map((child) => {
              const tone = taskTone(child.state);
              return (
                <li key={child.id} className="flex flex-wrap items-center gap-2 text-[length:var(--orbit-text-body)]">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{child.title}</span>
                  <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
                    {child.agentId === null ? "Not assigned" : agentNameOf(child.agentId)}
                  </span>
                  <StatusDot tone={tone.tone} label={tone.label} />
                  <OpenLink id={child.id}>Open</OpenLink>
                </li>
              );
            })}
          </ul>
        </Section>
      ) : null}
    </>
  );
}
