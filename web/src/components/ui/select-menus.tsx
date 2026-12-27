import { useEffect, useState } from "react";

import { Menu, MenuGroup, MenuGroupLabel, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuRadioItemIndicator } from "./menu";

interface SelectRow {
  readonly index: number;
  readonly label: string;
  /** The option's `title`: a second line that tells two equal names apart. */
  readonly detail: string;
  readonly group: string;
  readonly disabled: boolean;
}

interface OpenSelect {
  readonly select: HTMLSelectElement;
  /** The menu grows toward the middle of the window. */
  readonly align: "start" | "end";
  readonly label: string;
  readonly rows: ReadonlyArray<SelectRow>;
}

const OPEN_KEYS = new Set(["ArrowDown", "ArrowUp", " "]);

function readSelect(select: HTMLSelectElement): OpenSelect {
  const { left, right } = select.getBoundingClientRect();
  return {
    select,
    align: (left + right) / 2 > window.innerWidth / 2 ? "end" : "start",
    label: select.getAttribute("aria-label") ?? select.labels[0]?.textContent?.trim() ?? "Options",
    rows: Array.from(select.options).flatMap((option, index) => {
      const group = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;
      // A disabled empty option is only the placeholder of the closed control.
      if (option.hidden || (option.disabled && option.value === "")) return [];
      return [{ index, label: option.label, detail: option.title, group: group?.label ?? "", disabled: option.disabled || !!group?.disabled }];
    }),
  };
}

/** Sets the native value and reports it the way the browser does. */
function applyChoice(select: HTMLSelectElement, index: number): void {
  if (!select.isConnected || select.selectedIndex === index) return;
  select.selectedIndex = index;
  select.dispatchEvent(new Event("input", { bubbles: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

/** The dropdown under the event, when it is one that Orbit draws. Touch devices keep the system picker. */
function eventSelect(event: Event): HTMLSelectElement | null {
  const target = event.target instanceof Element ? event.target.closest("select") : null;
  if (!target || target.disabled || target.multiple || target.size > 1) return null;
  return window.matchMedia("(pointer: coarse)").matches ? null : target;
}

/**
 * Draws Orbit's own menu for every native `<select>` on the page. The native control stays the
 * source of the value, so labels, forms, voice actions and `onChange` handlers do not change.
 */
export function SelectMenus() {
  const [current, setCurrent] = useState<OpenSelect | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = (event: Event, select: HTMLSelectElement) => {
      event.preventDefault();
      select.focus({ preventScroll: true });
      setCurrent(readSelect(select));
      setOpen(true);
    };
    const onMouseDown = (event: MouseEvent) => {
      const select = event.button === 0 ? eventSelect(event) : null;
      if (select) show(event, select);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!OPEN_KEYS.has(event.key) || event.metaKey || event.ctrlKey) return;
      const select = eventSelect(event);
      if (select) show(event, select);
    };
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  if (!current) return null;
  const { select, align, label, rows } = current;
  const choose = (index: number) => {
    setOpen(false);
    applyChoice(select, index);
  };
  const groups = [...new Set(rows.map((row) => row.group))];
  return (
    <Menu open={open} onOpenChange={setOpen} modal={false}>
      <MenuPopup
        anchor={select}
        align={align}
        // Inside a dialog the menu must share its layer and its focus scope.
        container={select.closest<HTMLElement>('dialog, [role="dialog"], [role="alertdialog"]') ?? undefined}
        finalFocus={() => (select.isConnected ? select : true)}
        aria-label={label}
        className="max-w-[min(26rem,calc(100vw-2rem))] min-w-[max(10rem,var(--anchor-width))]"
        data-select-menu=""
      >
        <MenuRadioGroup value={select.selectedIndex}>
          {groups.map((group) => (
            <MenuGroup key={group}>
              {group && <MenuGroupLabel>{group}</MenuGroupLabel>}
              {rows.filter((row) => row.group === group).map((row) => (
                <MenuRadioItem key={row.index} value={row.index} label={row.label} disabled={row.disabled} onClick={() => choose(row.index)}>
                  <span className="flex items-center gap-3">
                    <span className="min-w-0 flex-1">
                      <span className="block break-words">{row.label}</span>
                      {row.detail && <span className="block truncate text-xs text-muted-foreground" title={row.detail}>{row.detail}</span>}
                    </span>
                    <span className="flex size-3.5 shrink-0"><MenuRadioItemIndicator /></span>
                  </span>
                </MenuRadioItem>
              ))}
            </MenuGroup>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
