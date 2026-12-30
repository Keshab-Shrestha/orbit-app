import { useState } from "react";

import { Button } from "../../components/ui/button";
import { useBots, useOpenBotChat } from "../bots/useBots";
import { Field, SelectInput, TextArea } from "./controls";
import { macDesktop } from "../../lib/macDefaults";
import { supervisedPrompt } from "@orbit/shared/goalProgress";
import { goalPrompt } from "./goalModel";
import { Modal, type ModalProps } from "./Modal";

/** ADR-134. The text of a goal. "Start" opens a new chat with the prompt filled in. The owner reads it and sends it: nothing is sent here. */
export function NewGoalDialog({ open, onClose, finalFocus, managed=false, project }: Pick<ModalProps, "open" | "onClose" | "finalFocus"> & { readonly managed?:boolean; readonly project?: string }) {
  return (
    <Modal title="New goal" open={open ?? false} finalFocus={finalFocus} onClose={onClose}>
      <NewGoalForm managed={managed} onClose={onClose} {...(project ? { project } : {})} />
    </Modal>
  );
}

function NewGoalForm({ onClose, managed, project }: { managed:boolean; readonly onClose: () => void; readonly project?: string }) {
  const bots = useBots();
  const openChat = useOpenBotChat();
  const [picked, setPicked] = useState(project ?? "");
  const target = picked || bots[0]?.project;
  const [text, setText] = useState("");
  const [supervised,setSupervised] = useState(managed);
  const valid = text.trim() !== "" && target !== undefined;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || !target) return;
        const prompt = supervised ? supervisedPrompt(text) : goalPrompt(text);
        onClose();
        void openChat(target, prompt);
      }}
    >
      <Field label="What should be reached?" htmlFor="new-goal-text" hint="Orbit opens a new chat with the project bot. You read it and send it.">
        <TextArea id="new-goal-text" value={text} autoFocus onChange={(event) => setText(event.target.value)} />
      </Field>
      {!project && <Field label="Project" htmlFor="new-goal-project">
        <SelectInput id="new-goal-project" value={target ?? ""} onChange={(event) => setPicked(event.target.value)}>
          {bots.map((bot) => <option key={bot.project} value={bot.project}>{bot.projectName}</option>)}
        </SelectInput>
      </Field>}
      {macDesktop && <label className="flex items-start gap-2 text-xs text-muted-foreground">
        <input type="checkbox" className="mt-0.5" checked={supervised} onChange={event=>setSupervised(event.target.checked)}/>
        <span><strong className="text-foreground">Supervised project</strong><br/>Review the plan first. Start with one read-only pilot, then decide whether to continue.</span>
      </label>}
      <div className="flex justify-end gap-2">
        <Button size="orbit" variant="outline" onClick={onClose}>Cancel</Button>
        <Button size="orbit" type="submit" variant="default" disabled={!valid}>Start</Button>
      </div>
    </form>
  );
}
