import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";
import "../orbit.css";

/** A small rounded label with a subtle inset fill and hairline. Use for a label or a filter value. */
export function Chip({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="orbit-chip"
      className={cn(
        "inline-flex w-fit items-center rounded-full bg-foreground/2 px-2 py-0.5 text-ui-xs font-medium text-muted-foreground ring-1 ring-inset ring-border",
        className,
      )}
      {...props}
    />
  );
}
