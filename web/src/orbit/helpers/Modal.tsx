import { Maximize2, Minimize2 } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";

import { Button } from "../../components/ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../../components/ui/sheet";
import {
  clampDrawerWidth,
  DRAWER_DEFAULT_WIDTH,
  DRAWER_MIN_WIDTH,
  DRAWER_STEP,
  readDrawerWidth,
  widthFromPointer,
  writeDrawerWidth,
  type DrawerKind,
} from "./drawerWidth";

export interface ModalProps {
  readonly open?: boolean;
  readonly finalFocus?: RefObject<HTMLElement | null> | undefined;
  readonly title: string;
  readonly onClose: () => void;
  /** "drawer" docks the panel to the right edge. */
  readonly variant?: "dialog" | "drawer";
  /** A drawer only: starts wider (48rem) for a page preview. The owner can still resize it. */
  readonly wide?: boolean;
  /** A dialog only. "small" is for one short question, "large" for a page of details. */
  readonly size?: "small" | "medium" | "large";
  readonly children: ReactNode;
}

/**
 * A right panel over the page (ADR-152). The owner drags its left edge, uses the arrow keys on the edge, double-clicks the edge to reset,
 * or presses the expand button. The width is kept for each kind of panel. Escape and the close button call `onClose`.
 */
function Drawer({ title, open, finalFocus, onOpenChange, wide, children }: Pick<ModalProps, "finalFocus"> & { readonly title: string; readonly open: boolean; readonly onOpenChange: (open: boolean) => void; readonly wide: boolean; readonly children: ReactNode }) {
  const popup = useRef<HTMLDivElement>(null);
  const kind: DrawerKind = wide ? "wide" : "default";
  const [width, setWidth] = useState(() => clampDrawerWidth(readDrawerWidth(kind), window.innerWidth));
  const [expanded, setExpanded] = useState(false);
  const drag = useRef<{ id: number; offset: number; width: number; expanded: boolean } | null>(null);
  const shown = clampDrawerWidth(expanded ? window.innerWidth : width, window.innerWidth);
  const latest = useRef(width);

  const apply = (next: number, keep: boolean) => {
    latest.current = next;
    setWidth(next);
    if (keep) writeDrawerWidth(kind, next);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current) return;
    drag.current = { id: event.pointerId, offset: event.clientX - (window.innerWidth - shown), width, expanded };
    apply(shown, false);
    setExpanded(false);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const grip = drag.current;
    if (grip?.id === event.pointerId) apply(widthFromPointer(event.clientX - grip.offset, window.innerWidth), false);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    onPointerMove(event);
    drag.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    writeDrawerWidth(kind, latest.current);
  };
  const cancelDrag = (event: PointerEvent<HTMLDivElement>) => {
    const grip = drag.current;
    if (grip?.id !== event.pointerId) return;
    drag.current = null;
    setExpanded(grip.expanded);
    apply(grip.width, false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    setExpanded(false);
    const delta = event.key === "ArrowLeft" ? DRAWER_STEP : -DRAWER_STEP;
    apply(clampDrawerWidth(shown + delta, window.innerWidth), true);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup
        ref={popup}
        initialFocus={() => popup.current?.querySelector<HTMLInputElement>("[data-screen-voice] input") ?? true}
        finalFocus={finalFocus}
        className="orbit-drawer border-s-[1px] border-s-border/70 before:hidden [--app-scrollbar-width:1px]"
        style={{ width: shown, maxWidth: "calc(100% - 3rem)" }}
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panel. Arrow keys change the width. Double-click resets it."
          aria-valuemin={clampDrawerWidth(DRAWER_MIN_WIDTH, window.innerWidth)}
          aria-valuemax={clampDrawerWidth(window.innerWidth, window.innerWidth)}
          aria-valuenow={shown}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={cancelDrag}
          onLostPointerCapture={cancelDrag}
          onKeyDown={onKeyDown}
          onDoubleClick={() => {
            setExpanded(false);
            apply(clampDrawerWidth(DRAWER_DEFAULT_WIDTH[kind], window.innerWidth), true);
          }}
          className="absolute inset-y-0 -start-px z-10 w-1.5 cursor-col-resize touch-none outline-none after:pointer-events-none after:absolute after:inset-y-0 after:start-0 after:w-px after:transition-colors hover:after:bg-[var(--orbit-accent)] focus-visible:after:bg-[var(--orbit-accent)]"
        />
        <SheetHeader>
          <SheetTitle className="truncate pe-20 text-[length:var(--orbit-text-reading)]">{title}</SheetTitle>
        </SheetHeader>
        <Button
          size="icon"
          variant="ghost"
          aria-label={expanded ? "Restore the panel width" : "Expand the panel"}
          aria-pressed={expanded}
          className="absolute end-11 top-2"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
        </Button>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 pt-0">{children}</div>
      </SheetPopup>
    </Sheet>
  );
}

const DIALOG_SIZE = { small: "max-w-lg", medium: "max-w-2xl", large: "max-w-4xl sm:min-h-[min(28rem,80dvh)]" } as const;

/** A modal panel on the shared dialog or sheet. It is open while it is mounted. Escape and the close button call `onClose`. */
export function Modal({ title, open = true, finalFocus, onClose, variant = "dialog", wide = false, size = "medium", children }: ModalProps) {
  const onOpenChange = (open: boolean) => {
    if (!open) onClose();
  };
  if (variant === "drawer") {
    return (
      <Drawer title={title} open={open} finalFocus={finalFocus} onOpenChange={onOpenChange} wide={wide}>
        {children}
      </Drawer>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup finalFocus={finalFocus} className={DIALOG_SIZE[size]}>
        <DialogHeader>
          <DialogTitle className="truncate pe-8 text-[length:var(--orbit-text-reading)]">{title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>{children}</DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
