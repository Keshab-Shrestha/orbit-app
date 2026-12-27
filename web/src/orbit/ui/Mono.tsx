import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";
import "../orbit.css";

/** An identifier (model name, path, id, timing) in the mono font. */
export function Mono({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="orbit-mono"
      className={cn(
        "font-[family-name:var(--orbit-font-mono)] text-[length:var(--orbit-text-caption)] tabular-nums text-[var(--orbit-fg-2)]",
        className,
      )}
      {...props}
    />
  );
}
