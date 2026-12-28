import {GoalActivity} from "../helpers/GoalEvidence";
import {WorkIntelligence} from "../helpers/WorkIntelligence";
import {DeviceDrafts} from "./DeviceDrafts";
import { MacHistory } from "../computer/MacWorkflow";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Section } from "../ui";
import { settingsScopeEnvironmentLabel } from "../../components/settings/settingsScopeAxis";
import { resolveSidebarThreadStatus } from "../../components/Sidebar.logic";
import {threadKey} from "@orbit/client-runtime/state/entities";
import { useHiddenThreadKeys, useThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { processPriority } from "../helpers/processPriority";

/** Live work comes first. `children` puts the source picker in the header of that section. */
export function MachineActivity({ children }: { children: (source: React.ReactNode) => React.ReactNode }) {
  const catalog = useEnvironments();
  const threads = useThreadShells();
  const hidden=useHiddenThreadKeys();
  const [scope, select] = useState("");
  // The picker moves to another section header when the source changes, so it takes the focus along.
  const [picked, setPicked] = useState(false);
  const machines = catalog.environments.map((machine) => {
    const label = settingsScopeEnvironmentLabel(machine, catalog.environments);
    const online = machine.connection.phase === "connected";
    const work = threads
      .flatMap((thread) => {
        if (
          !online || hidden.has(threadKey({environmentId:thread.environmentId,threadId:thread.id})) ||
          thread.environmentId !== machine.environmentId ||
          thread.deletedAt ||
          thread.archivedAt
        )
          return [];
        const status = resolveSidebarThreadStatus(thread);
        if (status === "ready") return [];
        const priority = processPriority({
          approval: status === "approval",
          input: ["request", "input"].includes(status),
          active: status === "working",
          connecting: status === "preparing",
          failed: ["failed", "limited"].includes(status),
        });
        return [{ thread, status, priority }];
      })
      .sort((a, b) => a.priority - b.priority);
    const summary = online
      ? work.filter((item) => item.priority < 2).length +
        " decisions, " +
        work.filter((item) => item.priority === 2).length +
        " working, " +
        work.filter((item) => item.priority === 4).length +
        " failed or limited."
      : "Activity unavailable.";
    return { ...machine, label, work, summary };
  });
  const visible = machines.filter((machine) => scope === "all" || scope === machine.environmentId);
  useVoiceTarget(JSON.stringify([scope,machines.map(m=>[m.environmentId,m.connection.phase])]));
  useVoiceActions(
    machines.length > 1 || scope
      ? [
          {
            phrases: ["read all machines", "combined machine briefing"],
            run: () =>
              machines
                .map((machine) =>
                  [machine.label, machine.connection.phase, machine.summary].join(". "),
                )
                .join(" ") || "No machines connected.",
          },
          {
            phrases: ["show all machines"],
            run: () => {
              select("all");
              return "All machines.";
            },
          },
          {
            phrases: ["show primary graph"],
            run: () => {
              select("");
              return "Primary orchestration graph.";
            },
          },
          ...machines.map((machine, i) => ({
            phrases: ["show machine " + machine.label, "show machine number " + (i + 1)],
            run: () => {
              select(machine.environmentId);
              return machine.label + ". " + machine.summary;
            },
          })),
        ]
      : [],
  );
  const source = machines.length > 1 || scope ? (
      <select
        className="min-w-0 max-w-56 rounded-md border bg-background px-2 py-1 text-xs"
        aria-label="Home activity source"
        value={scope}
        autoFocus={picked}
        onChange={(e) => {
          setPicked(true);
          select(e.target.value);
        }}
      >
        <option value="">Primary orchestration</option>
        <option value="all">All machines</option>
        {machines.map((m, i) => (
          <option key={m.environmentId} value={m.environmentId}>
            {i + 1} · {m.label}
          </option>
        ))}
        {scope && !visible.length && scope !== "all" && <option value={scope}>Unavailable</option>}
      </select>
  ) : null;
  if (!scope) return <>{children(source)}<DeviceDrafts/><MacHistory/><GoalActivity/><WorkIntelligence view="activity"/></>;
  return (
    <Section title="Machine activity" action={source}>
      <div className="flex flex-col gap-3 text-sm">
          <p className="text-xs text-muted-foreground">
            Other Home widgets stay on the primary machine
          </p>
          {!visible.length && <p>Machine unavailable. Choose another source.</p>}
          {visible.map((machine) => (
            <section key={machine.environmentId} className="space-y-2 rounded-(--surface-radius) border bg-card p-(--box-padding)">
              <div className="flex items-center justify-between gap-3">
                <strong>
                  {machine.label} · {machine.connection.phase}
                </strong>
                <Link
                  to="/orbit/fleet"
                  search={{ machine: machine.environmentId }}
                  className="underline"
                >
                  Inspect
                </Link>
              </div>
              <p>{machine.summary}</p>
              {machine.work.map(({ thread, status }) => (
                <Link
                  key={thread.id}
                  className="flex gap-3 border-t py-2"
                  to="/$environmentId/$threadId"
                  params={{ environmentId: thread.environmentId, threadId: thread.id }}
                >
                  <span className="flex-1 truncate">{thread.title}</span>
                  <span>{status}</span>
                  <time className="text-muted-foreground">
                    {new Date(thread.updatedAt).toLocaleString()}
                  </time>
                </Link>
              ))}
            </section>
          ))}
      </div>
    </Section>
  );
}
