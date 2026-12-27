import type { EnvironmentId, ScopedThreadRef } from "@orbit/contracts";
import type { DragEvent } from "react";
import { macDesktop } from "../../lib/macDefaults";
import { composerMentionFromTreePath } from "./composerMentionDrag";
import { THREAD_CONTEXT_DROP_EVENT } from "./threadContextDrag";
import { toastManager } from "../ui/toast";

type Reference =
  | { kind: "thread"; ref: ScopedThreadRef }
  | { kind: "file"; path: string; environmentId: EnvironmentId }
  | { kind: "selection"; environmentId:EnvironmentId;path:string;text:string }
  | { kind: "link"; url: string };
const tag = "application/x-orbit-chat-reference";
let current: Reference | null = null;
export function referenceProps(ref: Reference | null) {
  if (!macDesktop || !ref) return {};
  return {
    draggable: true,
    onDragStart: (event: DragEvent) => {
      if (event.defaultPrevented) return;
      current = ref;
      event.dataTransfer.setData(tag, "reference");
      event.dataTransfer.effectAllowed = "copy";
      if (ref.kind === "link") event.dataTransfer.setData("text/plain", ref.url);
      event.stopPropagation();
    },
    onDragEnd: () => {
      current = null;
    },
  };
}
export function threadReference(ref: ScopedThreadRef | null) {
  return referenceProps(ref ? { kind: "thread", ref } : null);
}
export function takeReference(
  e: DragEvent<HTMLFormElement>,
  env: EnvironmentId,
  enabled: boolean,
  insert: (text: string) => boolean,
) {
  if (!macDesktop || !current || !e.dataTransfer.types.includes(tag)) return false;
  e.preventDefault();
  e.stopPropagation();
  e.dataTransfer.dropEffect = enabled ? "copy" : "none";
  const form = e.currentTarget;
  if (e.type !== "drop") {
    if (enabled) form.dataset.orbitDrop = "true";
    return true;
  }
  delete form.dataset.orbitDrop;
  const value = current;
  current = null;
  if (!enabled) return true;
  if (value.kind === "thread") {
    form.dispatchEvent(new CustomEvent(THREAD_CONTEXT_DROP_EVENT, { detail: [value.ref] }));
    return true;
  }
  if (value.kind !== "link" && value.environmentId !== env) {
    toastManager.add({ title: "Drop the file into a chat on its own machine." });
    return true;
  }
  const text = value.kind === "selection" ? value.path+"\n"+value.text+"\n" : value.kind === "file" ? composerMentionFromTreePath(value.path) : value.url;
  if (!text || !insert(text + " "))
    toastManager.add({
      title: "Could not add the reference. Try again when the composer is ready.",
    });
  return true;
}
