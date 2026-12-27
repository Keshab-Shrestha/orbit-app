import { createPortal } from "react-dom";
import { activeDialog } from "./voiceDialog";
import { WindowObservation } from "./WindowObservation";
import { useEffect, useRef, useState } from "react";
import { timingParts, useActionTrace, clearTrace, traceCommand, exportTrace } from "./actionTrace";
import { guidanceQuery } from "./settingsGuide";
import { studioNavigation, useOrbitCommands } from "./useOrbitCommands";
import { useVoiceActions, voiceTargetRevision } from "./voiceActions";
import { useCommandsEnabled } from "./commandPreferences";
import { useVoiceState } from "./voiceRuntime";
import { Button } from "../../components/ui/button";

export function TimingRows() {
  const rows = useActionTrace();
  if (!rows.length)
    return <p className="text-xs text-muted-foreground">No recent commands on this device.</p>;
  return (
    <div className="space-y-2">
      <ol className="max-h-48 divide-y overflow-auto text-xs tabular-nums">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <time>{new Date(r.at).toLocaleTimeString()}</time>
            <strong className="font-medium">
              {r.source} · {r.route}
            </strong>
            <span>
              {r.outcome} {r.stage && "· " + r.stage}
            </span>
            <span className="ms-auto text-muted-foreground">
              {timingParts(r)
                .map((p) => p.label + " " + p.value + " ms")
                .join(" · ")}
            </span>
          </li>
        ))}
      </ol>
      <p className="text-xs text-muted-foreground">
        Timings measure this device. Check the owner for job completion. History clears when you
        leave this window.
      </p>
      <Button variant="ghost" size="xs" onClick={() => exportTrace()}>
        Export timings
      </Button>
      <Button variant="ghost" size="xs" onClick={() => clearTrace()}>
        Clear timings
      </Button>
    </div>
  );
}

// A non-modal alternative to the microphone. Keep focus in the current chat scope.
const reviewCommands = new Map([
  ["usage", /^(read usage summary|how much did i spend|show usage by model|show usage over time|read model costs)$/],
  ["home", /^(check storage|how much disk space is left|what should i do next|read next action|open next action|review next action|open decision [0-9]+|close briefing|close decisions|show all decisions|collapse decisions)$/],
  ["memory", /^(compare saved facts|read related memories)$/],
  ["change", /^(read improvement evidence|read the difference|apply to this project|(?:(?:confirm|cancel) )?(?:approve|reject|revert) suggestion)$/],
  ["run", /^(read assignment recovery|read completion report|read run report|resume the same agent|resume this run|resume this assignment|resume run|retry this assignment|retry this failed step|retry this run|retry run|confirm recovery|cancel recovery|(?:(?:confirm|cancel) )?(?:return latest reply|continue after verification))$/],
  ["rating", /^rate this (task|result) ([1-5]|one|two|three|four|five)$/],
]);
function reviewScope(dialog: HTMLElement | null) {
  return dialog?.querySelector<HTMLElement>("[data-review-commands]")?.dataset.reviewCommands;
}
function workspaceSheet() {
  const dialog = activeDialog();
  return dialog?.matches("[data-orbit-workspace-sheet]") || reviewScope(dialog) ? dialog : null;
}
export function MacCommandBar() {
  const [shown, show] = useState(false);
  const [sheet, setSheet] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!shown) return;
    const sync = () => {
      const panel = workspaceSheet();
      if (activeDialog() && !panel) show(false);
      setSheet(panel);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-hidden", "inert", "data-open", "data-ending-style"],
    });
    return () => observer.disconnect();
  }, [shown]);

  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (
        e.repeat ||
        !e.metaKey ||
        !e.altKey ||
        e.code !== "KeyK" ||
        e.shiftKey ||
        e.ctrlKey ||
        (activeDialog() && !workspaceSheet())
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      setSheet(workspaceSheet());
      show((v) => !v);
    };
    const hide = () => show(false);
    window.addEventListener("keydown", handle, true);
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("keydown", handle, true);
      window.removeEventListener("blur", hide);
    };
  }, []);
  if (!shown) return null;
  const bar = (
    <aside
      data-screen-voice=""
      aria-label="Voice command input"
      className={
        reviewScope(sheet)
          ? "relative z-50 mx-2 mb-2 shrink-0 rounded-xl border bg-background p-3 shadow-xl"
          : sheet
          ? "absolute inset-x-2 bottom-2 z-50 rounded-xl border bg-background p-3 shadow-xl"
          : "fixed top-12 left-1/2 z-50 w-[min(28rem,90vw)] -translate-x-1/2 rounded-xl border bg-background p-3 shadow-xl"
      }
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          show(false);
        }
      }}
    >
      <div className="flex items-center justify-between pb-2 text-xs font-medium">
        Voice commands · ⌘⌥K
        <button type="button" onClick={() => show(false)}>
          Close
        </button>
      </div>
      <CommandInspector compact />
    </aside>
  );
  return sheet ? createPortal(bar, sheet) : bar;
}

export function CommandInspector({ compact = false }: { compact?: boolean }) {
  const command = useOrbitCommands();
  const enabled = useCommandsEnabled();
  const voice = useVoiceState();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const target = useRef<symbol | null>(null);
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const clear = () => {
      request.current?.abort();
      setReply("");
      setValue("");
    };
    const hide = () => {
      if (document.hidden) clear();
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      request.current?.abort();
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);
  useVoiceActions(
    compact
      ? []
      : [
          {
            phrases: ["show action timings", "open command inspector"],
            run: () => {
              setOpen(true);
              requestAnimationFrame(() => panel.current?.scrollIntoView({ block: "nearest" }));
              return "Action timings. Say read action timings.";
            },
          },
          {
            phrases: ["hide action timings"],
            run: () => {
              setOpen(false);
              return "Closed.";
            },
          },
        ],
  );
  const send = async () => {
    const text = value.trim();
    if (!text || busy || !enabled || voice.phase !== "idle" || document.hidden) return;
    setValue("");
    if (
      (compact && activeDialog() && !workspaceSheet()) ||
      target.current !== voiceTargetRevision()
    ) {
      setReply("Target changed. Review the current screen and try again.");
      return;
    }
    const scope = compact && reviewScope(activeDialog());
    if (scope && !reviewCommands.get(scope)?.test(text.toLowerCase().replace(/[?.!]$/, ""))) {
      setReply("Use a command for this review, or close it first.");
      return;
    }
    const controller = new AbortController();
    // Settings and Studio own read-only navigation once Activity closes.
    request.current = guidanceQuery(text) || studioNavigation(text) ? null : controller;
    setBusy(true);
    return (async () => {
      try {
        const result = await traceCommand(
          (mark) => command(text, controller.signal, mark),
          controller.signal,
          "Keyboard",
          false,
        );
        if (!controller.signal.aborted) setReply(result ?? "Unknown command. Nothing sent to chat.");
      } catch {
        if (!controller.signal.aborted)
          setReply("Result unavailable. Check the target before retrying.");
      }
    })().finally(() => {
      setBusy(false);
      request.current = null;
    });
  };
  const form = (
    <>
      {enabled && (
        <>
          <p className="text-xs text-muted-foreground">
            Run a voice command by typing it. Actions are live. Unknown commands stay here.
          </p>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <input
              autoFocus={compact}
              className="min-w-0 flex-1 rounded-lg border bg-background px-3 py-1.5"
              aria-label={compact ? "Type voice command" : "Type a command"}
              placeholder={compact && reviewScope(activeDialog()) ? "Type a review command" : "Try “Read processes”"}
              maxLength={180}
              autoComplete="off"
              value={value}
              onChange={(e) => {
                if (!value.trim()) target.current = voiceTargetRevision();
                setValue(e.target.value);
              }}
            />
            <Button
              type="submit"
              size="sm"
              disabled={busy || !value.trim() || voice.phase !== "idle"}
            >
              Run
            </Button>
          </form>
          <p role="status" className="max-h-32 overflow-auto break-words text-xs">
            {reply}
          </p>
        </>
      )}
    </>
  );
  if (compact) return form;
  return (
    <details
      ref={panel}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="rounded-xl border bg-background/40 px-3 text-sm"
    >
      <summary className="cursor-pointer py-3 font-medium">Commands and timing</summary>
      <div className="space-y-3 pb-3">
        {form}
        {open && <WindowObservation />}
        <TimingRows />
      </div>
    </details>
  );
}
