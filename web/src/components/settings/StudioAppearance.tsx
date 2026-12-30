import { createContext, useContext, useLayoutEffect, useMemo, type ReactNode } from "react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { TraceSignal } from "../chat/TraceSignal";
import { Bot, Check } from "lucide-react";

export const defaultStudio = { texture: true, provider: true, project: false };
const layout = Schema.Struct({
  texture: Schema.Boolean,
  provider: Schema.Boolean,
  project: Schema.Boolean,
});
export function useStudioLayout() {
  return useLocalStorage("orbit:display-layout:v1", defaultStudio, layout);
}
const LayoutContext = createContext(defaultStudio);
export function useSidebarLayout() {
  return useContext(LayoutContext);
}
export function StudioPreferences({ children }: { children: ReactNode }) {
  const [{ texture, provider, project }] = useStudioLayout();
  const value = useMemo(
    () => ({ texture, provider, project }),
    [texture, provider, project],
  );
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.orbitTexture = texture ? "grain" : "smooth";
    return () => {
      delete root.dataset.orbitTexture;
    };
  }, [texture]);
  return <LayoutContext value={value}>{children}</LayoutContext>;
}

export function StudioAppearance({ width }: { width: "comfortable" | "wide" | "full" }) {
  const fraction = width === "wide" ? "var(--chat-wide-fraction)" : "var(--chat-fraction)";
  const [layout, set] = useStudioLayout();
  return (
    <section className="bt-sample" aria-label="Workspace preview">
      <div className="flex items-center justify-between gap-3 mb-3">
        <h3 className="font-medium">Workspace preview</h3>
        <span className="text-xs text-muted-foreground">On this Mac</span>
      </div>
      <div className="bt-sample-window" aria-hidden>
        <div className="bg-sidebar/85 p-2">
          <div className="flex items-center gap-1.5 rounded-md bg-foreground/5 p-2">
            <div className="min-w-0 flex-1">
              <div className="truncate">Release notes</div>
              <div className="truncate text-[11px] text-muted-foreground">
                Done{layout.project && " · Orbit"} · Your draft is ready.
              </div>
            </div>
            <div className="flex flex-col items-end text-[11px] text-muted-foreground">
              2m
              {layout.provider && <Bot className="size-3 shrink-0" />}
            </div>
          </div>
        </div>
        <div className="bt-sample-chat">
          <div
            className="mx-auto flex flex-col gap-[calc(var(--chat-row-gap)*0.6)]"
            style={{ width: width === "full" ? "100%" : `calc(100% * ${fraction})` }}
          >
            <span className="self-end rounded-xl bg-muted px-3 py-1.5">Review changes</span>
            <span className="flex gap-2 items-center">
              <TraceSignal pattern="done" live={false} />
              Your draft is ready.
            </span>
            <div className="flex items-center gap-2 rounded-xl bg-background/80 border p-2 text-muted-foreground">
              <div className="bt-meter flex-1">
                <i style={{ width: "68%" }} />
              </div>
              68%
            </div>
          </div>
        </div>
      </div>
      <div className="bt-options">
        <span>Sidebar details</span>
        <div className="flex flex-wrap gap-3">
          {(["provider", "project"] as const).map((k) => (
            <label key={k} className="flex gap-1.5 items-center capitalize">
              <input
                type="checkbox"
                checked={layout[k]}
                onChange={() => set((old) => ({ ...old, [k]: !old[k] }))}
              />
              {k}
            </label>
          ))}
        </div>
      </div>
      <div className="bt-options">
        <span>Surface texture</span>
        <div className="bt-choice">
          {[true, false].map((grain) => (
            <button
              type="button"
              key={String(grain)}
              aria-pressed={layout.texture === grain}
              onClick={() => set((old) => ({ ...old, texture: grain }))}
            >
              {layout.texture === grain && <Check className="size-3" />}
              {grain ? "Textured" : "Smooth"}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

export function DiffSample({ split }: { split: boolean }) {
  return (
    <div
      aria-label="Diff preview"
      className="grid overflow-hidden rounded-lg border font-mono text-xs"
      style={{ gridTemplateColumns: split ? "1fr 1fr" : "1fr" }}
    >
      <div className="bg-destructive/10 text-diff-deletion-foreground p-2">− status = "draft"</div>
      <div className="bg-emerald-500/10 text-diff-addition-foreground p-2">+ status = "ready"</div>
    </div>
  );
}
