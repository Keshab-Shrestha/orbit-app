import { dragRegion } from "../lib/dragRegion";
import { useCurrentWindowTitle } from "../lib/nativeWindowTitle";

/** ADR-173. The desktop shell adds `tauri-overlay` to <html> when the title bar floats over the page. */
export const isWindowOverlay = () => typeof document !== "undefined" && document.documentElement.classList.contains("tauri-overlay");

/**
 * The 32 px strip under the traffic lights. The strip itself is the drag region: Tauri starts a drag only when the
 * mousedown target has the attribute, so the title text takes no pointer events.
 */
export function WindowTitleStrip({ title }: { readonly title: string }) {
  return (
    <div data-slot="window-title-strip" {...dragRegion(true)} className="orbit-title-strip">
      <span className="orbit-title-strip-text" style={{ pointerEvents: "none" }}>{title}</span>
    </div>
  );
}

export function WindowTitleStripHost() {
  const title = useCurrentWindowTitle();
  return isWindowOverlay() ? <WindowTitleStrip title={title} /> : null;
}
