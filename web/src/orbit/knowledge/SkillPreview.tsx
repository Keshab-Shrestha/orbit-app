import {useRef} from "react";
import {macDesktop} from "../../lib/macDefaults";
import {useConfirmedAction} from "../voice/useConfirmedShortcut";
import type { HubSkill } from "../api";
import { Mono } from "../ui";
import { Button } from "../../components/ui/button";
import { Dialog } from "./Dialog";
import { FlagList } from "./HubCard";
import { hubState } from "./hubModel";
import { Markdown } from "./Markdown";

/** The full SKILL.md of a hub skill, with its review flags, before the owner approves or rejects. */
export function SkillPreview({
  skill,
  busy,
  limitReached,
  onApprove,
  onReject,
  onClose,
}: {
  readonly skill: HubSkill | null;
  readonly busy: boolean;
  readonly limitReached: boolean;
  readonly onApprove: (skill: HubSkill) => void;
  readonly onReject: (skill: HubSkill) => void;
  readonly onClose: () => void;
}) {
  const panel=useRef<HTMLDivElement>(null);
  useConfirmedAction("hub.approve",["approve skill install"],macDesktop&&skill&&!skill.installed&&!busy&&!limitReached?{
    within:panel,revision:JSON.stringify(skill),preview:"Install "+skill.name+"? Review "+skill.flags.length+" flags before approving.",confirm:"skill install",
    execute:()=>{onApprove(skill);return "Installation requested. Check the result in Skills.";},
  }:null);
  const state = skill ? hubState(skill) : "available";
  return (
    <Dialog
      wide
      open={skill !== null}
      title={skill ? `${skill.name} (SKILL.md)` : "Skill"}
      onClose={onClose}
      footer={
        skill && state !== "installed" ? (
          <>
            <Button size="orbit" variant="outline" onClick={onClose}>Close</Button>
            <Button size="orbit" variant="outline" disabled={busy} onClick={() => onReject(skill)}>
              Reject
            </Button>
            <Button size="orbit"
              variant="default"
              disabled={busy || limitReached}
              onClick={() => onApprove(skill)}
            >
              Approve install
            </Button>
          </>
        ) : (
          <Button size="orbit" variant="outline" onClick={onClose}>Close</Button>
        )
      }
    >
      {skill ? (
        <div ref={panel} className="flex flex-col gap-4">
          <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
            by {skill.author} · <Mono>{`v${skill.version}`}</Mono>
          </p>
          {skill.flags.length > 0 ? (
            <div className="rounded-[var(--orbit-radius-md)] border border-[var(--orbit-warn)] px-3 py-2">
              <p className="mb-1 text-[length:var(--orbit-text-caption)] font-semibold">
                Review before you approve
              </p>
              <FlagList flags={skill.flags} />
            </div>
          ) : (
            <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
              No review flags.
            </p>
          )}
          {limitReached && state !== "installed" ? (
            <p role="alert" className="text-[length:var(--orbit-text-body)] text-[var(--orbit-warn)]">
              The hub is full. Uninstall a skill to approve this one.
            </p>
          ) : null}
          <div className="rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] p-3">
            <Markdown source={skill.preview} />
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
