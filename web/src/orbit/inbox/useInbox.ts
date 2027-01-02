import {useDecisions} from "./decisions";
import { botApprovals, guideApprovals } from "../bots/botApprovals";
import { useTeam } from "../bots/managerClient";
import { useBots } from "../bots/useBots";
import {useOperations} from "../automations/operationFeed";
import { useMemo } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useOrbitQuery, type OrbitApi } from "../api";
import { proposedCount } from "../helpers/goalModel";
import { useGoals } from "../helpers/useGoals";
import { splitHub } from "../knowledge/hubModel";
import { isOpenReply } from "../overview/ReplyCard";
import {macDesktop} from "../../lib/macDefaults";
import { managedFailures,inboxCounts, scheduledToShow } from "./inboxModel";
import { useInboxSeen } from "./inboxSeen";

// ADR-079. Everything the Inbox shows and counts, from one place.

/** Hub skills that wait for review. A hub that is off, has no source or cannot be read counts as none. */
const pendingSkills = async (api: OrbitApi) => {
  const status = await api.hub.status().catch(() => null);
  if (!status?.available || !status.source) return [];
  return splitHub(await api.hub.search("").catch(() => [])).pending;
};

const load = (api: OrbitApi) =>
  Promise.all([
    api.tasks.list(),
    api.replies.list(),
    api.apps.proposals.list(),
    api.memory.suggestions.list().catch(() => []),
    pendingSkills(api),
    api.improvements.list("proposed").catch(() => []),
    api.improvements.skillChanges.list().catch(() => []),
    api.agentProposals.list().catch(() => []),
  ]);

export function useInbox() {
  const environmentId = usePrimaryEnvironmentId();
  const feed=useOperations(!!environmentId);
  const operations=feed.rows;
  const query = useOrbitQuery(["tasks", "replies", "apps", "memory", "hub", "improvements", "agents"], load);
  const scheduledQuery = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const telegramQuery = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.telegramStatus({ environmentId, input: {} }),
  );
  const seenAt = useInboxSeen();
  const { goals } = useGoals();
  const team = useTeam();
  const bots = useBots();
  // What the bots ask. The plans are decisions already.
  const botAsks = botApprovals(team, bots).length + guideApprovals(bots).length;
  const data = query.status === "ready" ? query.data : null;
  const { status, reload } = query;
  const loadError = query.status === "error" ? query.error.message : null;
  const scheduledTasks = scheduledQuery.data?.tasks;
  const telegramStatus = telegramQuery.data;
  const decisions=useDecisions(environmentId,data?.[0]??[],goals,operations);
  return useMemo(() => {
    const managed=managedFailures(goals);
    const tasks=data?.[0]??[];
    const reviewTasks = tasks.filter(t=>!macDesktop||t.state!=="failed"||!managed.has(t.id));
    const replies = (data?.[1] ?? []).filter(isOpenReply);
    const proposals = data?.[2] ?? [];
    const memory = data?.[3] ?? [];
    const skills = data?.[4] ?? [];
    const improvements = data?.[5] ?? [];
    const telegram = telegramStatus?.hasToken === true ? telegramStatus.pending : [];
    const scheduled = scheduledTasks ?? [];
    const agentProposals = data?.[7] ?? [];
    const operationAlerts=operations.filter(row=>row.attention);
    const base = inboxCounts({
      tasks:reviewTasks,
      scheduled,
      seenAt,
      drafts: replies.length,
      proposals: proposals.length,
      memory: memory.length,
      skills: skills.length,
      telegram: telegram.length,
      goals: proposedCount(goals),
      improvements: improvements.length + (data?.[6]?.length ?? 0),
    });
    // The badge counts what the Inbox lists under "Requires you".
    const approvals = botAsks + memory.length + skills.length + telegram.length + replies.length + proposals.length + agentProposals.length + base.improvements;
    return {
      memories: memory,
      agentProposals,
      approvals,
      decisions,operationsOffline:feed.offline,operationAlerts:macDesktop?decisions.pending.flatMap(d=>d.operation?[d.operation]:[]):operationAlerts,reviewTasks,
      counts:{...base,attention:macDesktop?decisions.pending.length+approvals:base.attention+operationAlerts.length,work:base.work+operationAlerts.length,needsYou:macDesktop?decisions.pending.length+approvals:base.needsYou+operationAlerts.length},
      tasks,
      replies,
      proposals,
      scheduled,
      scheduledNew: scheduledToShow(scheduled, seenAt),
      seenAt,
      environmentId,
      /** The main load. While it is "loading" or "error" the lists above are empty, so a page must not call them empty. */
      status,
      loadError,
      reload,
    };
  }, [botAsks,decisions,feed.offline,operations,data, status, loadError, reload, scheduledTasks, telegramStatus, goals, seenAt, environmentId]);
}
