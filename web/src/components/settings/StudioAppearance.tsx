import { createContext, useContext, useLayoutEffect, useMemo, type ReactNode } from "react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { Check } from "lucide-react";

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

export function StudioAppearance() {
  const [layout, set] = useStudioLayout();
  return (
    <section className="bt-look" aria-label="Sidebar details and texture">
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
