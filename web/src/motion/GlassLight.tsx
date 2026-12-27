import { useEffect } from "react";

// Track one surface across the shell and portalled menus without rerendering the page.
const panes = [
  "[data-liquid-panel]",
  '[data-slot="orbit-card"]',
  '[data-slot="settings-group"]',
  '[data-slot="orbit-empty-state"]',
  '[data-slot="composer-host"]',
  '[data-slot="workspace-header"]',
  '[data-slot="orbit-rail"]',
  '[data-slot="process-list"]',
  '[data-slot="project-files"]',
  '[data-slot$="-popup"]',
  "[data-lane]",
  ".phone-dock",
].join(",");

export function GlassLight() {
  useEffect(() => {
    const media = matchMedia("(any-hover: hover) and (prefers-reduced-motion: no-preference) and (prefers-contrast: no-preference) and (prefers-reduced-transparency: no-preference)");
    let current: HTMLElement | null = null;
    let frame = 0;
    let latest: PointerEvent | undefined;
    function clear() {
      cancelAnimationFrame(frame);
      frame = 0;
      latest = undefined;
      current?.style.removeProperty("--glass-spot");
      current = null;
    }
    function reflect() {
      frame = 0;
      const event = latest;
      latest = undefined;
      const pane =
        event?.target instanceof Element ? event.target.closest<HTMLElement>(panes) : null;
      if (current !== pane) clear();
      if (!pane || !event || !pane.isConnected) return;
      current = pane;
      const rect = pane.getBoundingClientRect();
      pane.style.setProperty(
        "--glass-spot",
        Math.round(event.clientX - rect.left) + "px " + Math.round(event.clientY - rect.top) + "px",
      );
    }
    function move(event: PointerEvent) {
      if (
        !media.matches ||
        event.pointerType === "touch" ||
        document.documentElement.dataset.glass !== "on"
      )
        return;
      latest = event;
      if (!frame) frame = requestAnimationFrame(reflect);
    }
    window.addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", clear);
    window.addEventListener("blur", clear);
    window.addEventListener("scroll", clear, true);
    media.addEventListener("change", clear);
    return () => {
      clear();
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", clear);
      window.removeEventListener("blur", clear);
      window.removeEventListener("scroll", clear, true);
      media.removeEventListener("change", clear);
    };
  }, []);
  return null;
}
