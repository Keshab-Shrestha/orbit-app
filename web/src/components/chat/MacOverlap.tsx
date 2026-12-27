import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { environmentThreadDetails } from "../../state/threads";
import { useRightPanelStore } from "../../rightPanelStore";
import { useVoiceActions, useVoiceTarget } from "../../orbit/voice/voiceActions";

// Resolve path components locally. Never persist file names or speculate about symlink targets.
function pathIn(root: string, path: string) {
  if (!root.startsWith("/") || !path) return null;
  const parts: string[] = [];
  for (const part of (path.startsWith("/") ? path : root + "/" + path).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  const result = "/" + parts.join("/");
  return result.startsWith(root.replace(/\/+$/, "") + "/") ? result : null;
}
export function MacOverlap({
  environmentId,
  chats,
}: {
  environmentId: EnvironmentId;
  chats: readonly { threadId: ThreadId; agentName: string }[];
}) {
  const projects = useProjects(),
    shells = useQuietThreadShells();
  const [open, setOpen] = useState(false);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const navigate = useNavigate();
  const ids = JSON.stringify(chats.map((c) => c.threadId));
  const edits = useAtomValue(
    useMemo(
      () =>
        Atom.make((get) =>
          (JSON.parse(ids) as ThreadId[]).map((threadId) =>
            get(
              environmentThreadDetails.visibleTurnItemsAtom(
                scopeThreadRef(environmentId, threadId),
              ),
            )
              .flatMap(({ item, visibility }) => {
                if (
                  visibility !== "local" ||
                  item.type !== "file_change" ||
                  item.status !== "completed"
                )
                  return [];
                const at = DateTime.toEpochMillis(item.updatedAt);
                return (
                  item.changes?.length ? item.changes.map((c) => c.path) : [item.fileName]
                ).map((path) => ({ at, path }));
              })
              .slice(-32),
          ),
        ),
      [ids, environmentId],
    ),
  );
  const files = new Map<string, { path: string; owners: Map<ThreadId, string> }>();
  chats.forEach(({ threadId, agentName }, i) => {
    const shell = shells.find((s) => s.environmentId === environmentId && s.id === threadId);
    if (!shell) return;
    const root =
      shell.worktreePath ??
      projects.find((p) => p.environmentId === environmentId && p.id === shell.projectId)
        ?.workspaceRoot;
    if (!root) return;
    for (const e of edits[i] ?? []) {
      if (e.at < now - 600000 || e.at > Date.now() + 30000) continue;
      const path = pathIn(root, e.path);
      if (!path) continue;
      const key = JSON.stringify([root, path]);
      const record = files.get(key) ?? { path, owners: new Map<ThreadId, string>() };
      const duplicate=chats.some(c=>c.threadId!==threadId&&c.agentName===agentName);
      record.owners.set(threadId, duplicate?agentName+" · "+shell.title:agentName);
      files.set(key, record);
    }
  });
  const overlaps = [...files.values()].filter((f) => f.owners.size > 1);
  const targets = [...new Map(overlaps.flatMap((f) => [...f.owners]))];
  async function compare(threadId: ThreadId) {
    const ref = scopeThreadRef(environmentId, threadId);
    await navigate({ to: "/$environmentId/$threadId", params: { threadId, environmentId } });
    useRightPanelStore.getState().open(ref, "diff");
    return "Opened this writer’s changes.";
  }
  const summary =
    overlaps.length +
    (overlaps.length===1?" shared file":" shared files")+" edited in the last ten minutes. " +
    targets.map(([, name], i) => i + 1 + ". " + name).join(". ");
  useVoiceTarget(overlaps.length ? JSON.stringify([open, targets.map(([id]) => id)]) : null);
  useVoiceActions([
    {
      phrases: ["show conflicting edits", "compare these changes"],
      run: () => {
        setOpen(true);
        return overlaps.length
          ? summary + ". Say compare writer followed by its number."
          : "No overlap in observed team edits.";
      },
    },
    ...(open
      ? targets.map(([id], i) => ({
          phrases: ["compare writer " + (i + 1)],
          run: () => compare(id),
        }))
      : []),
  ]);
  if (!overlaps.length) return null;
  return (
    <details
      className="max-h-36 shrink-0 overflow-auto border-b p-2 text-xs"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="text-amber-600">
        {overlaps.length} shared files edited · Review overlap
      </summary>
      <p>Recent team changes. No work paused.</p>
      {overlaps.map((f) => (
        <p className="break-all" key={f.path}>
          {f.path} · {[...f.owners.values()].join(", ")}
        </p>
      ))}
      {targets.map(([id, name], i) => (
        <button key={id} className="me-3 underline" onClick={() => compare(id)}>
          Compare writer {i + 1} · {name}
        </button>
      ))}
    </details>
  );
}
