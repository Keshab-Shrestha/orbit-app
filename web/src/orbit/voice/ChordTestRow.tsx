import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { SettingsRow } from "../../components/settings/settingsLayout";
import { parseChord } from "./chords";
import { ChordCaps } from "./KeyCaps";
import type { HoldId, NativeBridge } from "./nativeBridge";

const RELEASED: Readonly<Record<HoldId, boolean>> = { dictate: false, talk: false };
const NO_TURNS: Readonly<Record<HoldId, number>> = { dictate: 0, talk: 0 };

const isTap = (chord: string) => {
  const parsed = parseChord(chord);
  return parsed.ok && parsed.chord.isTap;
};

/**
 * Test mode: lights the key caps of each saved chord while it is held. It reads hold events from the helper,
 * so it needs no microphone and no speech model. While it runs, the voice loop gets no holds (ADR-039).
 */
export function ChordTestRow(props: {
  readonly talk: string;
  readonly dictate: string;
  readonly bridge: Pick<NativeBridge, "listenHolds"> | null;
}) {
  const [on, setOn] = useState(false);
  const [held, setHeld] = useState(RELEASED);
  // A tap chord is a latch: the helper sends down on the Nth tap and up on the next sequence. Count the turns on.
  const [turns, setTurns] = useState(NO_TURNS);
  const { bridge } = props;
  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- listens to hold events only while Test mode is on
  useEffect(() => {
    if (!on || !bridge) return;
    return bridge.listenHolds((id, phase) => {
      setHeld((current) => ({ ...current, [id]: phase === "down" }));
      if (phase === "down") setTurns((current) => ({ ...current, [id]: current[id] + 1 }));
    });
  }, [on, bridge]);
  const toggle = () => {
    setHeld(RELEASED);
    setTurns(NO_TURNS);
    setOn((current) => !current);
  };
  return (
    <SettingsRow
      title="Test"
      description={
        bridge
          ? "Check that Orbit hears your keys. It uses no microphone."
          : "Needs the Orbit app. A browser tab cannot hear global keys."
      }
      control={
        <Button size="sm" variant={on ? "secondary" : "outline"} disabled={!bridge} aria-pressed={on} onClick={toggle}>
          {on ? "Stop test" : "Start test"}
        </Button>
      }
    >
      {on && bridge ? (
        <div className="mt-2 flex flex-col gap-2">
          <p role="status" aria-live="polite" className="text-muted-foreground text-xs">
            Hold your keys, or tap them, to test
          </p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
            {(["talk", "dictate"] as const).map((id) => {
              const chord = props[id];
              return (
                <span key={id} className="flex flex-wrap items-center gap-2">
                  {id === "talk" ? "Talk" : "Dictate"} <ChordCaps chord={chord} lit={held[id]} />
                  {isTap(chord) ? (
                    <span role="status" aria-live="polite" className="text-muted-foreground tabular-nums">
                      {held[id] ? "On" : "Off"}, turned on {turns[id]} {turns[id] === 1 ? "time" : "times"}
                    </span>
                  ) : null}
                </span>
              );
            })}
          </div>
        </div>
      ) : null}
    </SettingsRow>
  );
}
