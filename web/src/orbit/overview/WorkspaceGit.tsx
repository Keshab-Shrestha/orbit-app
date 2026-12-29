import { useState } from "react";

import type { Workspace } from "../api";
import { Card, KeyValue, Mono, StatusDot } from "../ui";
import { ErrorLine, TextArea, useAction } from "./controls";
import { Button } from "../../components/ui/button";
import { GitHistory } from "./GitHistory";

export function WorkspaceGit({
  workspace,
  onCommit,
}: {
  readonly workspace: Workspace;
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
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <Card className="flex flex-col gap-3">
        <KeyValue
          items={[
            { key: "Branch", value: <Mono className="break-all">{workspace.branch}</Mono> },
            {
              key: "Status",
              value: <StatusDot tone={dirty === 0 ? "success" : "warn"} label={dirty === 0 ? "Clean" : `${dirty} changed`} />,
            },
            { key: "Ahead", value: <span className="tabular-nums">{workspace.ahead} commits</span> },
          ]}
        />
        {onCommit ? (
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
            Orbit shows this repository and does not change it. Commit from your terminal.
          </p>
        )}
      </Card>
      <Card><GitHistory log={workspace.log} /></Card>
    </div>
  );
}
