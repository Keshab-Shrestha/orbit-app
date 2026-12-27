import type { LinkedPrompt } from "@orbit/shared/promptLinks";

import { create } from "zustand";
import { macDesktop } from "../../lib/macDefaults";
import { type ComposerThreadTarget, useComposerDraftStore } from "~/composerDraftStore";

import { toastManager } from "../ui/toast";

export const linkedDrafts = create<ReadonlySet<string>>(() => new Set());
export const linkedDraftKey = (target: ComposerThreadTarget) =>
  typeof target === "string" ? target : JSON.stringify([target.environmentId, target.threadId]);

export function dismissLinkedDraft(key: string) {
  const drafts = new Set(linkedDrafts.getState());
  drafts.delete(key);
  linkedDrafts.setState(drafts, true);
}

export function warnAboutHiddenCharacters(prompt: LinkedPrompt): void {
  if (prompt.hiddenCharacters === 0) return;
  toastManager.add({
    type: "warning",
    title: "This prompt had hidden characters, it may be malicious",
    description: `Orbit removed ${prompt.hiddenCharacters} hidden character${prompt.hiddenCharacters === 1 ? "" : "s"}. Read the prompt before you send it.`,
    timeout: 0,
  });
}

export function placeLinkedPrompt(
  target: ComposerThreadTarget,
  prompt: LinkedPrompt,
  notes: ReadonlyArray<string> = [],
): void {
  warnAboutHiddenCharacters(prompt);
  const place = () => {
    useComposerDraftStore.getState().setPrompt(target, prompt.text);
    if (macDesktop) {
      linkedDrafts.setState(new Set(linkedDrafts.getState()).add(linkedDraftKey(target)), true);
      if (!notes.length) return;
    }
    toastManager.add({
      type: "info",
      title: "Prompt added from a link",
      description: ["Read it before you send.", ...notes].join(" "),
    });
  };
  const existing = useComposerDraftStore.getState().getComposerDraft(target)?.prompt ?? "";
  if (existing.trim().length === 0 || existing === prompt.text) {
    place();
    return;
  }
  const id = toastManager.add({
    type: "info",
    title: "Linked prompt ready",
    description: "This thread already has a draft. Replace it with the linked prompt?",
    timeout: 0,
    actionProps: {
      children: "Replace draft",
      onClick: () => {
        toastManager.close(id);
        place();
      },
    },
  });
}
