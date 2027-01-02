import { useEffect, useRef, useState } from "react";
import { useVoiceActions } from "./voiceActions";
import { Button } from "../../components/ui/button";

// Intentional user gesture only. Never pass the stream or pixels to a provider.
// A low-resolution difference map answers where, not what the pixels mean.
export function WindowObservation() {
  const supported =
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getDisplayMedia === "function";
  const [running, setRunning] = useState(false);
  const [pending, setPending] = useState(false);
  const [source, setSource] = useState("");
  const [message, setMessage] = useState("");
  const stop = useRef<(() => void) | null>(null);
  const epoch = useRef(0);
  const button = useRef<HTMLButtonElement>(null);
  function end(reason: string) {
    epoch.current++;
    stop.current?.();
    stop.current = null;
    setSource("");
    setRunning(false);
    setPending(false);
    setMessage(reason);
    return reason;
  }
  useEffect(() => {
    const hide = () => {
      if (document.hidden && stop.current) end("Observation stopped while Orbit was hidden.");
    };
    const exit = () => end("Observation stopped.");
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", exit);
    return () => {
      epoch.current++;
      stop.current?.();
      stop.current = null;
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", exit);
    };
  }, []);
  async function start() {
    if (!supported || pending || running) return;
    const version = ++epoch.current;
    setPending(true);
    setMessage("Choose a single window. No audio.");
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 1, max: 2 } },
        audio: false,
      });
      const close = () => stream.getTracks().forEach((t) => t.stop());
      if (version !== epoch.current) {
        close();
        return;
      }
      const track = stream.getVideoTracks()[0];
      if (!track || track.getSettings().displaySurface !== "window" || document.hidden) {
        close();
        end("Select one application window while Orbit is visible. No observation retained.");
        return;
      }
      stop.current = close;
      const video = document.createElement("video");
      const canvas = document.createElement("canvas");
      canvas.width = 48;
      canvas.height = 36;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) {
        end("Window comparison unavailable.");
        return;
      }
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      let previous: Uint8ClampedArray | undefined;
      let size = "";
      let timer: number | undefined;
      stop.current = () => {
        window.clearInterval(timer);
        close();
        video.srcObject = null;
        canvas.width = 0;
        previous = undefined;
      };
      const lost = () => {
        if (version === epoch.current) end("Window observation ended.");
      };
      track.addEventListener("ended", lost, { once: true });
      track.addEventListener("mute", lost, { once: true });
      await video.play();
      if (version !== epoch.current) return;
      setSource(track.label || "Selected window");
      setRunning(true);
      setPending(false);
      setMessage("Comparing the selected window locally.");
      const sample = () => {
        if (version !== epoch.current) return;
        if (
          track.getSettings().displaySurface !== "window" ||
          track.readyState !== "live" ||
          track.muted ||
          document.hidden
        ) {
          lost();
          return;
        }
        if (video.readyState < 2) return;
        try {
          const nextSize = video.videoWidth + "x" + video.videoHeight;
          if (nextSize !== size) {
            size = nextSize;
            previous = undefined;
          }
          ctx.drawImage(video, 0, 0, 48, 36);
          const pixels = ctx.getImageData(0, 0, 48, 36).data;
          if (!previous) {
            previous = pixels;
            setMessage("Window selected. Waiting for a visible change.");
            return;
          }
          const counts = Array<number>(9).fill(0);
          for (let i = 0; i < 48 * 36; i++) {
            const k = i * 4;
            if (
              Math.abs(pixels[k]! - previous[k]!) +
                Math.abs(pixels[k + 1]! - previous[k + 1]!) +
                Math.abs(pixels[k + 2]! - previous[k + 2]!) <
              90
            )
              continue;
            const cell = Math.floor(i / 576) * 3 + Math.floor((i % 48) / 16);
            counts[cell] = (counts[cell] ?? 0) + 1;
          }
          const names = [
            "upper left",
            "top",
            "upper right",
            "left",
            "center",
            "right",
            "lower left",
            "bottom",
            "lower right",
          ];
          const regions = names.filter((_, i) => counts[i]! >= 6);
          if (!regions.length) return;
          previous = pixels;
          setMessage(
            "Last change at " +
              new Date().toLocaleTimeString() +
              " · " +
              (regions.length > 4 ? "across the window" : regions.join(", ")),
          );
        } catch {
          lost();
        }
      };
      timer = window.setInterval(sample, 1000);
      sample();
    } catch {
      if (version === epoch.current) end("Window unavailable or selection cancelled.");
    }
  }
  const finish = () => end("Window observation stopped.");
  useVoiceActions([
    {
      phrases: ["observe a window", "show window observation"],
      run: () => {
        if (!supported)
          return "This browser cannot share a single window. Use read status for Orbit.";
        button.current?.scrollIntoView({ block: "center" });
        return running
          ? "Window observation active. Say read window changes."
          : "Choose a window manually in Diagnostics. Processing stays on this device.";
      },
    },
    { phrases: ["read window changes"], run: () => message || "No window selected." },
    ...(pending || running
      ? [{ phrases: ["stop window observation", "stop sharing"], run: finish }]
      : []),
  ]);
  if (!supported) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Button
        ref={button}
        variant="outline"
        size="xs"
        onClick={running || pending ? finish : () => void start()}
      >
        {running ? "Stop window observation" : pending ? "Cancel observation" : "Observe a window"}
      </Button>
      <span className="text-muted-foreground">
        Local change detection · No audio or upload · Keep this page visible
      </span>
      {running && <span className="max-w-full truncate">{source}</span>}
      {message && <p className="basis-full">{message}</p>}
      {(running || pending) && (
        <div className="fixed inset-x-2 bottom-20 z-40 mx-auto flex w-fit max-w-full items-center gap-3 rounded-full border bg-background px-4 py-2 shadow-lg">
          <span>{running ? "Observing one window locally" : "Awaiting window selection"}</span>
          <Button size="xs" variant="outline" onClick={finish}>
            Stop
          </Button>
        </div>
      )}
    </div>
  );
}
