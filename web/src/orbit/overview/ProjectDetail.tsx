import { useState } from "react";

import type { Project } from "../api";
import { Card, Chip, IconButton, KeyValue, Mono, Section } from "../ui";
import { ErrorLine, TextInput, useAction } from "./controls";
import { Button } from "../../components/ui/button";
import { formatAgo } from "./format";

export interface ProjectDetailProps {
  readonly project: Project;
  readonly now: Date;
  readonly onBack: () => void;
  readonly onRename: (name: string) => Promise<unknown>;
  readonly onArchive: (archived: boolean) => Promise<unknown>;
  readonly onRemove: () => void;
  readonly onSources: (sources: ReadonlyArray<string>) => Promise<unknown>;
  readonly onChat?: () => void;
  readonly onGoal?: () => void;
  readonly onOpenWorkspace: () => void;
}

export function ProjectDetail(props: ProjectDetailProps) {
  const { project, now } = props;
  const action = useAction();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(project.name);
  const [copyState, setCopyState] = useState("Copy path");
  const [source, setSource] = useState("");
  const sources = project.sources ?? [];

  const saveName = async () => {
    const next = name.trim();
    if (next === "" || next === project.name) return setRenaming(false);
    if (await action.run(() => props.onRename(next))) setRenaming(false);
  };

  const addSource = async () => {
    const next = source.trim();
    if (next === "" || sources.includes(next)) return;
    if (await action.run(() => props.onSources([...sources, next]))) setSource("");
  };

  return (
    <div className="flex flex-col gap-4" data-testid="project-detail">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="orbit" variant="outline" onClick={props.onBack}>All projects</Button>
        <span className="flex-1" />
        {props.onGoal && <Button size="orbit" variant="outline" disabled={project.missing === true || project.archived} onClick={props.onGoal}>New goal here</Button>}
        {props.onChat && <Button size="orbit" variant="default" disabled={project.missing === true || project.archived} onClick={props.onChat}>New chat here</Button>}
        <Button size="orbit" variant="outline" disabled={project.missing === true || project.archived} onClick={props.onOpenWorkspace}>
          Open workspace
        </Button>
      </div>

      {project.missing ? (
        <Card className="border-amber-500/40 bg-amber-500/5 text-[length:var(--orbit-text-body)] text-[var(--orbit-fg)]" role="alert">
          Workspace folder no longer exists on disk: <Mono className="break-all">{project.path}</Mono>. Restore the folder at this path before opening workspace tools.
        </Card>
      ) : null}

      <Card className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          {renaming ? (
            <form
              className="flex flex-1 gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void saveName();
              }}
            >
              <TextInput aria-label="Project name" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
              <Button size="orbit" type="submit" variant="default" disabled={action.busy}>
                Save
              </Button>
              <Button size="orbit" variant="outline" onClick={() => setRenaming(false)}>Cancel</Button>
            </form>
          ) : (
            <>
              <h2 className="min-w-0 flex-1 text-[length:var(--orbit-text-reading)] font-semibold break-words">
                {project.name}
              </h2>
              {project.archived ? <Chip>Archived</Chip> : null}
              <Button size="orbit" variant="outline"
                onClick={() => {
                  setName(project.name);
                  setRenaming(true);
                }}
              >
                Rename
              </Button>
            </>
          )}
        </div>
        <KeyValue
          items={[
            { key: "Folder", value: <div className="flex min-w-0 flex-wrap items-center gap-2"><Mono className="break-all">{project.path}</Mono>
              <button className="shrink-0 text-xs underline" type="button" onClick={async () => {
                try { await navigator.clipboard.writeText(project.path); setCopyState("Copied"); }
                catch { setCopyState("Copy failed"); }
              }}>{copyState}</button></div> },
            {
              key: "Git branch",
              value: project.missing ? (
                <span className="text-amber-600 dark:text-amber-400">Folder missing</span>
              ) : project.branch ? (
                <Mono className="break-all">{project.branch}</Mono>
              ) : (
                "No git"
              ),
            },
            ...(project.remoteUrl ? [{ key: "Remote", value: <Mono className="break-all">{project.remoteUrl}</Mono> }] : []),
            { key: "Agent", value: project.agent ?? "None" },
            { key: "Chats", value: <span className="tabular-nums">{project.threadCount ?? "Not counted yet"}</span> },
            { key: "Last opened", value: <span className="tabular-nums">{formatAgo(project.lastOpenedAt, now)}</span> },
            { key: "Model", value: project.model ? <Mono>{project.model}</Mono> : "App default" },
          ]}
        />
        <ErrorLine>{action.error}</ErrorLine>
      </Card>

      <Section title="Sources">
        <Card className="flex flex-col gap-3">
          {sources.length === 0 ? (
            <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-3)]">
              No source folders. Add a folder Orbit may read for this project.
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col p-0">
              {sources.map((path) => (
                <li key={path} className="flex items-center gap-2 border-t border-[var(--orbit-border)] py-1.5 first:border-t-0 first:pt-0">
                  <Mono className="min-w-0 flex-1 truncate" title={path}>
                    {path}
                  </Mono>
                  <IconButton
                    label={`Remove source ${path}`}
                    onClick={() => void action.run(() => props.onSources(sources.filter((s) => s !== path)))}
                  >
                    <span aria-hidden="true">&times;</span>
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void addSource();
            }}
          >
            <TextInput
              aria-label="New source folder"
              placeholder="~/Documents/notes"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              className="font-[family-name:var(--orbit-font-mono)]"
            />
            <Button size="orbit" variant="outline" type="submit" disabled={source.trim() === "" || action.busy}>
              Add source
            </Button>
          </form>
        </Card>
      </Section>

      <details className="rounded-(--surface-radius) border bg-card p-3"><summary className="cursor-pointer text-sm font-medium">Manage project · Archive or remove</summary>
        <Card className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
            {project.archived
              ? "This project is archived. It is hidden from the list."
              : "Archive hides the project from the list. Its chats stay."}
          </p>
          <Button size="orbit" variant="outline" disabled={action.busy} onClick={() => void action.run(() => props.onArchive(!project.archived))}>
            {project.archived ? "Unarchive" : "Archive"}
          </Button>
          <Button size="orbit" variant="destructive-outline" onClick={props.onRemove}>
            Remove
          </Button>
        </Card>
      </details>
    </div>
  );
}
