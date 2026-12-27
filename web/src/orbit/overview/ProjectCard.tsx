import { ChevronRightIcon, FolderIcon, GitBranchIcon } from "lucide-react";
import type { Project } from "../api";
import { Chip, Mono } from "../ui";
import { formatAgo } from "./format";

/** A project as a button-like card. Long names and paths are cut with an ellipsis and keep a title. */
export function ProjectCard({
  project,
  now,
  onOpen,
}: {
  readonly project: Project;
  readonly now: Date;
  readonly onOpen: (id: string) => void;
}) {
  return (
    <article className="group/project relative grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-lg p-3 transition-colors hover:bg-[var(--color-background-button-secondary-hover)]" data-testid="project-card">
      <span aria-hidden className="row-span-4 grid size-9 place-items-center self-start rounded-lg border border-border bg-[var(--orbit-live-soft)] text-[var(--orbit-live)]"><FolderIcon className="size-4" /></span>
      <div className="col-start-2 flex min-w-0 items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-[length:var(--orbit-text-reading)] font-semibold" title={project.name}>
          <button
            type="button"
            onClick={() => onOpen(project.id)}
            className="block max-w-full cursor-pointer truncate rounded-sm text-left outline-none before:absolute before:inset-0 focus-visible:before:ring-2 focus-visible:before:ring-[var(--orbit-fg)] focus-visible:before:rounded-[var(--orbit-radius-md)]"
          >
            {project.name}
          </button>
        </h3>
        {project.missing ? <Chip>Folder missing</Chip> : null}
        {project.archived ? <Chip>Archived</Chip> : null}
      </div>
      <ChevronRightIcon aria-hidden className="col-start-3 row-start-1 row-span-4 size-4 text-muted-foreground motion-safe:transition-transform motion-safe:group-hover/project:translate-x-0.5" />
      <details className="relative col-start-2 min-w-0 text-xs text-muted-foreground">
        <summary className="w-fit cursor-pointer">Folder path</summary>
        <Mono className="break-all">{project.path}</Mono>
      </details>
      {!project.missing && (
        <div className="flex min-w-0 items-center gap-1 col-start-2 text-ui-xs text-muted-foreground">
          {project.branch ? (
            <>
              <GitBranchIcon aria-hidden className="size-3 shrink-0" />
              <Mono className="truncate" title={project.branch}>{project.branch}</Mono>
            </>
          ) : "No git"}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 col-start-2 gap-y-0.5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
        <span className="tabular-nums">{project.threadCount === null ? "Chats not counted yet" : `${project.threadCount} chats`}</span>
        <span>{project.agent ?? "No agent"}</span>
        <span className="tabular-nums">{formatAgo(project.lastOpenedAt, now)}</span>
      </div>
    </article>
  );
}
