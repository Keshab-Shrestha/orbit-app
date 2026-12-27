import type { ReactNode } from "react";

import { Mono } from "../ui";
import { parseInline, parseMarkdown, type MdBlock } from "./mdParse";

function Inline({
  text,
  onLink,
}: {
  readonly text: string;
  readonly onLink?: ((title: string) => void) | undefined;
}) {
  return (
    <>
      {parseInline(text).map((part, index) => {
        switch (part.t) {
          case "bold":
            return <strong key={index}>{part.text}</strong>;
          case "code":
            return <Mono key={index}>{part.text}</Mono>;
          case "link":
            return onLink ? (
              <button
                key={index}
                type="button"
                onClick={() => onLink(part.title)}
                className="cursor-pointer rounded-sm text-[var(--orbit-live)] underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]"
              >
                {part.title}
              </button>
            ) : (
              <span key={index} className="text-[var(--orbit-live)]">
                {part.title}
              </span>
            );
          default:
            return <span key={index}>{part.text}</span>;
        }
      })}
    </>
  );
}

function Block({
  block,
  onLink,
}: {
  readonly block: MdBlock;
  readonly onLink?: ((title: string) => void) | undefined;
}): ReactNode {
  switch (block.t) {
    case "meta":
      return (
        <div className="rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] px-3 py-2">
          {block.lines.map((line) => (
            <Mono key={line} className="block">
              {line}
            </Mono>
          ))}
        </div>
      );
    case "h":
      return (
        <p
          role="heading"
          aria-level={block.level + 2}
          className={
            block.level === 1
              ? "text-[length:var(--orbit-text-reading)] font-semibold"
              : "text-[length:var(--orbit-text-body)] font-semibold"
          }
        >
          <Inline text={block.text} onLink={onLink} />
        </p>
      );
    case "ul":
    case "ol": {
      const List = block.t;
      return (
        <List className={`${List === "ul" ? "list-disc" : "list-decimal"} space-y-1 pl-5`}>
          {block.items.map((item, index) => (
            <li key={index} className="break-words">
              <Inline text={item} onLink={onLink} />
            </li>
          ))}
        </List>
      );
    }
    case "code":
      return (
        <pre className="overflow-x-auto rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] p-3 font-[family-name:var(--orbit-font-mono)] text-[length:var(--orbit-text-caption)]">
          {block.text}
        </pre>
      );
    default:
      return (
        <p className="break-words">
          <Inline text={block.text} onLink={onLink} />
        </p>
      );
  }
}

/** Renders Markdown as React nodes. `onLink` makes [[links]] buttons. */
export function Markdown({
  source,
  onLink,
}: {
  readonly source: string;
  readonly onLink?: ((title: string) => void) | undefined;
}) {
  const blocks = parseMarkdown(source);
  return (
    <div className="flex flex-col gap-3 text-[length:var(--orbit-text-body)] leading-5">
      {blocks.map((block, index) => (
        <Block key={index} block={block} onLink={onLink} />
      ))}
    </div>
  );
}
