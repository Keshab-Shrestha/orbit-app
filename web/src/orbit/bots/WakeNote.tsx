import type { MessageId } from "@orbit/contracts";

const WAKE = "bot-wake:";
/** True for the message that Orbit wrote to wake a bot. */
export const isWakeMessage = (messageId: MessageId): boolean => messageId.startsWith(WAKE);

const LINK = /(https:\/\/\S+)/u;

/** Why Orbit woke the bot. The bot also gets instructions, which the owner does not need. */
export function WakeNote({ text }: { readonly text: string }) {
  const lines = text.split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2));
  return (
    <section className="wake-note" aria-label="Why Orbit woke the bot">
      <h3>Orbit woke the bot</h3>
      <ul>{lines.map((line) => (
        <li key={line}>{line.split(LINK).map((part, index) =>
          index % 2 === 1 ? <a key={index} href={part} target="_blank" rel="noreferrer">Open on GitHub</a> : part)}</li>
      ))}</ul>
    </section>
  );
}
