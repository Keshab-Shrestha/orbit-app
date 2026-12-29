import { ArrowUp, Sparkles } from "lucide-react";
import { useState, type ReactNode } from "react";
import { MoreMenu } from "./MoreMenu";

/** One line to describe a workflow. The review panel opens before anything is saved. */
export function FlowPrompt({ onDescribe, children }: { readonly onDescribe: (text: string) => void; readonly children: ReactNode }) {
  const [text, setText] = useState("");
  return (
    <div className="flow-bar">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onDescribe(text.trim());
          setText("");
        }}
      >
        <Sparkles size={17} aria-hidden />
        <input
          aria-label="Describe a workflow"
          placeholder="Describe a workflow, for example: every Sunday, check the links and write a report"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" aria-label="Review the steps"><ArrowUp size={16} aria-hidden /></button>
      </form>
      <MoreMenu label="More" name="More workflow tools" end>{children}</MoreMenu>
    </div>
  );
}
