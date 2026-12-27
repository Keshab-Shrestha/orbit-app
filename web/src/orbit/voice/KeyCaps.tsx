import { Kbd, KbdGroup } from "../../components/ui/kbd";
import { cn } from "../../lib/utils";
import { parseChord, tokenLabel } from "./chords";

/** Key caps for a list of chord words (`["rightOpt", "rightCmd"]`). `lit` turns them on while the keys are held. */
export function KeyCaps(props: { readonly keys: readonly string[]; readonly lit?: boolean }) {
  return (
    <KbdGroup className="flex-wrap">
      {props.keys.map((key) => (
        <Kbd
          key={key}
          variant="outline"
          data-lit={props.lit ? "" : undefined}
          className={cn("transition-colors", props.lit && "border-primary bg-primary/15 text-foreground")}
        >
          {tokenLabel(key)}
        </Kbd>
      ))}
    </KbdGroup>
  );
}

/** A live tap counter: the key cap and "× 2". The count 0 shows only the cap. */
export function TapCounter(props: { readonly token: string; readonly count: number }) {
  return (
    <span className="flex items-center gap-1.5">
      <KeyCaps keys={[props.token]} lit />
      <span className="font-medium text-sm tabular-nums">{props.count > 0 ? `× ${props.count}` : null}</span>
    </span>
  );
}

/** The key caps of a whole chord string. A tap shows as `Option × 3` or `Option × 3 (hold)`. */
export function ChordCaps(props: { readonly chord: string; readonly lit?: boolean }) {
  const lit = props.lit === undefined ? {} : { lit: props.lit };
  const parsed = parseChord(props.chord);
  if (parsed.ok && parsed.chord.isTap) {
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        <KeyCaps keys={[parsed.chord.tokens[0]!.name]} {...lit} />
        <span className="text-sm">
          × {parsed.chord.tapCount}
          {parsed.chord.holdAfterTap ? " (hold)" : ""}
        </span>
      </span>
    );
  }
  return <KeyCaps keys={props.chord.split("+")} {...lit} />;
}
