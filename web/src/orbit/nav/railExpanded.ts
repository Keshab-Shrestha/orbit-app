import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useMediaQuery } from "../../hooks/useMediaQuery";

export { RAIL_WIDTH } from "./sidebarModes";
export const RAIL_EXPANDED_WIDTH = 176;

/** The rail shows icons only until the owner expands it. A narrow window always keeps the icons. */
export function useRailExpanded() {
  const [saved, setSaved] = useLocalStorage("orbit.rail.expanded", false, Schema.Boolean);
  const hasRoom = useMediaQuery("(min-width: 768px)");
  return { hasRoom, expanded: saved && hasRoom, setExpanded: setSaved };
}
