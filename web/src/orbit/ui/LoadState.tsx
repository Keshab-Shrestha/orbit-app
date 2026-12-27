import { Wave } from "../../motion/OrbitMotion";
import { useStatusLabel } from "../voice/visibleStatus";
import type { ReactNode } from "react";

import "../orbit.css";

/** The one "loading" line of an Orbit page: for example `<LoadState>Loading artifacts…</LoadState>`. */
export function LoadState({ children }: { readonly children: ReactNode }) {
  return (
    <p
      ref={useStatusLabel(typeof children === "string" ? children : "Loading")}
      role="status"
      data-slot="orbit-load-state"
      className="inline-flex items-center gap-2 py-2 text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]"
    >
      <Wave />
      {children}
    </p>
  );
}
