import { ChevronUp, CornerDownLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import type { Run } from "./GitList";

export interface Entry { readonly id: number; readonly command: string; readonly output: string; readonly state: "running" | "done" | "failed" | "stopped" }

const QUICK = ["status -sb", "log --oneline -10", "diff --stat", "branch -a", "remote -v", "stash list"];

function Output({ entry }: { readonly entry: Entry }) {
  const text = entry.output || (entry.state === "failed" ? "Git stopped with an error." : "Done.");
  if (!text.includes("\n@@ ")) return <pre>{text}</pre>;
  return <pre>{text.split("\n").map((line, index) => <span key={index} data-line={/^(\+\+\+|---) /.test(line) ? undefined : line[0]}>{line + "\n"}</span>)}</pre>;
}

/** The commands that ran, and a line to type one. Closed, it shows only the last command. */
export function GitConsole({ entries, busy, run, onLine, open, setOpen }: {
  readonly entries: ReadonlyArray<Entry>;
  readonly busy: boolean;
  readonly run: Run;
  readonly onLine: (line: string) => Promise<boolean>;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}) {
  const [line, setLine] = useState("");
  const [back, setBack] = useState(0);
  const log = useRef<HTMLDivElement>(null);
  const last = entries.at(-1);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [last?.id, last?.state, open]);
  const typed = entries.map((entry) => entry.command);
  const recall = (step: number) => {
    const next = Math.min(typed.length, Math.max(0, back + step));
    setBack(next);
    setLine(next ? typed[typed.length - next]! : "");
  };
  return (
    <section className="git-console" aria-label="Commands" data-open={open || undefined}>
      <button type="button" className="git-console-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <strong>Commands</strong>
        {last && !open && <span data-state={last.state}><code>{last.command}</code>{last.state === "running" ? "Working…" : last.state === "failed" ? "Did not work" : last.state === "stopped" ? "Not run" : "Done"}</span>}
        <ChevronUp aria-hidden />
      </button>
      {open && (
        <>
          <div ref={log} className="git-log" role="log" aria-label="Git output" tabIndex={0}>
            {entries.length === 0 && <p className="git-note">What git answers shows here. The buttons on this page show their commands here too.</p>}
            {entries.map((entry) => (
              <div key={entry.id} data-state={entry.state}>
                <code>{entry.command}</code>
                {entry.state === "running" ? <p>Working…</p> : <Output entry={entry} />}
              </div>
            ))}
          </div>
          <div className="git-quick">{QUICK.map((quick) => <button key={quick} type="button" disabled={busy} onClick={() => void run(quick.split(" "))}>{quick}</button>)}</div>
          <form className="git-line" onSubmit={(event) => {
            event.preventDefault();
            if (!line.trim() || busy) return;
            const sent = line;
            setLine("");
            setBack(0);
            void onLine(sent).then((ok) => { if (!ok) setLine((now) => now || sent); });
          }}>
            <input aria-label="Git command" placeholder="git status" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={line} onChange={(event) => setLine(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                event.preventDefault();
                recall(event.key === "ArrowUp" ? 1 : -1);
              }} />
            <Button type="submit" size="icon-sm" variant="ghost" disabled={busy || !line.trim()} aria-label="Run command"><CornerDownLeft /></Button>
          </form>
        </>
      )}
    </section>
  );
}
