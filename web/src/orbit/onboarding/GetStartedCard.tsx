import { useNavigate } from "@tanstack/react-router";
import { CheckIcon } from "lucide-react";
import type { EnvironmentId } from "@orbit/contracts";
import { useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { Button } from "../../components/ui/button";
import { Card } from "../ui";
import { sectionTitleClassName } from "../ui/Section";
import { firstChatStep, progress, type GetStartedItem, type GetStartedTarget } from "./getStarted";

/** The checklist for a new owner. It only draws: the caller decides when it shows and what hiding does. */
export function GetStartedCard({ items, onHide, environmentId = null, startChat }: {
  readonly items: ReadonlyArray<GetStartedItem>;
  readonly onHide: () => void;
  readonly environmentId?: EnvironmentId | null;
  readonly startChat?: (() => Promise<void>) | undefined;
}) {
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);
  const go = (target: GetStartedTarget) => {
    if (target.kind === "first-chat-provider") {
      void navigate({ to: "/settings/providers", search: { firstChat: true, ...(environmentId ? { environmentId } : {}) } });
    } else if (target.kind === "add-project") {
      openCommandPalette({ open: "add-project" });
    } else {
      void navigate({ to: target.to });
    }
  };
  const first = firstChatStep(items);
  if (first) return (
    <section aria-labelledby="get-started-title" data-testid="get-started">
      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 id="get-started-title" className={sectionTitleClassName}>{first.label}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{first.help}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="orbit" variant="ghost" onClick={onHide} aria-label="Hide the Get started checklist">Hide</Button>
          <Button size="orbit" disabled={starting} onClick={() => {
            if (first.id === "chat" && startChat) {
              setStarting(true);
              void startChat().finally(() => setStarting(false));
            } else go(first.target);
          }}>{first.action}</Button>
        </div>
      </Card>
    </section>
  );
  return (
    <section aria-labelledby="get-started-title" data-testid="get-started">
      <Card className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-baseline gap-3">
            <h2 id="get-started-title" className={sectionTitleClassName}>
              Get started
            </h2>
            <span className="text-[length:var(--orbit-text-caption)] tabular-nums text-[var(--orbit-fg-2)]" data-testid="get-started-progress">
              {progress(items)} done
            </span>
          </div>
          <Button size="orbit" variant="ghost" onClick={onHide} aria-label="Hide the Get started checklist">
            Hide
          </Button>
        </div>
        <div aria-hidden="true" className="flex h-1 gap-1 overflow-hidden rounded-full">
          {items.map((item) => <span key={item.id} className={item.done ? "flex-1 rounded-full bg-[var(--orbit-success)]" : "flex-1 rounded-full bg-muted"} />)}
        </div>
        <ul className="m-0 grid list-none gap-1 p-0 min-[800px]:grid-cols-2">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border/55 bg-background/55 px-2.5 py-2"
            >
              <span
                aria-hidden="true"
                className={
                  item.done
                    ? "flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--orbit-success-soft)] text-[var(--orbit-success)]"
                    : "size-5 shrink-0 rounded-full border border-[var(--orbit-border)]"
                }
              >
                {item.done ? <CheckIcon className="size-3" /> : null}
              </span>
              <div className="flex min-w-0 flex-1 flex-col">
                <span
                  className={
                    item.done
                      ? "text-[length:var(--orbit-text-reading)] font-medium text-[var(--orbit-fg-2)] line-through"
                      : "text-[length:var(--orbit-text-reading)] font-medium text-[var(--orbit-fg)]"
                  }
                >
                  {item.label}
                  {item.done ? <span className="sr-only"> (done)</span> : null}
                </span>
                <span className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">{item.help}</span>
              </div>
              {item.done ? null : (
                <Button size="orbit" variant="default" onClick={() => go(item.target)} aria-label={`${item.action}: ${item.label}`}>
                  {item.action}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

/** The small link that brings a hidden checklist back. */
export function GetStartedRestore({ onRestore }: { readonly onRestore: () => void }) {
  return (
    <button
      type="button"
      onClick={onRestore}
      className="self-start rounded-sm text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      Show the Get started checklist
    </button>
  );
}
