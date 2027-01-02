import type { CSSProperties } from "react";

import "./bots.css";

export interface Segment<Key extends string> {
  readonly key: Key;
  readonly label: string;
  readonly title?: string;
  readonly disabled?: boolean;
}

/** Two or more choices in one control. The marker slides to the picked one. `isPages` is for the parts of a page. */
export function Segments<Key extends string>({ label, items, value, onChange, isPages = false }: {
  readonly label: string;
  readonly items: ReadonlyArray<Segment<Key>>;
  readonly value: Key;
  readonly onChange: (key: Key) => void;
  readonly isPages?: boolean;
}) {
  const at = Math.max(0, items.findIndex((item) => item.key === value));
  return (
    <div role="group" aria-label={label} className="segments" style={{ "--count": items.length, "--at": at } as CSSProperties}>
      {items.map((item) => (
        <button key={item.key} type="button" title={item.title} disabled={item.disabled}
          {...(isPages ? { "aria-current": item.key === value ? "page" as const : undefined } : { "aria-pressed": item.key === value })}
          onClick={() => onChange(item.key)}>{item.label}</button>
      ))}
    </div>
  );
}
