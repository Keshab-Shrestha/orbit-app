import type { CSSProperties } from "react";

import { GROUP_COLORS } from "./mapGroups";

/** Tells what the colours of the map and the orb stand for. */
export function GroupKey({ names }: { readonly names: ReadonlyArray<string> }) {
  if (!names.length) return <span>Same color: closely linked</span>;
  if (names.length === 1) return null;
  return names.map((name, index) => (
    <span key={index} className="flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className="size-2 rounded-full bg-[var(--group-light)] dark:bg-[var(--group-dark)]"
        style={
          {
            "--group-light": GROUP_COLORS.light[index],
            "--group-dark": GROUP_COLORS.dark[index],
          } as CSSProperties
        }
      />
      {name}
    </span>
  ));
}
