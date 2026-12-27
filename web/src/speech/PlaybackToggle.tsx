import { Pause, Play } from "lucide-react";
import { toastManager } from "../components/ui/toast";
import { macDesktop } from "../lib/macDefaults";

export function PlaybackToggle({
  paused,
  setPaused,
}: {
  paused: boolean | undefined;
  setPaused: (value: boolean) => Promise<void>;
}) {
  if (!macDesktop) return null;
  const label = paused ? "Resume reading" : "Pause reading";
  const Icon = paused ? Play : Pause;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
      onClick={() =>
        void setPaused(!paused).catch((error) => toastManager.add({ type: "error", title: error.message }))
      }
    >
      <Icon className="size-3" aria-hidden />
    </button>
  );
}
