import { ListChecks } from "lucide-react";
import { useState } from "react";

import type { HubFlag, HubSkill } from "../api";
import { Card, Chip, StatusDot } from "../ui";
import { ConfirmButton } from "./controls";
import { Button } from "../../components/ui/button";
import { Dialog } from "./Dialog";
import { flagWord, HUB_STATE_WORD, hubState } from "./hubModel";

export function FlagList({ flags }: { readonly flags: ReadonlyArray<HubFlag> }) {
  if (flags.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1" aria-label="Review flags">
      {flags.map((flag) => (
        <li key={`${flag.kind}:${flag.text}`}>
          <StatusDot tone="warn" label={`${flagWord(flag.kind)}: ${flag.text}`} />
        </li>
      ))}
    </ul>
  );
}

export interface HubCardProps {
  readonly skill: HubSkill;
  readonly busy: boolean;
  readonly limitReached: boolean;
  readonly onPreview: (skill: HubSkill) => void;
  readonly onApprove: (skill: HubSkill) => void;
  readonly onReject: (skill: HubSkill) => void;
  readonly onUpdate: (skill: HubSkill) => void;
  readonly onUninstall: (skill: HubSkill, force: boolean) => void;
}

/** One hub skill: what it is, its review flags and the actions that fit its state. */
export function HubCard({
  skill,
  busy,
  limitReached,
  onPreview,
  onApprove,
  onReject,
  onUpdate,
  onUninstall,
}: HubCardProps) {
  const state = hubState(skill);
  const [warn, setWarn] = useState(false);
  return (
    <Card className="flex flex-col gap-3" data-hub-state={state}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-[14px] border border-border/60 bg-background text-muted-foreground">
          <ListChecks aria-hidden="true" className="size-5" />
        </span>
        <h3 className="min-w-0 break-words text-ui-lg leading-snug font-semibold">
          {skill.name}
        </h3>
        <Chip className="font-[family-name:var(--orbit-font-mono)] tabular-nums">{`v${skill.version}`}</Chip>
        <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
          by {skill.author}
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-3">
          <StatusDot
            tone={state === "installed" ? "success" : state === "pending" ? "live" : "idle"}
            label={HUB_STATE_WORD[state]}
          />
          {skill.updateAvailable ? <StatusDot tone="warn" label="Update available" /> : null}
          {skill.handEdited ? <Chip>edited by you</Chip> : null}
        </span>
      </div>
      <p className="break-words text-[length:var(--orbit-text-body)] leading-5 text-[var(--orbit-fg-2)]">
        {skill.description}
      </p>
      <FlagList flags={skill.flags} />
      <div className="flex flex-wrap items-center gap-2">
        {state === "pending" ? (
          <>
            <Button size="orbit"
              variant="default"
              disabled={busy || limitReached}
              onClick={() => onApprove(skill)}
            >
              Approve install
            </Button>
            <Button size="orbit" variant="ghost" disabled={busy} onClick={() => onReject(skill)}>
              Reject
            </Button>
          </>
        ) : null}
        <Button
          size="orbit"
          variant={state === "available" ? "default" : "ghost"}
          onClick={() => onPreview(skill)}
          aria-label={`Read ${skill.name}`}
        >
          {state === "available" ? "Read and review" : "Read"}
        </Button>
        {state === "installed" && skill.updateAvailable ? (
          <Button size="orbit" variant="default" disabled={busy} onClick={() => onUpdate(skill)}>
            Update
          </Button>
        ) : null}
        {state === "installed" ? (
          skill.handEdited ? (
            <Button size="orbit" variant="ghost" disabled={busy} onClick={() => setWarn(true)}>
              Uninstall…
            </Button>
          ) : (
            <ConfirmButton
              label="Uninstall"
              variant="ghost"
              confirmLabel="Uninstall it"
              disabled={busy}
              onConfirm={() => onUninstall(skill, false)}
            />
          )
        ) : null}
      </div>
      {limitReached && state !== "installed" ? (
        <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-warn)]">
          The hub is full. Uninstall a skill first.
        </p>
      ) : null}
      <Dialog
        open={warn}
        title={`Uninstall ${skill.name}?`}
        onClose={() => setWarn(false)}
        footer={
          <>
            <Button size="orbit" variant="outline" onClick={() => setWarn(false)}>Keep it</Button>
            <Button size="orbit"
              variant="destructive-outline"
              onClick={() => {
                setWarn(false);
                onUninstall(skill, true);
              }}
            >
              Remove my changes and uninstall
            </Button>
          </>
        }
      >
        <p className="text-[length:var(--orbit-text-body)] leading-5">
          You changed this skill by hand. Uninstalling removes your changes. They cannot be brought
          back.
        </p>
      </Dialog>
    </Card>
  );
}
