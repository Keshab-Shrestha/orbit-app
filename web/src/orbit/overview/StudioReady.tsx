import { useEffect, useRef, useState } from "react";
import { useVoiceActions } from "../voice/voiceActions";

const SETTLED_AFTER_MS = 4000;

export function StudioReady() {
  const trial = (window as Window & { __orbitInstallTrial?: boolean }).__orbitInstallTrial === true;
  const [reported, setReported] = useState(false);
  const [isSettled, setIsSettled] = useState(false);
  const status = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!trial) return;
    let sent = false;
    let disposed = false;
    const report = () => {
      const node = status.current;
      if (disposed || sent || !node?.isConnected) return;
      const { width, height } = node.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;
      sent = true;
      void fetch("/orbit/api/activity/ready", {
        method: "POST",
        headers: { "Content-Type": "application/json", "orbit-studio-action": "installed" },
        body: "{}",
      })
        .then((response) => {
          if (!disposed) setReported(response.ok);
        })
        .catch(() => {
          if (!disposed) setReported(false);
        });
    };
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(report);
    });
    const layoutCheck = window.setTimeout(report, 2000);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      window.clearTimeout(layoutCheck);
    };
  }, [trial]);
  // A confirmed start needs no permanent label over the page. The voice action still reads it.
  useEffect(() => {
    if (!reported) return;
    const timer = window.setTimeout(() => setIsSettled(true), SETTLED_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [reported]);
  const label = document.querySelector('meta[name="orbit-studio-build"]')?.getAttribute("content");
  const version = trial
    ? (label ? "Orbit Lab · Disposable profile · " : "") +
      "Supervised launch · " +
      (reported ? "Startup reported" : "Waiting for startup confirmation")
    : "";
  useVoiceActions(
    trial
      ? [
          {
            phrases: ["read installation status", "read startup status", "read rollback status"],
            run: () =>
              version +
              ". The separate launcher can restore the previous bundle after a failed exit.",
          },
        ]
      : [],
  );
  if (trial)
    return (
      <div
        ref={status}
        role="status"
        className={`pointer-events-none fixed bottom-3 left-1/2 z-50 w-max max-w-[95vw] -translate-x-1/2 rounded-xl border bg-background px-3 py-1 text-xs shadow-lg transition-opacity duration-300 ${isSettled ? "opacity-0" : ""}`}
      >
        {version}
      </div>
    );
  return label ? <LabStatus label={label} /> : null;
}

function LabStatus({ label }: { label: string }) {
  const primary = (window as Window & { __orbitLabPrimary?: boolean }).__orbitLabPrimary === true;
  const [until, review] = useState(0);
  const [message, report] = useState("");
  const preview = primary && label === "Preview";
  async function signal(action: string) {
    try {
      return (
        await fetch("/orbit/api/activity/ready", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "orbit-studio-build": label,
            "orbit-studio-action": action,
          },
          body: "{}",
        })
      ).ok;
    } catch {
      return false;
    }
  }
  useEffect(() => {
    if (!primary) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        void signal("ready");
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [primary, label]);
  useEffect(() => {
    if (!until) return;
    const reset = () => {
      review(0);
      report("");
    };
    const timer = setTimeout(reset, Math.max(0, until - Date.now()));
    document.addEventListener("visibilitychange", reset);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", reset);
    };
  }, [until]);
  function ask() {
    review(Date.now() + 15000);
    return "Reopen all Lab views on the baseline. Unsaved input may be lost. Say confirm Lab restore.";
  }
  async function confirm() {
    if (Date.now() >= until || document.hidden) return "Review the Lab restore first.";
    review(0);
    const text = (await signal("restore"))
      ? "Baseline requested."
      : "Use restore in the Lab launcher.";
    report(text);
    return text;
  }
  useVoiceActions([
    { phrases: ["read lab version"], run: () => label + " on a disposable profile." },
    ...(preview
      ? [
          { phrases: ["restore lab baseline"], run: ask },
          { phrases: ["confirm lab restore"], run: confirm },
          {
            phrases: ["cancel lab restore"],
            run: () => {
              review(0);
              return "Restore cancelled.";
            },
          },
        ]
      : []),
  ]);
  return (
    <div
      role="status"
      className="pointer-events-none fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] md:bottom-2 left-1/2 z-50 max-w-[95vw] w-max -translate-x-1/2 rounded-xl border bg-background px-3 py-1 text-xs shadow-lg"
    >
      Orbit Lab · {label} · Disposable profile {message}
      {preview &&
        (until ? (
          <>
            {" "}
            · Reopen Lab windows? Unsaved input may be lost.
            <button className="pointer-events-auto p-2 underline" onClick={() => void confirm()}>
              Confirm Lab restore
            </button>
            <button className="pointer-events-auto p-2 underline" onClick={() => review(0)}>
              Cancel
            </button>
          </>
        ) : (
          <button className="pointer-events-auto p-2 underline" onClick={ask}>
            Restore Lab baseline
          </button>
        ))}
    </div>
  );
}
