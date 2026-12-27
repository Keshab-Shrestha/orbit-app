import {macDesktop} from "../../lib/macDefaults";
import { useState } from "react";

import type { Workspace } from "../api";
import { Card, KeyValue, Mono, StatusDot } from "../ui";
import { ErrorLine, TextArea, useAction } from "./controls";
import { Button } from "../../components/ui/button";
import { GitHistory } from "./GitHistory";

export function WorkspaceGit({
  workspace,
  onCommit,
  onChanges,
}: {
  readonly workspace: Workspace;
  readonly onChanges?: () => void;
  /** Absent for a read-only workspace (ADR-089): then the commit box is not shown. */
  readonly onCommit?: ((message: string) => Promise<unknown>) | undefined;
}) {
  const [message, setMessage] = useState("");
  const action = useAction();
  const dirty = workspace.changeCount??workspace.changes.length;
  const commit = async () => {
    if (onCommit && (await action.run(() => onCommit(message)))) setMessage("");
  };
  return (
    <div className={macDesktop ? "grid min-w-0 grid-cols-1 gap-3" : "grid grid-cols-1 gap-4 md:grid-cols-2"}>
      <Card className="flex flex-col gap-3">
        {macDesktop ? <div className="flex min-w-0 flex-wrap items-center gap-4 text-sm">
          <strong className="break-all">{workspace.branch || "No active branch"}</strong>
          <StatusDot tone={dirty||workspace.changeCount===null?"warn":"success"} label={workspace.changeCount===null?"Status unavailable":dirty?dirty+" changed":"Clean"}/>
          <span className="text-muted-foreground">{workspace.review&&workspace.review.behind===null?"Upstream unknown":workspace.ahead+" ahead"+(workspace.review?" · "+workspace.review.behind+" behind":"")}</span>
          {dirty > 0 && onChanges && <Button size="orbit" variant="outline" onClick={onChanges}>View diff</Button>}
        </div> : <KeyValue
          items={[
            { key: "Branch", value: <Mono className="break-all">{workspace.branch}</Mono> },
            {
              key: "Status",
              value: <StatusDot tone={dirty === 0 ? "success" : "warn"} label={dirty === 0 ? "Clean" : `${dirty} changed`} />,
            },
            { key: "Ahead", value: <span className="tabular-nums">{workspace.ahead} commits</span> },
          ]}
        />}
        {onCommit && (!macDesktop || dirty>0) ? (
          <>
        <label className="flex flex-col gap-1 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
          Commit message
          <TextArea
            rows={3}
            value={message}
            placeholder={dirty === 0 ? "Nothing to commit" : "Say what changed"}
            disabled={dirty === 0}
            onChange={(event) => setMessage(event.target.value)}
          />
        </label>
        <ErrorLine>{action.error}</ErrorLine>
        <div>
          <Button size="orbit" variant="default" disabled={dirty === 0 || message.trim() === "" || action.busy} onClick={() => void commit()}>
            Commit {dirty > 0 ? `${dirty} files` : ""}
          </Button>
        </div>
        <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
          This is a mock. Nothing is written to your folder.
        </p>
          </>
        ) : (
          <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
            {macDesktop?"Open Changes and select a project chat for Git actions.":"Orbit shows this repository and does not change it. Commit from your terminal."}
          </p>
        )}
      </Card>
      <Card><GitHistory log={workspace.log} /></Card>
    </div>
  );
}
