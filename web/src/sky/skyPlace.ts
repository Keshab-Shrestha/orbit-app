import { useEffect, type RefObject } from "react";

export type SkyPlace = "chat" | "corner" | "horizon" | "away";

/** Where the planet stands on each page. A page with its own sky moves it with useSkyAnchor. */
export function skyPlace(path: string): SkyPlace {
  if (/^\/orbit\/(work|fleet)\b/.test(path)) return "horizon";
  if (/^\/(orbit\/workspace|orbit\/automations)/.test(path)) return "away";
  if (/^\/(orbit|pull-requests|usage|settings)/.test(path)) return "corner";
  return "chat";
}

/** Puts the planet at the center of `stage`, with the given radius in pixels, and keeps it there. */
export function useSkyAnchor(stage: RefObject<HTMLElement | null>, radius: number): void {
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const root = document.documentElement;
    const place = () => {
      const box = element.getBoundingClientRect();
      root.style.setProperty("--sky-x", box.left + box.width / 2 + "px");
      root.style.setProperty("--sky-y", box.top + box.height / 2 + "px");
      // The painted planet is min(13vw, 21.5vh) wide from its center.
      root.style.setProperty("--sky-size", String(radius / Math.min(innerWidth * 0.13, innerHeight * 0.215)));
    };
    let still = 0;
    const scrolled = () => {
      root.dataset.skyScroll = "";
      clearTimeout(still);
      still = window.setTimeout(() => delete root.dataset.skyScroll, 160);
      place();
    };
    const observer = new ResizeObserver(place);
    observer.observe(element);
    observer.observe(document.body);
    document.addEventListener("scroll", scrolled, { capture: true, passive: true });
    root.dataset.skyAnchor = "";
    place();
    return () => {
      observer.disconnect();
      clearTimeout(still);
      document.removeEventListener("scroll", scrolled, { capture: true });
      delete root.dataset.skyAnchor;
      delete root.dataset.skyScroll;
      for (const name of ["--sky-x", "--sky-y", "--sky-size"]) root.style.removeProperty(name);
    };
  }, [stage, radius]);
}
