import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { layoutSky, MAX_MOONS, type SkySystem } from "./skyLayout";
import { useSkyAnchor } from "./skyPlace";

type Props = {
  systems: ReadonlyArray<SkySystem>;
  label: string;
  /** Text under the large planet. */
  center: string;
  onOpen: (id: string) => void;
};

const HUES = [158, 42, 268, 205, 330, 18, 95, 240];
const vars = (values: Record<string, string | number>) => values as CSSProperties;

/** The large planet in the middle, with small planets and their moons around it. All motion is CSS. */
export function SkyView({ systems, label, center, onOpen }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 1000, height: 700 });
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  const { placed, planet, orbits, scale } = useMemo(
    () => layoutSky(systems, size.width, size.height),
    [systems, size.width, size.height],
  );
  useSkyAnchor(stage, planet);
  return (
    <div ref={stage} className="sky-view" role="group" aria-label={label} style={vars({ "--k": scale })}>
      {orbits.map(({ rx, ry }) => (
        <div key={rx} className="sky-orbit" aria-hidden style={{ width: rx * 2, height: ry * 2 }} />
      ))}
      <p className="sky-center" style={{ translate: `-50% ${planet + 14}px` }}>{center}</p>
      {placed.map(({ system, x, y, reach, moons }, index) => {
        const distance = Math.hypot(x, y);
        const isTurning = system.state === "working" || system.items.some((item) => item.state === "working");
        const hidden = system.items.length - MAX_MOONS;
        return (
          <section
            key={system.id}
            className="sky-system"
            aria-label={system.name}
            data-turning={isTurning || undefined}
            data-long={system.items.some((item) => item.name.length > 16) || undefined}
            style={vars({ translate: `${x}px ${y}px`, "--hue": system.hue ?? HUES[index % HUES.length]!, "--reach": reach + "px" })}
          >
            <i
              className="sky-line sky-tether"
              aria-hidden
              style={vars({ width: Math.max(0, distance - planet - 26) + "px", rotate: Math.atan2(-y, -x) + "rad" })}
            >
              {isTurning && <b style={vars({ "--far": Math.max(0, distance - planet - 26) + "px" })} />}
            </i>
            <div className="sky-moons">
              {moons.map(({ item, x: mx, y: my, angle }) => (
                <div key={item.id} className="sky-moon">
                  <i className="sky-line" aria-hidden style={vars({ width: reach + "px", rotate: angle + "rad" })}>
                    {item.state === "working" && <b style={vars({ "--far": reach + "px" })} />}
                  </i>
                  <div className="sky-spot" style={{ translate: `${mx}px ${my}px` }}>
                    <button type="button" data-state={item.state} onClick={() => onOpen(item.id)} aria-label={`${item.name}. ${item.detail}`}>
                      <span className="sky-ball" aria-hidden />
                      <span className="sky-name">{item.name}</span>
                      <span className="sky-detail">{item.detail}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <button type="button" className="sky-sun" data-state={system.state} onClick={() => onOpen(system.id)} aria-label={`${system.name}. ${system.detail}`}>
              <span className="sky-ball" aria-hidden />
              <span className="sky-name">{system.name}</span>
              <span className="sky-detail">{hidden > 0 ? `${system.detail} · ${hidden} more` : system.detail}</span>
            </button>
          </section>
        );
      })}
    </div>
  );
}
