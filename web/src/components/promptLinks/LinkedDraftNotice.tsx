import { useEffect } from "react";
import { type ComposerThreadTarget, useComposerDraftStore } from "~/composerDraftStore";
import { dismissLinkedDraft, linkedDraftKey, linkedDrafts as useLinkedDrafts } from "./linkedPrompt";

export function LinkedDraftNotice({ target }: { target: ComposerThreadTarget }) {
  const key = linkedDraftKey(target);
  const linked = useLinkedDrafts(drafts => drafts.has(key));
  const hasText = useComposerDraftStore(store => Boolean(store.getComposerDraft(target)?.prompt));
  useEffect(() => {
    if (linked && !hasText) dismissLinkedDraft(key);
  }, [linked, hasText, key]);
  if (!linked || !hasText) return null;
  return (
    <div role="status" className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2 text-xs">
      <span>Prompt from a link · Review before sending</span>
      <button type="button" className="underline" onClick={() => dismissLinkedDraft(key)}>Dismiss</button>
    </div>
  );
}
