import { createContext, useContext, useLayoutEffect, useMemo, type ReactNode } from "react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { TraceSignal } from "../chat/TraceSignal";
import { ConversationDot } from "../sidebar/ConversationDot";
import { Bot, GitBranch, Folder, Check } from "lucide-react";

export const defaultStudio = { texture: true, provider: true, project: false, branch: true };
const layout = Schema.Struct({
  texture: Schema.Boolean,
  provider: Schema.Boolean,
  project: Schema.Boolean,
  branch: Schema.Boolean,
});
export function useStudioLayout() {
  return useLocalStorage("orbit:display-layout:v1", defaultStudio, layout);
}
const LayoutContext = createContext(defaultStudio);
export function useSidebarLayout() {
  return useContext(LayoutContext);
}
export function StudioPreferences({ children }: { children: ReactNode }) {
  const [{ texture, provider, project, branch }] = useStudioLayout();
  const value = useMemo(
    () => ({ texture, provider, project, branch }),
    [texture, provider, project, branch],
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

export function StudioAppearance({
  width,
  change,
  reset,
}: {
  width: string;
  change: (width: "comfortable" | "wide" | "full") => void;
  reset?: ReactNode;
}) {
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
            {layout.provider && <Bot className="size-3.5 shrink-0" />}
            <span className="min-w-0 flex-1 truncate">Release notes</span>
            <ConversationDot state="done" />
          </div>
          {(layout.project || layout.branch) && (
            <div className="flex flex-wrap items-center gap-1 px-2 pt-1 text-xs text-muted-foreground">
              {layout.project && (
                <>
                  <Folder className="size-3" />
                  Orbit
                </>
              )}
              {layout.branch && (
                <>
                  <GitBranch className="size-3" />
                  main
                </>
              )}
            </div>
          )}
        </div>
        <div className="bt-sample-chat">
          <div
            className="mx-auto flex flex-col gap-3"
            style={{ width: width === "full" ? "100%" : width === "wide" ? "87%" : "72%" }}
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
      <div className="bt-options" id="chat-width">
        <div>
          <div className="flex items-center gap-1 font-medium">Chat width {reset}</div>
          <div className="text-xs text-muted-foreground">Messages and composer</div>
        </div>
        <div className="bt-choice" role="group" aria-label="Chat width">
          {(["comfortable", "wide", "full"] as const).map((k) => (
            <button
              type="button"
              key={k}
              aria-pressed={width === k}
              onClick={() => change(k)}
              className="capitalize"
            >
              {k}
            </button>
          ))}
        </div>
      </div>
      <div className="bt-options">
        <span>Sidebar details</span>
        <div className="flex flex-wrap gap-3">
          {(["provider", "project", "branch"] as const).map((k) => (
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
