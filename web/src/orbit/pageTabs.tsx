import { useVoiceActions } from "./voice/voiceActions";
import { FilterPillGroup } from "../synara/FilterPillGroup";
import "./orbit.css";

/** Tab bars of the merged Orbit pages (ADR-015). The tab is the `tab` search value. First tab is the default. */
export interface TabDef<T extends string> {
  readonly id: T;
  readonly label: string;
}

export const WORK_TABS = [
  { id: "board", label: "Tasks" },
  { id: "runs", label: "Run history" },
  { id: "inbox", label: "Inbox" },
] as const satisfies ReadonlyArray<TabDef<string>>;
export const LIBRARY_TABS = [
  { id: "skills", label: "Skills" },
  { id: "plugins", label: "Plugins" },
  { id: "artifacts", label: "Artifacts" },
] as const satisfies ReadonlyArray<TabDef<string>>;
export const AUTOMATIONS_TABS = [
  { id: "workflows", label: "Workflows" },
  { id: "schedules", label: "Schedules" },
  { id: "bots", label: "Bug-fix bots" },
] as const satisfies ReadonlyArray<TabDef<string>>;

export type WorkTab = (typeof WORK_TABS)[number]["id"];
export type LibraryTab = (typeof LIBRARY_TABS)[number]["id"];
export type AutomationsTab = (typeof AUTOMATIONS_TABS)[number]["id"];

/** Old tab values that old links and saved state may still hold (ADR-099). Each maps to the tab it became. */
export const AUTOMATIONS_TAB_ALIASES: Readonly<Record<string, AutomationsTab>> = { flows: "workflows", scheduled: "schedules" };

/** Reads the `tab` search value. An old value in `aliases` maps to its new tab. Anything else unknown means the first tab. */
export function parseTab<T extends string>(
  tabs: ReadonlyArray<TabDef<T>>,
  value: unknown,
  aliases: Readonly<Record<string, T>> = {},
): T {
  const id = typeof value === "string" && Object.hasOwn(aliases, value) ? aliases[value] : value;
  return tabs.find((tab) => tab.id === id)?.id ?? tabs[0]!.id;
}

export function PageTabs<T extends string>({
  label,
  tabs,
  active,
  onChange,
}: {
  readonly label: string;
  readonly tabs: ReadonlyArray<TabDef<T>>;
  readonly active: T;
  readonly onChange: (tab: T) => void;
}) {
  useVoiceActions(tabs.map(tab => ({
    phrases: ["show " + tab.id, "open " + tab.id],
    run: () => { onChange(tab.id); return tab.label; },
  })));
  return (
    <FilterPillGroup ariaLabel={label} value={active} onChange={onChange}
      options={tabs.map(({ id, label }) => ({ value: id, label }))} />
  );
}
