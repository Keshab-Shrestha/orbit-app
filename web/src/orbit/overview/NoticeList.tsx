import type { Notice } from "../api";
import { ErrorLine, useAction } from "./controls";
import { Button } from "../../components/ui/button";

function NoticeRow({ notice, onDismiss }: { readonly notice: Notice; readonly onDismiss: (id: string) => Promise<unknown> }) {
  const action = useAction();
  return (
    <li
      className="flex flex-col gap-1.5 border-t border-[var(--orbit-border-subtle)] py-3 first:border-t-0 first:pt-0 last:pb-0"
      data-testid="notice"
    >
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="mt-2 size-2 shrink-0 rounded-full bg-[var(--orbit-warn)]" />
        <div className="min-w-0 flex-1">
          <p className="break-words text-[length:var(--orbit-text-reading)] font-medium text-[var(--orbit-fg)]">
            {notice.text}
          </p>
          <p className="mt-0.5 break-words text-[length:var(--orbit-text-caption)] tabular-nums text-[var(--orbit-fg-2)]">
            {notice.numbers}
          </p>
          <p className="mt-1 break-words text-[length:var(--orbit-text-caption)] leading-relaxed text-[var(--orbit-fg-2)]">
            {notice.suggestedFix}
          </p>
        </div>
        <Button size="orbit" variant="outline" disabled={action.busy} onClick={() => void action.run(() => onDismiss(notice.id))}>
          Dismiss
        </Button>
      </div>
      <ErrorLine>{action.error}</ErrorLine>
    </li>
  );
}

/** Real conditions of your data. A notice you dismiss stays away until its condition changes. */
export function NoticeList({ notices, onDismiss }: { readonly notices: ReadonlyArray<Notice>; readonly onDismiss: (id: string) => Promise<unknown> }) {
  return (
    <ul className="m-0 flex list-none flex-col p-0" data-testid="notices">
      {notices.map((notice) => (
        <NoticeRow key={notice.id} notice={notice} onDismiss={onDismiss} />
      ))}
    </ul>
  );
}
