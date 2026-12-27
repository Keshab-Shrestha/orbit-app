import type { ReactNode } from "react";

import "../orbit.css";

export interface KeyValueProps {
  readonly items: ReadonlyArray<{ readonly key: string; readonly value: ReactNode }>;
}

/** A definition list: caption on the left, value on the right. */
export function KeyValue({ items }: KeyValueProps) {
  return (
    <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 text-ui">
      {items.map((item) => (
        <div key={item.key} className="contents">
          <dt className="break-words text-ui-sm text-muted-foreground">
            {item.key}
          </dt>
          <dd className="min-w-0 break-words text-[var(--orbit-fg)]">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
