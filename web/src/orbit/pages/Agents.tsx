import { SpecialistRail, DeliverySettings } from "../helpers/SpecialistRail";
import { useDeliveryRoutes } from "../helpers/deliveryRoutes";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useAliases } from "../voice/agentAliases";
import { AgentAliasField } from "../voice/AgentAliasField";
import { macDesktop } from "../../lib/macDefaults";
import { TeamSky } from "../../sky/TeamSky";
import { BotPanel } from "../bots/BotPanel";
import { useBots } from "../bots/useBots";
import { AgentProfile } from "../helpers/TeamInsights";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { Plus } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useState } from "react";

import { agentMentionPrompt, newAgentFromValues, type AgentFormPatch } from "../helpers/agentForm";
import { orbitPageMeta } from "../orbitPages";
import { useOrbitApi, useOrbitQuery, type Agent, type Task } from "../api";
import { AgentDetail } from "../helpers/AgentDetail";
import { CeoActivitySection } from "../helpers/CeoActivitySection";
import { ceoActivity, type CeoItem } from "../helpers/ceoActivity";
import { ErrorLine, Skeleton } from "../helpers/controls";
import { Button } from "../../components/ui/button";
import { NewAgentDialog, type NewAgentValues } from "../helpers/NewAgentDialog";
import { Modal } from "../helpers/Modal";
import { ProposedAgents } from "../helpers/ProposedAgents";
import { NewTaskDialog } from "../helpers/NewTaskDialog";
import { showToast } from "../knowledge/Toast";
import { useAgentLoads } from "../helpers/useAgentLoads";

import { OrbitPage, EmptyState } from "../ui";

const meta = orbitPageMeta("agents");
const NO_TASKS: ReadonlyArray<Task> = [];

export function AgentsPage() {
  const api = useOrbitApi();
  const navigate = useNavigate();
  const [taskFor, setTaskFor] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [pickedBot, setPickedBot] = useState<string | null>(null);
  const bot = useBots().find((row) => row.project === pickedBot);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadTeam = useCallback(async (client: typeof api) => {
    const [agents, tasks, routines, skills, proposals] = await Promise.all([
      client.agents.list(),
      client.tasks.list(),
      client.routines.list(),
      client.skills.list(),
      client.agentProposals.list(),
    ]);
    return { agents, tasks, routines, skills, proposals };
  }, []);
  const team = useOrbitQuery(["agents", "tasks", "routines", "skills"], loadTeam);

  const environment = usePrimaryEnvironmentId();
  const routes = useDeliveryRoutes(environment);
  const [handoff, setHandoff] = useState<{ from: string; title: string; id: string } | null>(null);
  const { aliases } = useAliases(environment);
  const agents: ReadonlyArray<Agent> = team.data?.agents ?? [];
  // ADR-181 (S5c). What the chats of the owner made at once, with a Remove button for each.
  const ceoItems = ceoActivity(agents, team.data?.skills ?? []);
  const loads = useAgentLoads(agents, team.data?.tasks ?? NO_TASKS);
  const selected = agents.find((agent) => agent.id === picked) ?? null;
  const selectedId = selected ? picked : null;

  useVoiceTarget(selectedId);
  const loadDetail = useCallback(
    async (client: typeof api) => {
      if (selectedId === null) return null;
      try {
        const [versions, usage] = await Promise.all([
          client.helpers.soulVersions(selectedId),
          client.helpers.usage(selectedId),
        ]);
        return { versions, usage };
      } catch {
        return null; // The agent was just removed. The team query shows the new list.
      }
    },
    [selectedId],
  );
  const detail = useOrbitQuery(["agents", "tasks"], loadDetail);

  const run = (job: () => Promise<unknown>) => {
    setActionError(null);
    job().catch((cause: unknown) =>
      setActionError(cause instanceof Error ? cause.message : String(cause)),
    );
  };

  const removeCeoItem = async (item: CeoItem) => {
    setActionError(null);
    try {
      if (item.kind === "agent") {
        if (item.id === picked) setPicked(null);
        await api.agents.remove(item.id);
      } else {
        await api.skills.remove(item.id);
      }
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  useVoiceActions([
    {
      phrases: ["show available agents"],
      run: () => {
        const available = agents.filter(
          (a) => a.status === "idle" && loads.get(a.id)?.state === "available",
        );
        return "Available agents. " + (available.map((a) => a.name).join(", ") || "None");
      },
    },
    { phrases: ["show live team"], run: () => "Live team. " + agents.length + " agents." },
    ...agents.map((agent) => ({
      phrases: [
        "open agent " + agent.name,
        "show " + agent.name,
        ...(aliases.has(agent.id) ? ["open agent " + aliases.get(agent.id)] : []),
      ],
      run: () => {
        setPicked(agent.id);
        return agent.name + ". " + agent.role;
      },
    })),
    {
      phrases: ["list agents"],
      run: () => agents.map((agent) => agent.name).join(", ") || "No agents loaded.",
    },
  ]);

  const create = async (values: NewAgentValues) => {
    const made = await api.agents.create(newAgentFromValues(values));
    if (values.stage) routes.save(made.id, values.stage, "");
    setPicked(made.id);
  };

  const detailPanel = (selected: Agent) => (
    <AgentDetail
      key={selected.id}
      profile={
        macDesktop ? (
          <AgentProfile
            key={selected.id}
            agent={selected}
            agents={agents}
            tasks={team.data?.tasks ?? NO_TASKS}
          />
        ) : undefined
      }
      agent={selected}
      agents={agents}
      versions={detail.data?.versions ?? []}
      usage={detail.data?.usage ?? null}
      routines={team.data?.routines.filter((r) => r.agentId === selected.id) ?? []}
      skills={team.data?.skills ?? []}
      now={new Date()}
      load={loads.get(selected.id)}
      onSetPaused={(paused) => run(() => api.helpers.setPaused(selected.id, paused))}
      onSaveSoul={async (text: string) => {
        await api.helpers.saveSoul(selected.id, { text });
      }}
      onSaveSettings={async (patch: AgentFormPatch) => {
        if (Object.keys(patch).length > 0) await api.agents.update(selected.id, patch);
      }}
      onGiveTask={() => setTaskFor(selected.id)}
      onChat={() =>
        void navigate({ href: `/new?prompt=${encodeURIComponent(agentMentionPrompt(selected))}` })
      }
      onDelete={() => {
        setPicked(null);
        run(() => api.agents.remove(selected.id));
      }}
    />
  );

  const body = () => {
    if (team.status === "loading") return <Skeleton />;
    if (team.status === "error")
      return <ErrorLine onRetry={team.reload}>{team.error.message}</ErrorLine>;
    if (agents.length === 0) {
      return (
        <EmptyState
          motif="team"
          title="Create your first worker"
          description="Give the worker a role and choose the tools it can use."
          action={
            <Button size="orbit" onClick={() => setCreating(true)}>
              <Plus aria-hidden />
              New worker
            </Button>
          }
        />
      );
    }
    return (
      <TeamSky
        agents={agents}
        tasks={team.data.tasks}
        skills={team.data.skills}
        loads={loads}
        open={setPicked}
        openBot={setPickedBot}
        create={() => setCreating(true)}
      />
    );
  };

  return (
    <OrbitPage
      title={meta.label}
      description={meta.description}
      pageId={meta.id}
      width="wide"
      toolbar={
        agents.length > 0 && (
          <Button size="orbit" variant="default" onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" />
            New worker
          </Button>
        )
      }
    >
      <SpecialistRail
        agents={agents}
        tasks={team.data?.tasks ?? NO_TASKS}
        loads={loads}
        routes={routes}
        selected={selectedId}
        open={setPicked}
        create={() => setCreating(true)}
      />
      {body()}
      {bot && environment && <BotPanel key={bot.project} bot={bot} environmentId={environment} onClose={() => setPickedBot(null)} />}
      {selected && (
        <Modal title={selected.name} variant="drawer" onClose={() => setPicked(null)}>
          {environment && (
            <DeliverySettings
              key={selected.id}
              agent={selected}
              agents={agents}
              tasks={team.data?.tasks ?? NO_TASKS}
              routes={routes}
              handoff={(to, task) => {
                setHandoff({ from: selected.name, title: task.title, id: task.id });
                setPicked(null);
                setTaskFor(to.id);
              }}
            />
          )}
          {macDesktop && detailPanel(selected)}
          {environment && (
            <AgentAliasField
              key={JSON.stringify([environment, selected.id])}
              id={selected.id}
              environment={environment}
              agents={agents}
            />
          )}
          {!macDesktop && detailPanel(selected)}
        </Modal>
      )}
      {actionError ? <ErrorLine>{actionError}</ErrorLine> : null}
      <ProposedAgents
        proposals={team.data?.proposals ?? []}
        onApprove={async (proposal) => {
          setActionError(null);
          try {
            setPicked((await api.agentProposals.approve(proposal.id)).id);
          } catch (cause) {
            setActionError(cause instanceof Error ? cause.message : String(cause));
          }
        }}
        onReject={async (proposal) => {
          setActionError(null);
          try {
            await api.agentProposals.reject(proposal.id);
          } catch (cause) {
            setActionError(cause instanceof Error ? cause.message : String(cause));
          }
        }}
      />
      <CeoActivitySection items={ceoItems} onRemove={removeCeoItem} />
      {taskFor !== null ? (
        <NewTaskDialog
          agents={agents}
          presetAgentId={taskFor}
          handoff={handoff}
          onCreate={async (input) => {
            const made = await api.tasks.create(input);
            showToast({
              text: "Task added.",
              action: {
                label: "Open on Board",
                run: () =>
                  void navigate({ to: "/orbit/work", search: { tab: "board" }, hash: made.id }),
              },
            });
          }}
          onClose={() => {
            setTaskFor(null);
            setHandoff(null);
          }}
        />
      ) : null}
      {creating ? (
        <NewAgentDialog agents={agents} onCreate={create} onClose={() => setCreating(false)} />
      ) : null}
    </OrbitPage>
  );
}
