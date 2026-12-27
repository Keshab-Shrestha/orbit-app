import type { ReactNode } from "react";

import {
  Dialog as UiDialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { cn } from "../../lib/utils";

/** A modal dialog on the shared dialog: focus trap, Escape, the close button and outside click close it. */
export function Dialog({
  open,
  title,
  onClose,
  children,
  footer,
  wide = false,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
  readonly wide?: boolean;
}) {
  return (
    <UiDialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogPopup className={cn(wide ? "max-w-2xl" : "max-w-md")}>
        <DialogHeader>
          <DialogTitle className="pe-8 text-[length:var(--orbit-text-reading)]">{title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>{children}</DialogPanel>
        {footer ? <DialogFooter>{footer}</DialogFooter> : null}
      </DialogPopup>
    </UiDialog>
  );
}
