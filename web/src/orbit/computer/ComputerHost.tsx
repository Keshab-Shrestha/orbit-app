import { macDesktop } from "../../lib/macDefaults";
import { helperHealth, publishHelperHealth } from "./helperSnapshot";
import { useEffect, useState } from "react";
import { useComputerChannel } from "./useComputerChannel";
import { useStatusLabel } from "../voice/visibleStatus";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { SpeechRing } from "../../motion/OrbitMotion";

// Keep consent in the native window. This surface can observe and halt only.
export function ComputerHost() {
  const { state, halt, dismiss } = useComputerChannel();
  const health = helperHealth(state);
  useEffect(() => { if (macDesktop) publishHelperHealth(health); }, [health]);
  useEffect(() => () => { if (macDesktop) publishHelperHealth("Unreported"); }, []);
  const [expanded, setExpanded] = useState(false);
  const [requested, setRequested] = useState<string>();
  const session = state.status?.activeSession;
  const id = session?.id ?? state.card?.sessionId;
  const steps = state.steps.filter((s) => s.sessionId === id);
  const step = steps.at(-1);
  const waiting = state.card || session?.phase === "awaiting_start";
  const disconnected = state.ended === "channel_lost";
  const mode =
    state.card?.dryRun || state.status?.backend === "dry_run"
      ? "Preview"
      : state.status?.liveInput
        ? "Computer control"
        : "Observe";
  const title = disconnected
    ? "Connection lost · check the Mac"
    : !id
      ? "No active computer session"
      : requested === id
        ? "Halt requested · awaiting update"
        : waiting
          ? "Review on Mac"
          : step
            ? [step.actionKind, step.app, step.decision].filter(Boolean).join(" · ")
            : "Session active";
  useVoiceTarget(id ? "computer-session:" + id : null);
  const statusRef = useStatusLabel(mode + " · " + title);
  const recent = steps.slice(-5);
  const describeStep = (s: (typeof steps)[number]) =>
    [s.step, s.actionKind, s.app, s.decision]
      .filter((v) => v !== undefined && v !== null && v !== "")
      .join(" · ");
  const stop = () => {
    if (id && requested === id) return "Halt already requested. Check the Mac.";
    if (disconnected || !id || !halt())
      return "Halt unavailable. Use Control Option Escape on the Mac.";
    setRequested(id);
    return "Halt requested. Waiting for the Mac.";
  };
  const details = [
    mode,
    title,
    session && session.stepsUsed + " steps",
    session?.tainted && "Result uncertain",
  ]
    .filter(Boolean)
    .join(". ");
  useVoiceActions([
    {
      phrases: ["read computer activity", "read computer session"],
      run: () => (id ? details : title),
    },
    {
      phrases: ["read computer steps", "read recent computer actions"],
      run: () => {
        if (!id || disconnected) return title;
        setExpanded(true);
        return recent.length
          ? recent.map(describeStep).join(". ")
          : "No steps reported for this session.";
      },
    },
    ...(id
      ? [
          { phrases: ["halt computer control"], run: stop },
          {
            phrases: ["show computer activity"],
            run: () => {
              setExpanded(true);
              return details;
            },
          },
          {
            phrases: ["hide computer activity"],
            run: () => {
              setExpanded(false);
              return "Collapsed.";
            },
          },
        ]
      : []),
    ...(disconnected
      ? [
          {
            phrases: ["dismiss computer notice"],
            run: () => {
              dismiss();
              return "Notice dismissed.";
            },
          },
        ]
      : []),
  ]);
  if (!id && !disconnected) return null;
  return (
    <aside
      ref={statusRef}
      aria-label="Computer activity"
      className="fixed inset-x-3 top-[calc(var(--orbit-titlebar-h,0px)+env(safe-area-inset-top)+8px)] z-40 mx-auto w-fit max-w-[calc(100%-24px)] rounded-2xl border bg-background/95 p-2 text-xs shadow-lg backdrop-blur-xl"
    >
      <div className="flex items-center gap-2">
        <SpeechRing
          phase={disconnected || waiting || requested === id ? "idle" : "thinking"}
          level={0}
          size={28}
        />
        {id ? (
          <button
            type="button"
            className="min-w-0 truncate text-left"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {mode} · {title}
          </button>
        ) : (
          <span role="status">{title}</span>
        )}
        <button
          type="button"
          className="rounded-lg border px-3 py-1.5 font-medium pointer-coarse:min-h-11"
          onClick={id ? stop : dismiss}
        >
          {id ? "Halt" : "Dismiss"}
        </button>
      </div>
      {expanded && id && (
        <div className="max-h-[35dvh] overflow-auto p-2">
          <p>{details}</p>
          <ol>
            {recent.map((s) => (
              <li key={s.key}>{describeStep(s)}</li>
            ))}
          </ol>
          <p className="mt-2 text-muted-foreground">
            Say “Read computer steps” or “Halt computer control” · ⌃ ⌥ Esc on Mac
          </p>
        </div>
      )}
    </aside>
  );
}
