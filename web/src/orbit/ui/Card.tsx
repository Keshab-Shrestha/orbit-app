import { RAISED_CARD_CLASS_NAME } from "../../synara/surfaceStyles";
import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";
import "../orbit.css";

/** A flat box with a hairline border. `interactive` tints it on hover. */
export function Card({
  className,
  interactive = false,
  ...props
}: ComponentProps<"div"> & { readonly interactive?: boolean }) {
  return (
    <div
      data-slot="orbit-card"
      className={cn(
        RAISED_CARD_CLASS_NAME,
        "p-4 sm:p-(--box-padding)",
        interactive &&
          "transition-colors hover:border-foreground/20",
        className,
      )}
      {...props}
    />
  );
}
