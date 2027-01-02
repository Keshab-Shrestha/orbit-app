import { useState } from "react";

import { partState, type BotPart } from "./useBots";
import "./bots.css";

/** One step for each part of a job. The words next to it say the same, so a screen reader skips it. */
export const JobBar = ({ parts }: { readonly parts: ReadonlyArray<BotPart> }) => (
  <span className="job-bar" aria-hidden>{parts.map((part, index) => <i key={index} data-state={partState(part)} />)}</span>
);

/** A number that moves a little when it changes. It stands still when the page opens. */
export function Count({ value }: { readonly value: number }) {
  const [start] = useState(value);
  return <b key={value} className="count" data-changed={value !== start || undefined}>{value}</b>;
}
