import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { macDesktop } from "../lib/macDefaults";
import { XIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { useWindowContentTop } from "../lib/windowControlsOverlay";
import { useCloseAppModal } from "./sidebar/mainAppLocation";
import { Button } from "./ui/button";
import { DialogBackdrop } from "./ui/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/**
 * Large modal for the Settings and Usage routes. Esc, the close button, or a press on the
 * backdrop returns to the page that opened it. Keyboard guards that skip dialogs exempt
 * `[data-app-modal]`, because these pages own their shortcuts.
 */
export function AppRouteModal({ label, children }: { label: string; children: ReactNode }) {
  const closeAppModal = useCloseAppModal();
  const [open, setOpen] = useState(true);
  // Text selection that ends on the backdrop is not a dismissal.
  const backdropPressRef = useRef(false);
  // Focus the surface, not its first control: no stray focus ring, no phone keyboard.
  // On close, leave focus alone; returning it to the opener paints a focus ring.
  const popupRef = useRef<HTMLDivElement>(null);
  // Keep the sheet below native window controls, including on full-width phone layouts.
  const chromeTop = useWindowContentTop();
  return (
    <DialogPrimitive.Root
      open={open}
      // Portaled layers outside this tree (toasts, Clerk, confirm dialogs) are not backdrop presses.
      disablePointerDismissal
      onOpenChange={(nextOpen) => {
        if (nextOpen) return;
        // Closing unmounts a focused field without a blur, so commit-on-blur rows would
        // drop what was typed. Blur first so they commit.
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && popupRef.current?.contains(focused)) focused.blur();
        setOpen(false);
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) void closeAppModal();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogBackdrop style={{ top: chromeTop }} className="bg-[color-mix(in_srgb,var(--background)_20%,transparent)]" />
        <DialogPrimitive.Viewport
          style={{ top: chromeTop }}
          data-studio-window={macDesktop ? label : undefined}
          className="fixed inset-0 z-50 flex items-center justify-center sm:p-4"
          onPointerDown={(event) => {
            backdropPressRef.current = event.target === event.currentTarget;
          }}
          onClick={(event) => {
            if (backdropPressRef.current && event.target === event.currentTarget) setOpen(false);
            backdropPressRef.current = false;
          }}
        >
          <DialogPrimitive.Popup
            ref={popupRef}
            initialFocus={popupRef}
            finalFocus={false}
            aria-label={label}
            data-slot="dialog-popup"
            data-app-modal=""
            data-usage-modal={label === "Usage" || undefined}
            className="surface-glass relative flex size-full min-h-0 min-w-0 flex-col overflow-hidden max-sm:pb-safe text-foreground outline-none transition-[opacity,scale] duration-150 ease-out [-webkit-app-region:no-drag] data-ending-style:scale-[0.985] data-ending-style:opacity-0 data-starting-style:scale-[0.985] data-starting-style:opacity-0 sm:max-h-[min(84dvh,820px)] sm:max-w-[1120px] sm:data-usage-modal:max-h-[min(76dvh,680px)] sm:data-usage-modal:max-w-[900px] sm:rounded-xl sm:border sm:border-border sm:shadow-sm"
          >
            {children}
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function SettingsBack(){
  return <DialogPrimitive.Close className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted"><span aria-hidden>←</span> Back to Orbit <kbd className="ml-auto text-xs text-muted-foreground">Esc</kbd></DialogPrimitive.Close>
}
export function AppRouteModalClose() {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <DialogPrimitive.Close
            data-slot="dialog-close" aria-label="Close"
            render={<Button size="icon-sm" variant="ghost" />}
          />
        }
      >
        <XIcon />
      </TooltipTrigger>
      <TooltipPopup side="bottom">Close (Esc)</TooltipPopup>
    </Tooltip>
  );
}
