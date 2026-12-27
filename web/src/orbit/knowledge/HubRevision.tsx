import { useEffect, useRef, useState } from "react";
import { useOrbitApi, type HubSkill } from "../api";
import { Dialog } from "./Dialog";
import { DiffView } from "../helpers/ImprovementsSection";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { Button } from "../../components/ui/button";

export function HubRevision({
  skill,
  restore,
  close,
}: {
  skill: HubSkill;
  restore: boolean;
  close: (saved: boolean) => void;
}) {
  const { hub } = useOrbitApi();
  const panel = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const [snapshot, setSnapshot] = useState<[string, string, string]>();
  const [message, setMessage] = useState("Loading comparison…");
  const [busy, setBusy] = useState(false);
  const title = (restore ? "Restore " : "Update ") + skill.name;
  useEffect(() => {
    let live = true;
    if (!hub.revision) {
      setMessage("Review unavailable.");
      return;
    }
    void hub.revision(skill.id, restore).then(
      (value) => {
        if (!live) return;
        setSnapshot(value);
        setMessage(
          value[1] === value[2]
            ? "Already current."
            : "Only SKILL.md will change. The current version becomes the previous backup.",
        );
      },
      () => {
        if (live)
          setMessage("No matching version available. Check the source, backup and local edits.");
      },
    );
    return () => {
      live = false;
    };
  }, [hub, skill.id, restore]);
  const ready = snapshot && snapshot[1] !== snapshot[2] && !busy;
  async function apply() {
    if (!ready || lock.current || !hub.revision) return "Review the version first.";
    lock.current = true;
    setBusy(true);
    return (async () => {
      try {
        await hub.revision!(skill.id, restore, snapshot);
        close(true);
        return "Skill saved.";
      } catch {
        const failure = "Could not verify or save this version. Reopen the comparison.";
        setSnapshot(undefined);
        setMessage(failure);
        return failure;
      }
    })().finally(() => {
      lock.current = false;
      setBusy(false);
    });
  }
  useConfirmedAction(
    "hub.version",
    ["apply skill version"],
    ready
      ? {
          within: panel,
          revision: JSON.stringify([skill.id, restore, snapshot]),
          preview: title + " from " + snapshot[0] + "?",
          confirm: "skill version",
          execute: apply,
        }
      : null,
  );
  return (
    <Dialog
      wide
      open
      title={title}
      onClose={() => {
        if (!busy) close(false);
      }}
      footer={
        <>
          <Button variant="outline" disabled={busy} onClick={() => close(false)}>
            Cancel
          </Button>
          <Button disabled={!ready} onClick={() => void apply()}>
            {restore ? "Restore" : "Update"}
          </Button>
        </>
      }
    >
      <div ref={panel}>
        <p role="status">{message}</p>
        {snapshot && (
          <>
            <p>{snapshot[0]}</p>
            <DiffView oldText={snapshot[1]} newText={snapshot[2]} />
          </>
        )}
      </div>
    </Dialog>
  );
}
