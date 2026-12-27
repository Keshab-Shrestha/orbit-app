import { RAISED_CARD_CLASS_NAME } from "../../synara/surfaceStyles";
import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";
import "../orbit.css";

/** Elevated surface card with hairline border, subtle rim highlight and smooth hover lift when `interactive`. */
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
        "p-3.5 sm:p-4",
        interactive &&
          "transition-colors hover:bg-card",
        className,
      )}
      {...props}
    />
  );
}
