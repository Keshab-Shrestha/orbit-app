import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import "./deck.css";

/** One decision at a time. The cards behind it show how many are left. */
export function DecisionDeck<T extends { readonly id: string }>({ items, children, onList }: {
  readonly items: ReadonlyArray<T>;
  readonly children: (item: T) => ReactNode;
  readonly onList: () => void;
}) {
  const [position, setPosition] = useState(0);
  const index = Math.min(position, items.length - 1);
  const item = items[index];
  if (!item) return null;
  const step = (by: number) => setPosition((index + by + items.length) % items.length);
  return (
    <section
      className="deck"
      aria-label="Decisions"
      onKeyDown={(event) => {
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
        if (event.key === "ArrowRight") step(1);
        if (event.key === "ArrowLeft") step(-1);
      }}
    >
      <p className="deck-count" aria-live="polite"><b>{index + 1}</b> of {items.length}</p>
      <div className="deck-stack" data-left={Math.min(2, items.length - 1)}>
        <div key={item.id} className="deck-card">{children(item)}</div>
      </div>
      <div className="deck-steps">
        <button type="button" className="bt-action" onClick={() => step(-1)} disabled={items.length < 2}><ChevronLeft size={14} aria-hidden />Back</button>
        <button type="button" className="bt-action" onClick={() => step(1)} disabled={items.length < 2}>Next<ChevronRight size={14} aria-hidden /></button>
        <button type="button" className="bt-action" onClick={onList}>Show all</button>
      </div>
    </section>
  );
}
