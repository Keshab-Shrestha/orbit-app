import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { StationArt } from "../orbit/bots/StationArt";
import { Craft } from "./Craft";
import { crewOf, splitSides, type SkyItem, type SkySystem } from "./skyLayout";
import { useSkyAnchor } from "./skyPlace";

type Props = {
  systems: ReadonlyArray<SkySystem>;
  label: string;
  /** Text under the large planet. */
  center: string;
  /** Rows on a card before “more”. */
  maxRows: number;
  /** The words for the states. Bots have their own. */
  words?: Words;
  onOpen: (id: string) => void;
};

type Words = Readonly<Record<Exclude<SkyItem["state"], "idle">, string>>;
const CHAT_WORDS: Words = { working: "Working", waiting: "Needs you", failed: "Failed" };
/** The line leaves a card at the middle of its station. */
const DOCK = 38;
const PLANET_GAP = 14;
const nameOf = (item: Omit<SkyItem, "craft">, words: Words) => [item.name, item.state !== "idle" && words[item.state], item.detail].filter(Boolean).join(". ");

/** Points the line of each card at the planet. The planet scrolls with the cards, so only a new size changes a line. */
function pointLines(view: HTMLElement, planet: HTMLElement, radius: number): void {
  const center = planet.getBoundingClientRect();
  const x = center.left + center.width / 2;
  const y = center.top + center.height / 2;
  for (const card of view.querySelectorAll<HTMLElement>(".team-card")) {
    const box = card.getBoundingClientRect();
    const dx = x - (box.right < x ? box.right : box.left);
    const dy = y - (box.top + DOCK);
    card.style.setProperty("--far", Math.max(0, Math.hypot(dx, dy) - radius - PLANET_GAP) + "px");
    card.style.setProperty("--turn", Math.atan2(dy, dx) + "rad");
  }
}

function TeamCard({ system, maxRows, words, onOpen }: { readonly system: SkySystem; readonly maxRows: number; readonly words: Words; readonly onOpen: (id: string) => void }) {
  const [isLong, setIsLong] = useState(false);
  const { rows, parked } = crewOf(system);
  const shown = isLong ? rows : rows.slice(0, maxRows);
  const isBusy = system.state === "working" || system.items.some((item) => item.state === "working");
  const head = (
    <>
      {system.craft === "station" ? <StationArt size={76} /> : system.craft && <Craft kind={system.craft} size={system.craft === "base" ? 76 : 48} name={system.name} state={isBusy && system.state === "idle" ? "working" : system.state} />}
      <span className="team-title"><strong>{system.name}</strong><small>{system.detail}</small></span>
      {system.state !== "idle" && <em data-state={system.state}>{words[system.state]}</em>}
    </>
  );
  return (
    <section className="team-card" aria-label={system.name} style={{ "--hue": system.hue } as CSSProperties}>
      <i className="sky-line" aria-hidden>{isBusy && <b />}</i>
      {system.id ? <button type="button" className="team-head" onClick={() => onOpen(system.id)} aria-label={nameOf(system, words)}>{head}</button> : <div className="team-head">{head}</div>}
      {shown.length > 0 && (
        <ul className="team-rows">
          {shown.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => onOpen(item.id)} aria-label={nameOf(item, words)} title={item.detail}>
                {item.craft && <Craft kind={item.craft} size={30} state={item.state} {...(item.hue === undefined ? {} : { hue: item.hue })} />}
                <span><b>{item.name}</b>{item.craft && <small>{item.detail}</small>}</span>
                {item.state !== "idle" ? <em data-state={item.state}>{words[item.state]}</em> : !item.craft && <small>{item.detail}</small>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {rows.length > maxRows && <button type="button" className="team-more" aria-expanded={isLong} onClick={() => setIsLong(!isLong)}>{isLong ? "Show less" : rows.length - maxRows + " more"}</button>}
      {parked.length > 0 && (
        <ul className="team-parked" aria-label="Free">
          {parked.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => onOpen(item.id)} aria-label={nameOf(item, words)} title={item.name + " · " + item.detail}>
                <Craft kind={item.craft ?? "rocket"} size={30} />
                <span>{item.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The large planet in the middle, with the team cards docked on both sides of it. All motion is CSS. */
export function SkyView({ systems, label, center, maxRows, words = CHAT_WORDS, onOpen }: Props) {
  const view = useRef<HTMLDivElement>(null);
  const planet = useRef<HTMLDivElement>(null);
  const [radius, setRadius] = useState(96);
  useSkyAnchor(planet, radius);
  useLayoutEffect(() => {
    const stage = view.current;
    const middle = planet.current;
    if (!stage || !middle) return;
    const measure = () => {
      const next = Math.round(middle.clientWidth / 2);
      setRadius(next);
      pointLines(stage, middle, next);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    observer.observe(middle);
    for (const card of stage.querySelectorAll(".team-card")) observer.observe(card);
    measure();
    return () => observer.disconnect();
  }, [systems]);
  return (
    <div className="sky-frame">
      <div ref={view} className="sky-view" role="group" aria-label={label}>
        <div className="sky-middle"><div ref={planet} aria-hidden /><p>{center}</p></div>
        {splitSides(systems, maxRows).map((side, index) => (
          <div key={index} className="sky-side" data-side={index === 0 ? "left" : "right"}>
            {side.map((system) => <TeamCard key={system.id} system={system} maxRows={maxRows} words={words} onOpen={onOpen} />)}
          </div>
        ))}
      </div>
    </div>
  );
}
