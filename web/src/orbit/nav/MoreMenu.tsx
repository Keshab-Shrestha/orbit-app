import { EllipsisIcon, PinIcon, type LucideIcon } from "lucide-react";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { badgeText } from "../inbox/inboxModel";

/** One destination in the More menu. */
export interface MoreEntry {
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly badge: string | null;
  readonly pinned: boolean;
  readonly active: boolean;
}

function Row({
  entry,
  onOpen,
  onTogglePin,
}: {
  entry: MoreEntry;
  onOpen: (id: string) => void;
  onTogglePin: (id: string) => void;
}) {
  const named = entry.badge ? `${entry.label}, ${entry.badge} waiting` : entry.label;
  return (
    <div
      className="flex items-center gap-1 rounded-lg py-0.5"
      data-testid={`rail-more-${entry.id}`}
    >
      <MenuItem
        className="min-w-0 flex-1 sm:min-h-9 sm:text-sm aria-[current=page]:bg-primary/10 aria-[current=page]:font-medium aria-[current=page]:text-primary"
        aria-current={entry.active ? "page" : undefined}
        aria-label={named}
        onClick={() => onOpen(entry.id)}
      >
        <entry.icon aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{entry.label}</span>
        {entry.badge ? (
          <span
            aria-hidden="true"
            className="flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--orbit-accent)] px-1 text-[length:var(--orbit-text-caption)] leading-none font-semibold tabular-nums text-[var(--orbit-accent-on)]"
          >
            {entry.badge}
          </span>
        ) : null}
      </MenuItem>
      <MenuItem
        className="size-9 shrink-0 justify-center px-1.5 sm:min-h-9"
        title={entry.pinned ? "Unpin from sidebar" : "Pin to sidebar"}
        closeOnClick={false}
        aria-label={
          entry.pinned ? `Unpin ${entry.label} from the sidebar` : `Pin ${entry.label} to the sidebar`
        }
        onClick={() => onTogglePin(entry.id)}
      >
        <PinIcon
          aria-hidden="true"
          className={
            entry.pinned
              ? "size-4.5 fill-current text-primary opacity-100"
              : "size-4.5 text-muted-foreground opacity-70"
          }
        />
      </MenuItem>
    </div>
  );
}

/** Keep each pin target in place while the sidebar updates. */
export function MoreMenu({
  entries,
  hiddenCount,
  triggerClassName,
  onOpen,
  onTogglePin,
}: {
  entries: ReadonlyArray<MoreEntry>;
  hiddenCount: number;
  triggerClassName: string;
  onOpen: (id: string) => void;
  onTogglePin: (id: string) => void;
}) {
  const badge = badgeText(hiddenCount);
  const label = badge ? `More, ${badge} waiting` : "More";
  const active = entries.some((entry) => entry.active && !entry.pinned);
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={label}
                  data-active={active}
                  className={triggerClassName}
                />
              }
            />
          }
        >
          <EllipsisIcon aria-hidden="true" /><span>More</span>
          {badge ? (
            <span
              aria-hidden="true"
              data-slot="orbit-rail-badge"
              className="pointer-events-none absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--orbit-accent)] px-1 text-[length:var(--orbit-text-caption)] leading-none font-semibold tabular-nums text-[var(--orbit-accent-on)] ring-2 ring-sidebar shadow-xs"
            >
              {badge}
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="bottom">{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup side="right" align="end" className="w-72" aria-label="More destinations">
        <MenuGroup>
          <MenuGroupLabel className="flex items-center justify-between px-2 py-2">
            <span>Pages</span>
            <span>Pin to sidebar</span>
          </MenuGroupLabel>
          {entries.map((entry) => (
            <Row key={entry.id} entry={entry} onOpen={onOpen} onTogglePin={onTogglePin} />
          ))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
