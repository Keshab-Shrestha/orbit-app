import { useState } from "react";

export type HomeState = "working" | "waiting" | "failed" | "idle";
export type HomeItem = { readonly id: string; readonly name: string; readonly detail: string; readonly state: HomeState };
export type HomeCard = HomeItem & { readonly items: ReadonlyArray<HomeItem> };

const ROWS = 2;
const WORDS = { working: "Working", waiting: "Needs you", failed: "Failed" } as const;
const nameOf = (item: HomeItem) => [item.name, item.state !== "idle" && WORDS[item.state], item.detail].filter(Boolean).join(". ");

function Card({ card, onOpen }: { readonly card: HomeCard; readonly onOpen: (id: string) => void }) {
  const [isLong, setIsLong] = useState(false);
  return (
    <section className="team-card" aria-label={card.name}>
      <button type="button" className="team-head" onClick={() => onOpen(card.id)} aria-label={nameOf(card)}>
        <span className="team-title"><strong>{card.name}</strong><small>{card.detail}</small></span>
      </button>
      {card.items.length > 0 && (
        <ul className="team-rows">
          {(isLong ? card.items : card.items.slice(0, ROWS)).map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => onOpen(item.id)} aria-label={nameOf(item)} title={item.detail}>
                <span><b>{item.name}</b></span>
                {item.state !== "idle" ? <em data-state={item.state}>{WORDS[item.state]}</em> : <small>{item.detail}</small>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {card.items.length > ROWS && <button type="button" className="team-more" aria-expanded={isLong} onClick={() => setIsLong(!isLong)}>{isLong ? "Show less" : card.items.length - ROWS + " more"}</button>}
    </section>
  );
}

export function HomeCards({ cards, onOpen }: { readonly cards: ReadonlyArray<HomeCard>; readonly onOpen: (id: string) => void }) {
  return (
    <div className="home-cards" role="group" aria-label="Today's work">
      <h3>Projects</h3>
      {cards.map((card) => <Card key={card.id} card={card} onOpen={onOpen} />)}
    </div>
  );
}
