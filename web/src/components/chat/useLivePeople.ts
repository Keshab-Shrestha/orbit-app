import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import { useMemo } from "react";

import { useTeam } from "../../orbit/bots/managerClient";
import { jobState, useBotOfChat } from "../../orbit/bots/useBots";
import { useWorkerKinds } from "../../orbit/bots/workerKinds";
import type { TeamAssignment } from "../../orbit/helpers/teamActivity";
import { phase, phaseLabel, type Phase } from "../../orbit/helpers/teamFlow";
import { nameHue } from "../../sky/hues";
import { useQuietThreadShell } from "../../state/entities";
import { resolveSidebarThreadStatus } from "../Sidebar.logic";
import type { Person, PersonState } from "./TeamLive";

const STATES: Readonly<Record<Phase, PersonState>> = { Review: "waiting", Failed: "failed", Stopped: "failed", Done: "done", Waiting: "next", Working: "working" };

function leadState(shell: ReturnType<typeof useQuietThreadShell>, hasPlan: boolean): readonly [PersonState, string] {
  const status = shell ? resolveSidebarThreadStatus(shell) : "ready";
  if (status === "approval" || status === "input" || status === "request") return ["waiting", "Needs you"];
  if (status === "working" || status === "preparing") return ["working", "Working"];
  if (hasPlan) return ["waiting", "Plan ready"];
  if (status === "waiting") return ["next", "Waits for agents"];
  if (status === "failed" || status === "limited") return ["failed", status === "failed" ? "Stopped" : "Usage limit"];
  return ["idle", "Ready"];
}

/** The people of the Live view: the bot or the AI that you talk to, and everyone with work from this chat. */
export function useLivePeople(environmentId: EnvironmentId, managerId: ThreadId, rows: ReadonlyArray<TeamAssignment>, current: ReadonlyArray<TeamAssignment>): { readonly lead: Person; readonly team: ReadonlyArray<Person> } {
  const ref = useMemo(() => ({ environmentId, threadId: managerId }), [environmentId, managerId]);
  const shell = useQuietThreadShell(ref);
  const bot = useBotOfChat(managerId);
  const { managers } = useTeam();
  const kindOf = useWorkerKinds();
  const hasPlan = bot?.jobs.some((job) => job.thread === managerId && jobState(job) === "waiting") ?? false;
  const [state, word] = leadState(shell, hasPlan);
  const name = bot?.name ?? "AI";
  const lead: Person = { id: managerId, name, kind: bot ? "bot" : "rocket", hue: nameHue(name), state, word, detail: "", row: null, isEarlier: false };
  const team = rows.map((row): Person => {
    // A helper bot works through an agent of its own.
    const helper = row.agentId ? managers.find((manager) => manager.agentId === row.agentId) : undefined;
    const person = helper?.name ?? row.name;
    return {
      id: row.threadId ?? row.id, name: person, kind: helper ? "bot" : row.agentId ? kindOf(row.agentId) : "rocket", hue: nameHue(person),
      state: STATES[phase(row)], word: phaseLabel(row), detail: row.title === row.name ? "" : row.title, row: row.id, isEarlier: !current.includes(row),
    };
  });
  return { lead, team };
}
