import { useSyncExternalStore } from "react";
import type { FileSaveTarget } from "~/components/files/fileSaveSessions";

/** Edits in Workspace that the owner did not save. `base` is the file as it was at the first edit. */
export interface FileDraft {
  readonly base: string | null;
  readonly text: string;
}
type Drafts = Readonly<Record<string, FileDraft>>;

const STORE = "orbit.workspace.drafts.v1";
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let drafts: Drafts = restore();
/** Edits that the owner saved, but the disk did not confirm. After a restart they are drafts again. */
let sent: Drafts = {};

function restore(): Drafts {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORE) ?? "{}");
    return Object.fromEntries(
      Object.entries(saved as Drafts).filter(
        ([, draft]) => typeof draft?.text === "string" && (draft.base === null || typeof draft.base === "string"),
      ),
    );
  } catch {
    return {};
  }
}

// ponytail: one record for all drafts. Drafts too large for localStorage stay in memory until Orbit closes.
function store() {
  clearTimeout(timer);
  try {
    const kept = { ...sent, ...drafts };
    if (Object.keys(kept).length) localStorage.setItem(STORE, JSON.stringify(kept));
    else localStorage.removeItem(STORE);
  } catch (error) {
    console.warn("Workspace drafts stay in memory only.", error);
  }
}
if (typeof window !== "undefined") window.addEventListener("pagehide", store);

const keyOf = ({ environmentId, cwd, relativePath }: FileSaveTarget) =>
  JSON.stringify([environmentId, cwd, relativePath]);

/** Keeps the edit until it is saved. `null`, or the text of the file itself, removes it. */
export function setFileDraft(target: FileSaveTarget, draft: FileDraft | null): void {
  const { [keyOf(target)]: _old, ...others } = drafts;
  drafts = draft && draft.text !== draft.base ? { ...others, [keyOf(target)]: draft } : others;
  for (const listener of listeners) listener();
  clearTimeout(timer);
  timer = setTimeout(store, 400);
}

/** The save started. The edit stays in the store until `confirmFileDraft`. */
export function sendFileDraft(target: FileSaveTarget): void {
  const draft = drafts[keyOf(target)];
  if (draft) sent = { ...sent, [keyOf(target)]: draft };
  setFileDraft(target, null);
}

/** The disk has the saved text. */
export function confirmFileDraft(target: FileSaveTarget): void {
  if (!sent[keyOf(target)]) return;
  const { [keyOf(target)]: _written, ...others } = sent;
  sent = others;
  store();
}

export const getFileDraft = (target: FileSaveTarget): FileDraft | undefined => drafts[keyOf(target)];

/** The files of a folder that have an edit. Workspace opens them again after a restart. */
export function draftFiles(environmentId: string, cwd: string): string[] {
  return Object.keys(drafts).flatMap((key) => {
    const [machine, folder, file] = JSON.parse(key) as string[];
    return machine === environmentId && folder === cwd && file ? [file] : [];
  });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Gives the drafts, and renders again when one changes. */
export function useFileDrafts(): (target: FileSaveTarget) => FileDraft | undefined {
  const current = useSyncExternalStore(subscribe, () => drafts);
  return (target) => current[keyOf(target)];
}
