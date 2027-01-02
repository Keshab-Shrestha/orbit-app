import { X } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { TextInput } from "../helpers/controls";
import { changeGuide, dropLine, GUIDE_KINDS, GUIDE_LINE_MAX } from "./guideModel";
import type { Bot } from "./useBots";
import "./bots.css";

function GuideList({ bot, list }: { readonly bot: Bot; readonly list: (typeof GUIDE_KINDS)[number] }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const lines = bot.guide.filter((line) => line.kind === list.kind);
  const add = async () => {
    setBusy(true);
    if (await changeGuide(bot, { op: "add", kind: list.kind, text: text.trim() })) setText("");
    setBusy(false);
  };
  return (
    <section aria-label={list.title}>
      <header><h3>{list.title}</h3><small>{list.help}</small></header>
      {lines.length > 0 && <ul>{lines.map((line) => (
        <li key={line.id}>
          <span>{line.text}{line.waiting && <small data-state="waiting">The bot suggests this. It is not in use yet.</small>}</span>
          {line.waiting ? (
            <>
              <Button size="orbit" variant="secondary" onClick={() => void dropLine(bot, line)}>Skip</Button>
              <Button size="orbit" onClick={() => void changeGuide(bot, { op: "keep", line: line.id })}>Keep</Button>
            </>
          ) : <button type="button" aria-label={`Remove: ${line.text}`} title="Remove" onClick={() => void dropLine(bot, line)}><X aria-hidden size={14} /></button>}
        </li>
      ))}</ul>}
      <form onSubmit={(event) => { event.preventDefault(); void add(); }}>
        <TextInput aria-label={`Add to ${list.title}`} value={text} maxLength={GUIDE_LINE_MAX} placeholder={lines.length > 0 ? "Add another" : `For example: ${list.example}`} onChange={(event) => setText(event.target.value)} />
        {text.trim() && <Button size="orbit" type="submit" disabled={busy}>Add</Button>}
      </form>
    </section>
  );
}

/** What the owner decided once. The bot and its workers read it before each job. */
export const Guide = ({ bot }: { readonly bot: Bot }) => (
  <div className="bot-guide">
    <h2>Guide</h2>
    <p>Decide once. The bot and its workers read this before they work, so they do not ask you again.</p>
    {GUIDE_KINDS.map((list) => <GuideList key={list.kind} bot={bot} list={list} />)}
  </div>
);
