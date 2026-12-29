import {macDesktop} from "../../lib/macDefaults";
import { useContext } from "react";
import { AutomationSearch } from "./AutomationSearch";
import { FilterPillGroup } from "../../synara/FilterPillGroup";
import { Button } from "../../components/ui/button";
import { SELECTABLE_ROW_CLASS_NAME, SETTINGS_CARD_ROW_CLASS_NAME } from "../../synara/surfaceStyles";
import { Plus } from "lucide-react";
import { useRef } from "react";
import type { KeyboardEvent } from "react";

import { cn } from "../../lib/utils";
import { useRailSlot } from "../nav/RailPane";
import { Mono, StatusDot } from "../ui";
import { FILTERS, STATE_TONE, STATE_WORD, countByFilter, matchesFilter, type AutomationItem, type FilterId } from "./model";

export interface ListPaneProps {
  readonly items: ReadonlyArray<AutomationItem>;
  readonly filter: FilterId;
  readonly selectedId: string | null;
  readonly onFilter: (filter: FilterId) => void;
  readonly onSelect: (id: string) => void;
  readonly onNew: () => void;
  /** True while a new automation is being made. */
  readonly busy?: boolean;
}

const stepWord = (item: AutomationItem): string =>
  item.kind === "routine" ? "Scheduled prompt" : `${item.workflow.steps.length} ${item.workflow.steps.length === 1 ? "step" : "steps"}`;

/** The list in the rail, or a 280 px column when there is no rail: New button, filter chips with counts, and every automation. */
export function ListPane({ items, filter, selectedId, onFilter, onSelect, onNew, busy = false }: ListPaneProps) {
  // Filtering the navigator must never replace an in-progress editor.
  const term = useContext(AutomationSearch)?.search.trim().toLowerCase();
  const matches = term ? items.filter(item => item.name.toLowerCase().includes(term)) : items;
  const counts = countByFilter(matches);
  const visible = matches.filter((item) => matchesFilter(item, filter));
  const inRail = useRailSlot() !== null;
  const listRef = useRef<HTMLDivElement | null>(null);
  const stopId = visible.some((item) => item.id === selectedId) ? selectedId : (visible[0]?.id ?? null);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, (index: number) => number> = {
      ArrowDown: (index) => Math.min(visible.length - 1, index + 1),
      ArrowUp: (index) => Math.max(0, index - 1),
      Home: () => 0,
      End: () => visible.length - 1,
    };
    const step = keys[event.key];
    if (!step || visible.length === 0) return;
    event.preventDefault();
    const current = visible.findIndex((item) => item.id === stopId);
    const target = visible[step(Math.max(0, current))];
    if (!target) return;
    onSelect(target.id);
    listRef.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(target.id)}"]`)?.focus();
  };

  return (
    <aside
      aria-label="Workflows list"
      data-testid="automations-list-pane"
      data-liquid-panel={inRail ? undefined : ""}
      className={inRail ? "flex min-h-0 flex-1 flex-col gap-3" : "flex h-full min-h-0 w-70 @max-[42rem]/automation:h-auto @max-[42rem]/automation:max-h-[42%] @max-[42rem]/automation:w-full @max-[42rem]/automation:overflow-y-auto @max-[42rem]/automation:border-r-0 @max-[42rem]/automation:border-b shrink-0 flex-col gap-3.5 border-r border-[var(--orbit-border-subtle)] bg-card/85 p-3.5"}
    >
      {/* Run is the one primary action of the page. */}
      <Button onClick={onNew} disabled={busy} size="sm" variant="outline">
        <Plus aria-hidden="true" className="size-4" />
        New workflow
      </Button>
      {macDesktop ? <label className="grid gap-1 text-xs text-muted-foreground">Trigger
        <select className="h-8 w-full rounded-lg border bg-background px-2 text-sm text-foreground" value={filter}
          aria-label="Filter by trigger" onChange={e=>onFilter(e.target.value as FilterId)}>
          {FILTERS.map(({id,label})=><option key={id} value={id}>{label} · {counts[id]}</option>)}
        </select>
      </label> : <FilterPillGroup stacked ariaLabel="Filter by trigger" value={filter} onChange={onFilter}
        options={FILTERS.map(({ id, label }) => ({ value: id, label: `${label} ${counts[id]}` }))} />}
      {visible.length === 0 ? (
        <p className="px-1 py-4 text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
          {items.length === 0 ? "No workflows yet." : "Nothing matches this filter."}
        </p>
      ) : (
        <div
          ref={listRef}
          role="listbox"
          aria-label="Workflows"
          onKeyDown={onKeyDown}
          className="-mx-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-1"
        >
          {visible.map((item) => {
            const selected = item.id === selectedId;
            return (
              <div
                key={item.id}
                role="option"
                aria-selected={selected}
                tabIndex={item.id === stopId ? 0 : -1}
                data-item-id={item.id}
                title={item.name}
                onClick={() => onSelect(item.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelect(item.id);
                  }
                }}
                className={cn(
                  SELECTABLE_ROW_CLASS_NAME,
                  SETTINGS_CARD_ROW_CLASS_NAME,
                  "flex cursor-pointer flex-col gap-1",
                )}
              >
                <span className="truncate text-[length:var(--orbit-text-body)] font-medium text-[var(--orbit-fg)]">{item.name}</span>
                <span className="flex items-center gap-2">
                  <StatusDot tone={STATE_TONE[item.state]} label={STATE_WORD[item.state]} />
                  <Mono className="text-[var(--orbit-fg-2)]">{item.workflow.execution ? (item.workflow.execution.paused?"Run paused":"Run active") : stepWord(item)}</Mono>
                </span>
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
