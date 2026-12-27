import type { ComponentProps, ReactNode } from "react";

import { Button } from "../../components/ui/button";
import "../orbit.css";

export interface IconButtonProps
  extends Omit<ComponentProps<typeof Button>, "aria-label" | "children" | "size" | "variant"> {
  /** Required. An icon-only button needs a name for screen readers. It is also the tooltip. */
  readonly label: string;
  readonly children: ReactNode;
}

/** The upstream Button in Orbit icon density (28 px, ghost). It holds one icon. */
export function IconButton({ label, children, ...props }: IconButtonProps) {
  return (
    <Button size="orbit-icon" variant="ghost" aria-label={label} title={label} {...props}>
      {children}
    </Button>
  );
}
