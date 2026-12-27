import { PageTabs } from "../pageTabs";

export type MemoryTab = "facts" | "brain";

export const MEMORY_TABS: ReadonlyArray<{ readonly id: MemoryTab; readonly label: string }> = [
  { id: "facts", label: "Facts and episodes" },
  { id: "brain", label: "Notes graph" },
];

/** Reads the `tab` search value. Anything else means the first tab. */
export function parseMemoryTab(value: unknown): MemoryTab {
  return value === "facts" ? "facts" : "brain";
}

export function MemoryTabs({
  active,
  onChange,
}: {
  readonly active: MemoryTab;
  readonly onChange: (tab: MemoryTab) => void;
}) {
  return <PageTabs label="Memory sections" tabs={MEMORY_TABS} active={active} onChange={onChange} />;
}
