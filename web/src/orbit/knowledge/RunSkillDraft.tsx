import { draftIssue } from "./lessonModel";
import { useVoiceActions } from "../voice/voiceActions";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { macDesktop } from "../../lib/macDefaults";
import type { SuggestionSource } from "@orbit/contracts";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { type Skill, useOrbitApi } from "../api";
import { ErrorLine } from "../ui";
import { Dialog } from "./Dialog";
import { Field, TextArea, TextInput } from "./controls";
import { Markdown } from "./Markdown";

export function RunSkillDraft({ source, check, report, files, onClose, validateEvidence }: {
  readonly validateEvidence?: (catalog:readonly Skill[])=>Promise<boolean>;
  readonly source: SuggestionSource;
  readonly check: string;
  readonly report?: string | undefined;
  readonly files: readonly string[];
  readonly onClose: () => void;
}) {
  const api = useOrbitApi();
  const title = source.title?.trim() || "Verified task";
  const [name, setName] = useState(title.slice(0, 80));
  const [description, setDescription] = useState(`Use when repeating this task: ${title}`.slice(0, 500));
  const [body, setBody] = useState(() => [
    "## When to use", "", `Use this procedure for work similar to: ${title}.`, "",
    "## Procedure", "", "1. Confirm the target checkout and the requested outcome.",
    "2. Carry out the changes needed for the current task.", "",
    "## Pitfalls", "", "Run verification after the final edit. If the check fails, address the failure before reporting completion.", "",
    "## Verification", "", "Run the check that passed in the source run from the applicable checkout:", "", "```sh", check, "```",
  ].join("\n"));
  const [step, setStep] = useState<"edit" | "review" | "saved">("edit");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const issue = macDesktop ? draftIssue(name,description,body) : null;
  const within=useRef<HTMLDivElement>(null);
  const writing=useRef(false);
  const save = async () => {
    if (issue || writing.current || saving || step !== "review") return false;
    writing.current=true;
    let success=false;
    setSaving(true);
    setError(null);
    await (async () => {
      if(macDesktop){
        const catalog=await api.skills.list();
        if(validateEvidence && !(await validateEvidence(catalog)))throw Error("Evidence or matching skills changed. Refresh skill review before saving.");
        const existing=catalog.find(s=>
          s.name.trim().toLowerCase()===name.trim().toLowerCase()||
          s.body.trim()===body.trim()||
          (source.taskRunId && s.sourceRef?.taskRunId===source.taskRunId));
        if(existing)throw Error("Review the existing skill before creating another copy: "+existing.name);
      }
      await api.skills.create({ name: name.trim(), description: description.trim(), body: body.trim(), sourceRef: source });
      success=true;
      setStep("saved");
    })().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => {
      writing.current=false;
      setSaving(false);
    });
    return success;
  };
  useVoiceActions(macDesktop?[
    {phrases:["review skill draft"],run:()=>{
      if(issue)return issue;
      if(step!=="edit"||!name.trim()||!description.trim()||!body.trim())return "Check the draft fields first.";
      setStep("review");return "Review "+name+". Say save reviewed skill.";
    }},
    {phrases:["edit skill draft"],run:()=>{
      if(step!=="review"||saving)return "Editing unavailable.";
      setStep("edit");return "Editing draft.";
    }},
    {phrases:["read skill draft"],run:()=>issue ?? (name+". "+description+". "+body.slice(0,600))},
  ]:[]);
  useConfirmedAction("skill.saveDraft",["save reviewed skill"],macDesktop&&step==="review"&&!saving?{
    within,revision:JSON.stringify([source,name,description,body]),confirm:"save skill",
    preview:"Save "+name+" to My skills?",
    execute:async()=>await save()?"Skill saved.":"Review the draft error before retrying.",
  }:null);

  return (
    <Dialog wide open title={step === "edit" ? "Draft skill from run" : step === "review" ? "Review skill" : "Skill saved"}
      onClose={() => { if (!saving) onClose(); }}
      footer={step === "saved" ? (
        <>
          <Button size="orbit" variant="outline" onClick={onClose}>Close</Button>
          <Button size="orbit" render={<Link to="/orbit/library" search={{ tab: "skills", skillView: "mine" }} />}>Open My skills</Button>
        </>
      ) : (
        <>
          <Button size="orbit" variant="outline" disabled={saving} onClick={onClose}>Cancel draft</Button>
          {step === "edit" ? (
            <Button size="orbit" disabled={!!issue||!name.trim() || !description.trim() || !body.trim()} onClick={() => setStep("review")}>Review skill</Button>
          ) : (
            <>
              <Button size="orbit" variant="outline" disabled={saving} onClick={() => { setError(null); setStep("edit"); }}>Back to editing</Button>
              <Button size="orbit" disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save skill"}</Button>
            </>
          )}
        </>
      )}
    >
      <div ref={within} className="flex flex-col gap-3">
        <p className="break-words text-sm text-muted-foreground">Source run: {title} · Verified with <code>{check}</code></p>
        {issue && <p role="alert">{issue}</p>}
        {macDesktop && step==="review" && <p>Saving adds instructions only. No tools are run or new permissions granted.</p>}
        {error && <ErrorLine>{error}</ErrorLine>}
        {step === "edit" ? (
          <>
            {(report || files.length > 0) && (
              <details className="rounded-lg border border-border p-3 text-sm">
                <summary className="cursor-pointer">Source run notes</summary>
                {files.length > 0 && <p className="mt-2 break-words">Changed files: {files.slice(0, 12).join(", ")}{files.length > 12 ? " …" : ""}</p>}
                {report && <p className="mt-2 whitespace-pre-wrap break-words">{report.slice(0, 1_800)}{report.length > 1_800 ? " …" : ""}</p>}
              </details>
            )}
            <Field label="Skill name">{(id) => <TextInput id={id} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}</Field>
            <Field label="When to use this skill">{(id) => <TextInput id={id} value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />}</Field>
            <Field label="Skill instructions" hint="Adapt the draft to describe the reusable steps and pitfalls from this run.">
              {(id) => <TextArea id={id} value={body} rows={9} spellCheck={false} onChange={(e) => setBody(e.target.value)} />}
            </Field>
          </>
        ) : step === "review" ? (
          <div className="space-y-2 rounded-lg border border-border p-3">
            <h3 className="break-words font-semibold">{name}</h3>
            <p className="break-words text-sm">{description}</p>
            <Markdown source={body} />
          </div>
        ) : <p role="status">{name} is in My skills.</p>}
      </div>
    </Dialog>
  );
}
