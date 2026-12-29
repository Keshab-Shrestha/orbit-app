import { ChevronDown } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

/** A small menu of plain buttons. The content stays mounted, so a button can own the panel that it opens. */
export function MoreMenu({ label, name, end, children }: {
  readonly label: ReactNode;
  /** Name for screen readers, when the label is more than a word. */
  readonly name?: string;
  /** Lines the list up with the right edge of the button. */
  readonly end?: boolean;
  readonly children: ReactNode;
}) {
  const box = useRef<HTMLDetailsElement>(null);
  const close = () => {
    if (!box.current?.open) return;
    box.current.querySelector("summary")?.focus();
    box.current.open = false;
  };
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) box.current.open = false;
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  return (
    <details
      ref={box}
      className="more-menu"
      data-end={end || undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !box.current?.open) return;
        event.stopPropagation();
        close();
      }}
    >
      <summary className="bt-action list-none" aria-label={name}>{label}<ChevronDown size={13} aria-hidden /></summary>
      <div
        className="more-menu-list"
        onClick={(event) => {
          // A panel that a button opened is not in this list, and a click in it must not take the focus.
          const target = event.target as Element;
          if (event.currentTarget.contains(target) && target.closest("button, a")) close();
        }}
      >
        {children}
      </div>
    </details>
  );
}
