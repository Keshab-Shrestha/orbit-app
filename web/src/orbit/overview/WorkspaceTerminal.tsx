import { useEffect, useRef, useState } from "react";

import type { Workspace } from "../api";
import { runMockCommand } from "./terminal";

interface Entry {
  readonly command: string;
  readonly lines: ReadonlyArray<string>;
}

/** A styled pane with a mock prompt. It runs no real command. */
export function WorkspaceTerminal({ workspace, folder }: { readonly workspace: Workspace; readonly folder: string }) {
  const [entries, setEntries] = useState<ReadonlyArray<Entry>>([
    { command: "", lines: ["Mock terminal. Type help to see the commands."] },
  ]);
  const [input, setInput] = useState("");
  const [recall, setRecall] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const commands = entries.map((e) => e.command).filter((c) => c !== "");

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [entries]);

  const run = () => {
    const result = runMockCommand(input, workspace, folder);
    setEntries((prev) => (result.clear ? [] : [...prev, { command: input, lines: result.lines }]));
    setInput("");
    setRecall(null);
  };

  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === "Enter") return run();
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const next =
      event.key === "ArrowUp"
        ? Math.max(0, (recall ?? commands.length) - 1)
        : Math.min(commands.length, (recall ?? commands.length) + 1);
    setRecall(next);
    setInput(commands[next] ?? "");
  };

  return (
    <div
      className="flex h-[340px] flex-col overflow-hidden rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] bg-[var(--orbit-surface-2)] font-[family-name:var(--orbit-font-mono)] text-[length:var(--text-xs)] leading-5"
      onClick={() => inputRef.current?.focus()}
      data-testid="terminal"
    >
      <div role="log" aria-live="polite" aria-label="Terminal output" className="min-h-0 flex-1 overflow-y-auto p-3">
        {entries.map((entry, index) => (
          <div key={index}>
            {entry.command !== "" ? (
              <div>
                <span className="text-[var(--orbit-success)]">$ </span>
                {entry.command}
              </div>
            ) : null}
            {entry.lines.map((line, i) => (
              <div key={i} className="whitespace-pre-wrap break-words text-[var(--orbit-fg-2)]">
                {line}
              </div>
            ))}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <div className="flex items-center gap-2 border-t border-[var(--orbit-border)] px-3 py-2">
        <span aria-hidden="true" className="text-[var(--orbit-success)]">
          $
        </span>
        <input
          ref={inputRef}
          aria-label="Terminal command"
          value={input}
          autoComplete="off"
          spellCheck={false}
          placeholder="help"
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={onKey}
          className="min-w-0 flex-1 bg-transparent text-[var(--orbit-fg)] outline-none placeholder:text-[var(--orbit-fg-3)]"
        />
      </div>
    </div>
  );
}
