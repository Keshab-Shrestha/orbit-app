import { LibraryItems, useLibraryRail } from "../nav/LibraryItems";
import {macDesktop} from "../../lib/macDefaults";
import {Markdown} from "./Markdown";
import {useVoiceActions} from "../voice/voiceActions";
import { Link } from "@tanstack/react-router";
import { SkillChangeControls } from "./SkillChanges";
import { SkillUsage } from "./SkillUsage";
import { SkillHistory } from "./SkillHistory";
import type { TaskRun, SuggestionSource } from "@orbit/contracts";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { SuggestionOrigin } from "./SuggestionOrigin";
import { Plus } from "lucide-react";
import { useState } from "react";

import type { Skill } from "../api";
import { EmptyState } from "../ui";
import { ConfirmButton, Field, TextArea, TextInput } from "./controls";
import { Button } from "../../components/ui/button";
import { Dialog } from "./Dialog";

type SkillText = Pick<Skill, "name" | "description" | "body">;
const textOf = ({ name, description, body }: SkillText): SkillText => ({ name, description, body });
const sameText = (a: SkillText, b: SkillText) => a.name === b.name && a.description === b.description && a.body === b.body;
const refreshDraft = (draft: SkillText, before: SkillText, after: SkillText): SkillText => ({
  name: draft.name === before.name ? after.name : draft.name,
  description: draft.description === before.description ? after.description : draft.description,
  body: draft.body === before.body ? after.body : draft.body,
});

function SkillSource({ source }: { readonly source: SuggestionSource }) {
  const environmentId = usePrimaryEnvironmentId();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {environmentId && source.environmentId === environmentId && source.taskId && source.taskRunId && (
        <Link to="/orbit/work" search={{ tab: "board", run: source.taskRunId }} hash={source.taskId}
          className="font-medium underline underline-offset-2 hover:text-foreground">
          Open source run
        </Link>
      )}
      <SuggestionOrigin source={source} />
    </div>
  );
}

function Editor({
  skill,
  busy,
  readOnly,
  runs,
  historyUnavailable,
  onSave,
  onRemove,
}: {
  readonly skill: Skill;
  readonly busy: boolean;
  readonly readOnly: boolean;
  readonly runs?: readonly TaskRun[] | undefined;
  readonly historyUnavailable?: boolean | undefined;
  readonly onSave: (id: string, patch: SkillText) => Promise<SkillText | undefined>;
  readonly onRemove: (id: string) => void;
}) {
  // A skill file outside Orbit is shown, not changed (ADR-083).
  const locked = readOnly || skill.readOnly === true || skill.archived === true;
  const [saved, setSaved] = useState(() => textOf(skill));
  const [draft, setDraft] = useState(saved);
  if (!sameText(saved, skill)) {
    setSaved(textOf(skill));
    setDraft(refreshDraft(draft, saved, skill));
  }
  const dirty = !sameText(draft, skill);
  const { name, description, body } = draft;
  const [editing,setEditing]=useState(!macDesktop);
  useVoiceActions(macDesktop ? [
    {phrases:["edit this skill"],run:()=>{if(locked) return "This skill is read only.";setEditing(true);return "Editing "+name;}},
    {phrases:["preview this skill"],run:()=>{setEditing(false);return "Previewing "+name;}}
  ]:[]);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!locked && !busy && dirty) {
          void onSave(skill.id, draft).then((updated) => {
            if (updated) setDraft((latest) => refreshDraft(latest, draft, updated));
          });
        }
      }}
    >
      {skill.sourceRef && <SkillSource source={skill.sourceRef} />}
      {runs && <SkillUsage runs={runs} unavailable={historyUnavailable} />}
      {skill.mergedBody && (
        <details className="rounded-md border border-border p-2 text-sm">
          <summary className="cursor-pointer">Instructions with merged skills</summary>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-xs [overflow-wrap:anywhere]">{skill.mergedBody}</pre>
        </details>
      )}
      {!editing ? <div className="space-y-3 rounded-(--surface-radius) border bg-card p-(--box-padding) text-sm [overflow-wrap:anywhere]">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-semibold">{name}</h2>
          {!locked && <Button type="button" variant="outline" size="orbit" onClick={()=>setEditing(true)}>Edit skill</Button>}
        </div>
        <p className="text-muted-foreground">{description}</p>
        {dirty && <p role="status">Previewing unsaved changes</p>}
        <Markdown source={body}/>
      </div> : <>
      {macDesktop && <div className="flex flex-wrap items-center gap-2 border-b pb-3">
        <h2 className="mr-auto min-w-0 break-words font-semibold">{name || skill.name}</h2>
        <span role="status" className="text-xs text-muted-foreground">{busy ? "Working…" : dirty ? "Unsaved changes" : "Saved"}</span>
        <Button type="button" variant="outline" size="orbit" onClick={()=>setEditing(false)}>Preview</Button>
        {!locked && <Button type="button" variant="ghost" size="orbit" disabled={busy} onClick={()=>{setDraft(textOf(skill));setEditing(false);}}>Cancel</Button>}
        {!locked && <Button type="submit" size="orbit" disabled={busy || !dirty || !name.trim()}>Save</Button>}
      </div>}
      <Field label="Name">
        {(id) => <TextInput id={id} value={name} readOnly={locked} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />}
      </Field>
      <Field label="What it does (one line)">
        {(id) => (
          <TextInput
            id={id}
            value={description}
            readOnly={locked}
            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
          />
        )}
      </Field>
      <Field label="SKILL.md" hint={skill.archived ? "Restore this skill to edit its instructions." : locked ? (readOnly ? "Orbit reads this file from your skill folder. Editing here comes later." : "This file is outside Orbit, so Orbit shows it and does not change it. Make a new skill to keep your own copy.") : undefined}>
        {(id) => (
          <TextArea
            id={id}
            value={body}
            readOnly={locked}
            onChange={(event) => setDraft({ ...draft, body: event.target.value })}
            spellCheck={false}
            className="min-h-56 font-[family-name:var(--orbit-font-mono)] text-[length:var(--orbit-text-caption)]"
          />
        )}
      </Field>
      {locked ? null : (
      <div className="flex flex-wrap items-center gap-2">
        {!macDesktop && <Button size="orbit" type="submit" variant="default" disabled={busy || !dirty || name.trim() === ""}>Save</Button>}
        <Button size="orbit" variant="outline" disabled={!dirty || busy} onClick={() => setDraft(textOf(skill))}>
          Discard changes
        </Button>
        <span className="ml-auto">
          <ConfirmButton
            label="Remove"
            confirmLabel="Remove skill"
            disabled={busy}
            onConfirm={() => onRemove(skill.id)}
          />
        </span>
      </div>
      )}
      </>}
      {!readOnly && !skill.readOnly && skill.id.startsWith("own:") && (
        <div className="flex flex-wrap items-center gap-2">
          <SkillHistory skill={skill} dirty={dirty} busy={busy} />
        </div>
      )}
    </form>
  );
}

/** My own skills: pick one, edit it, or review earlier versions. */
export function SkillEditor({
  skills,
  busy,
  readOnly = false,
  usage,
  historyUnavailable,
  onSave,
  onCreate,
  onRemove,
}: {
  readonly skills: ReadonlyArray<Skill>;
  readonly busy: boolean;
  /** True when Orbit only reads skill files: no Save, Remove or New skill. */
  readonly readOnly?: boolean;
  readonly usage?: ReadonlyMap<string, readonly TaskRun[]> | undefined;
  readonly historyUnavailable?: boolean | undefined;
  readonly onSave: (id: string, patch: SkillText) => Promise<SkillText | undefined>;
  readonly onCreate: (input: SkillText) => Promise<unknown>;
  readonly onRemove: (id: string) => void;
}) {
  const rail = useLibraryRail();
  const own = skills.filter((skill) => skill.source === "own");
  const [detailOpen, setDetailOpen] = useState(false);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const picked = own.find((skill) => skill.id === pickedId) ?? own.find((skill) => !skill.archived) ?? own[0] ?? null;
  useVoiceActions(macDesktop ? own.flatMap((s,i)=>s.appliedMerge?[{
    phrases:["review merged skill "+(i+1)],
    run:()=>{setDetailOpen(true);setPickedId(s.id);return s.name+" merged into "+s.appliedMerge!.targetName+". Say undo skill merge to review.";}
  }]:[]):[]);
  const close = () => {
    setCreating(false);
    setName("");
  };
  const newSkill = (
    <Button size="orbit" variant="outline" className={picked ? "w-full" : undefined} onClick={() => setCreating(true)}>
      <Plus aria-hidden="true" />
      New skill
    </Button>
  );
  return (
    <div className="flex flex-col gap-4">
      {rail && <LibraryItems label="My skills" items={own} active={picked?.id}
        pick={skill=>{setPickedId(skill.id);setDetailOpen(true)}}
        action={!readOnly && newSkill}
        detail={(skill,index)=>skill.archived?(macDesktop && skill.appliedMerge?"Merged · "+(index+1):"Archived"):null}/>}
      {readOnly ? (
        <p role="note" className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
          These are the skill files in your skill folders. Orbit reads them and writes nothing. Editing here comes later.
        </p>
      ) : !rail && !picked && <div className="flex justify-end">{newSkill}</div>}
      {!picked ? (
        <EmptyState
          title={readOnly ? "No skill files found" : "No skills of your own"}
          description={readOnly ? "Orbit looks in ~/.claude/skills and in .claude/skills of each project." : "Write one skill file. Orbit follows it when an agent uses the skill."}
        />
      ) : (
        <div className={rail ? "min-w-0" : "grid grid-cols-1 items-start gap-4 md:grid-cols-[240px_minmax(0,1fr)]"}>
          {!rail && (
          <div className={`min-w-0 flex-col gap-2 rounded-(--surface-radius) border bg-card p-2 md:sticky md:top-0 md:flex md:max-h-[calc(100dvh-17rem)] ${detailOpen ? "hidden" : "flex"}`}>
          {!readOnly && newSkill}
          <ul aria-label="My skills" className="flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
            {own.map((skill) => (
              <li key={skill.id}>
                <button
                  type="button"
                  aria-pressed={skill.id === picked.id}
                  onClick={() => {setPickedId(skill.id); setDetailOpen(true);}}
                  title={skill.name}
                  className="w-full cursor-pointer truncate rounded-lg px-2.5 py-1.5 text-left text-[length:var(--orbit-text-body)] text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-(--surface-tint-selected) aria-pressed:font-medium aria-pressed:text-foreground"
                >
                  {skill.name}{skill.archived && <span className="ms-1.5 text-xs text-muted-foreground">{macDesktop && skill.appliedMerge ? "Merged · "+(own.indexOf(skill)+1) : "Archived"}</span>}
                </button>
              </li>
            ))}
          </ul>
          </div>)}
          <div data-skill-detail={detailOpen || undefined} className={`min-w-0 flex-col gap-3 md:flex ${detailOpen ? "flex" : "hidden"}`}>
          <button className="self-start text-sm underline md:hidden" onClick={() => setDetailOpen(false)}>← My skills</button>
          {!readOnly && !picked.readOnly && picked.id.startsWith("own:") && (
            <details className="rounded-(--surface-radius) border bg-card px-4 py-3 text-sm"><summary className="cursor-pointer font-medium">Manage skill</summary><SkillChangeControls key={picked.id} skill={picked} choices={own.filter((skill) =>
              skill.id !== picked.id && skill.id.startsWith("own:") && !skill.readOnly && !skill.archived
            )} /></details>
          )}
          <Editor
            key={picked.id}
            skill={picked}
            busy={busy}
            readOnly={readOnly}
            runs={usage && picked.id.startsWith("own:") ? usage.get(picked.id) ?? [] : undefined}
            historyUnavailable={historyUnavailable}
            onSave={onSave}
            onRemove={onRemove}
          />
          </div>
        </div>
      )}
      {readOnly ? null : (
      <Dialog
        open={creating}
        title="New skill"
        onClose={close}
        footer={
          <>
            <Button size="orbit" variant="outline" onClick={close}>Cancel</Button>
            <Button size="orbit"
              variant="default"
              disabled={busy || name.trim() === ""}
              onClick={async () => {
                await onCreate({ name: name.trim(), description: "", body: `# ${name.trim()}\n\n` });
                close();
              }}
            >
              Create
            </Button>
          </>
        }
      >
        <Field label="Name">
          {(id) => (
            <TextInput id={id} value={name} onChange={(event) => setName(event.target.value)} autoFocus />
          )}
        </Field>
      </Dialog>
      )}
    </div>
  );
}
