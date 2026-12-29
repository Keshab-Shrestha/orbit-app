import { TimelineButton } from "../automations/ExecutionTimeline";
import {macDesktop} from "../../lib/macDefaults";
import { useVoiceActions } from "../voice/voiceActions";
import { connectionStatusTitle } from "@orbit/client-runtime/connection";
import type { EnvironmentId, TaskRun, TaskRunId } from "@orbit/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { settingsScopeEnvironmentLabel } from "../../components/settings/settingsScopeAxis";
import { useEnvironments, usePrimaryEnvironmentId, type EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useOrbitQuery, type OrbitApi } from "../api";
import { runView } from "../helpers/taskRun";
import { orbitPageMeta } from "../orbitPages";
import { Card, ErrorLine, OrbitPage, Section, StatusDot } from "../ui";

const loadAgents = (api: OrbitApi) => api.agents.list();
const PAGE_SIZE = 15;
const linkStyle = "inline-flex items-center gap-1 rounded-sm text-xs font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring";

export function RunHistoryPage({ tabs, machine, onMachine }: {
  readonly tabs: ReactNode;
  readonly machine?: string | undefined;
  readonly onMachine?: ((machine: string) => void) | undefined;
}) {
  const { environments } = useEnvironments();
  const machineInputId = useId();
  const selected = environments.find((environment) => environment.environmentId === machine);
  const meta = orbitPageMeta("work");

  return (
    <OrbitPage title={macDesktop ? "Run history" : meta.label} description={meta.description} tabs={tabs} pageId={meta.id} width="wide">
      <RunHistoryList machine={machine} onMachine={onMachine} picker={<>
        <label htmlFor={machineInputId}>Machine</label>
        <select id={machineInputId} value={selected?.environmentId ?? ""} onChange={(event) => onMachine?.(event.target.value)}
          className="max-w-44 truncate rounded-md border border-border bg-background px-2 py-1.5">
          <option value="">All machines</option>
          {environments.map((environment) => <option key={environment.environmentId} value={environment.environmentId}>
            {settingsScopeEnvironmentLabel(environment, environments)}
          </option>)}
        </select>
      </>} />
    </OrbitPage>
  );
}

/** Past runs without a page frame. Activity > History shows it with its own machine selector. */
export function RunHistoryList({ machine, onMachine, picker }: {
  readonly machine?: string | undefined;
  readonly onMachine?: ((machine: EnvironmentId) => void) | undefined;
  readonly picker?: ReactNode;
}) {
  const { environments, isReady } = useEnvironments();
  const primary = usePrimaryEnvironmentId();
  const agents = useOrbitQuery(["agents"], loadAgents);
  const names = new Map(agents.data?.map((agent) => [agent.id, agent.name]));
  const selected = environments.find((environment) => environment.environmentId === machine);
  const visible = machine ? (selected ? [selected] : []) : environments;
  useVoiceActions(environments.map(environment => ({
    phrases: ["show runs on " + settingsScopeEnvironmentLabel(environment, environments)],
    run: () => {
      onMachine?.(environment.environmentId);
      return settingsScopeEnvironmentLabel(environment, environments);
    },
  })));

  return (
      <Section title="Run history" action={
        <div className="flex items-center gap-2 text-xs">
          {macDesktop&&(!machine||machine===primary)&&<TimelineButton/>}
          {picker}
        </div>
      }>
        {machine && !selected && isReady && <ErrorLine>The selected machine is unavailable. Choose another machine to see its runs.</ErrorLine>}
        {visible.map((environment) => (
          <MachineRuns key={environment.environmentId} environment={environment}
            label={settingsScopeEnvironmentLabel(environment, environments)}
            agentNames={environment.environmentId === primary ? names : null} />
        ))}
        {(!isReady || (!machine && visible.length === 0)) && <Card><p role="status" className="text-xs text-muted-foreground">
          {isReady ? "No machines connected." : "Loading machines…"}
        </p></Card>}
      </Section>
  );
}

function MachineRuns({ environment, label, agentNames }: {
  readonly environment: EnvironmentPresentation;
  readonly label: string;
  readonly agentNames: ReadonlyMap<string, string> | null;
}) {
  const { environmentId, connection } = environment;
  const online = connection.phase === "connected";
  const [cursors, setCursors] = useState<ReadonlyArray<TaskRunId>>([]);
  const before = cursors.at(-1);
  const query = useEnvironmentQuery(online ? serverEnvironment.taskRuns({
    environmentId, input: { history: { limit: PAGE_SIZE, ...(before ? { before } : {}) } },
  }) : null);
  const runs = query.data?.runs ?? [];
  const last = runs.at(-1)?.id;
  const [recovery, setRecovery] = useState(false);
  const needsRecovery = runs.filter(run => {
    const details = run.history;
    return details?.publication?.status === "push_failed" ||
      ["failed", "interrupted", "cancelled"].includes(details?.status ?? "");
  });
  const visible = recovery ? needsRecovery : runs;

  return (
    <Card className="space-y-2">
      <section aria-label={label} className="min-w-0 space-y-2">
        <h3 className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold">
          <span className="[overflow-wrap:anywhere]">{label}</span>
          {online && <button type="button" className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted aria-pressed:text-foreground"
            aria-pressed={recovery} onClick={() => setRecovery(value => !value)}>
            Recovery · {needsRecovery.length}
          </button>}
          <StatusDot tone={online ? "success" : "warn"} label={connectionStatusTitle(connection)} />
        </h3>
        {!online ? <p role="status" className="text-xs text-muted-foreground">Run history is unavailable while this machine is offline.</p>
          : query.error ? <ErrorLine onRetry={query.refresh}>{query.error}</ErrorLine>
          : !query.data ? <p role="status" className="text-xs text-muted-foreground">Loading runs…</p>
          : runs.length === 0 ? <p className="text-xs text-muted-foreground">No runs on this machine yet. Runs appear when an agent starts a task or a workflow. <Link to="/orbit/automations" search={{tab:"workflows"}} className="underline">View workflows</Link></p>
          : !visible.length ? <p role="status" className="text-xs">No failed or stopped runs on this page.</p>
          : <ul className="divide-y divide-border/70" aria-label="Agent runs">
            {visible.map((run) => <HistoryRow key={run.id} run={run} environmentId={environmentId}
              agent={run.agentId === null ? null : agentNames?.get(run.agentId) ?? null} />)}
          </ul>}
        {online && (before || query.data?.more) && (
          <div className="flex flex-wrap justify-end gap-2 border-t border-border/70 pt-2">
            {before && <Button variant="outline" size="orbit" onClick={() => setCursors((previous) => previous.slice(0, -1))}>Newer runs</Button>}
            {last && query.data?.more && <Button variant="outline" size="orbit" onClick={() => setCursors((previous) => [...previous, last])}>Older runs</Button>}
          </div>
        )}
      </section>
    </Card>
  );
}

function HistoryRow({ run, environmentId, agent }: {
  readonly run: TaskRun;
  readonly environmentId: EnvironmentPresentation["environmentId"];
  readonly agent: string | null;
}) {
  const details = run.history;
  const status = details?.status;
  const view = status ? runView(status, false) : null;
  const publication = details?.publication;
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5 py-2.5">
      <div className="min-w-0 flex-1 basis-56 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 break-words text-sm font-medium">{details?.title ?? "Agent task"}</span>
          {run.revisesRunId && <span className="text-xs text-muted-foreground">{run.recovered ? "Resumed attempt" : "Revision"}</span>}
        </div>
        {details?.checkout && <p className="flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted-foreground" aria-label="Run checkout">
          <span className="break-all">{details.checkout}</span>
          {details.branch && <code className="break-all">{details.branch}</code>}
        </p>}
        <p className="text-xs text-muted-foreground">
          {agent ? `${agent} · ` : ""}
          <time dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>
        </p>
        {details?.completedAt && Date.parse(details.completedAt) >= Date.parse(run.startedAt) &&
          <p className="text-xs text-muted-foreground">
            {Math.round((Date.parse(details.completedAt) - Date.parse(run.startedAt)) / 1000)}s elapsed
            {run.skillContext?.route && " · " + run.skillContext.route.model}
          </p>}
        {details?.status && ["failed","interrupted","cancelled"].includes(details.status) &&
          <p className="text-xs text-muted-foreground">
            {details.available ? "Review the last step and its effects before resuming in Chat." : "Reconnect the original checkout to inspect this run."}
          </p>}
        {publication && <p className="break-all text-xs text-muted-foreground">
          {publication.status === "pushed" ? "Pushed" : publication.status === "push_failed" ? "Push failed" : "Committed"}{" "}
          <code>{publication.commit.slice(0, 12)}</code> · <code>{publication.destination}</code>
        </p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <StatusDot tone={view?.tone ?? "idle"} label={status === "interrupted" ? "Interrupted" : status === "completed" ? "Completed" : view?.label ?? "Status unavailable"} />
        {details?.available && <Link className={linkStyle} to="/$environmentId/$threadId"
          params={{ environmentId, threadId: run.threadId }} search={{ run: run.id }}>
          Open run in Chat <ArrowUpRightIcon aria-hidden className="size-3.5" />
        </Link>}
      </div>
    </li>
  );
}
