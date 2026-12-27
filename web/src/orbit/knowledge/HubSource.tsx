import {macDesktop} from "../../lib/macDefaults";
import {useConfirmedAction} from "../voice/useConfirmedShortcut";
import {useVoiceActions} from "../voice/voiceActions";
import { useState, type FormEvent } from "react";

import { Button } from "../../components/ui/button";
import { Field, TextInput } from "./controls";

/** The one GitHub repo that the hub reads skills from (ADR-090): a text box `owner/repo` and Save. */
export function HubSource({
  saved,
  busy,
  onSave,
}: {
  /** The repo that is kept now, or `null`. */
  readonly saved: string | null;
  readonly busy: boolean;
  readonly onSave: (repo: string) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? saved ?? "";
  const changed = value.trim() !== "" && value.trim() !== (saved ?? "");
  const review=()=>{setDraft("obra/superpowers");return "Superpowers selected. Orbit reads individual SKILL.md files only. Say save skill source to change the hub.";};
  useVoiceActions(macDesktop?[{phrases:["review superpowers","choose superpowers"],run:review}]:[]);
  useConfirmedAction("skills.source",["save skill source"],macDesktop&&!busy&&changed?{
    revision:JSON.stringify([saved,value]),preview:"Replace the current skills source with "+value.trim()+"?",confirm:"skill source",
    execute:async()=>{const result=await onSave(value.trim());return result?"Skill source saved. Review each skill before installing.":"Check the result on screen.";},
  }:null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void onSave(value.trim()).then(() => setDraft(null));
  };
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
      <div className="min-w-0 flex-1">
        <Field label="Source" hint="A GitHub repo with skills as folders that hold a SKILL.md.">
          {(id) => (
            <TextInput
              id={id}
              aria-label="Source"
              placeholder="owner/repo"
              autoComplete="off"
              spellCheck={false}
              value={value}
              onChange={(event) => setDraft(event.target.value)}
            />
          )}
        </Field>
      </div>
      {macDesktop&&<Button size="orbit" variant="outline" type="button" onClick={review} disabled={busy}>Superpowers</Button>}
      <Button type="submit" size="orbit" disabled={busy || !changed}>
        Save
      </Button>
    </form>
  );
}
