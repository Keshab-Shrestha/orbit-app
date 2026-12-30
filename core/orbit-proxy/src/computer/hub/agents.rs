//! The agent commands of the helper socket (ADR-082). The sidecar tool `agent` reaches the store through here. An agent in a chat can
//! list the agents and make a task for one of them. The task is a normal Board task with the label `from-chat`. The sidecar then starts
//! a task run for it (ADR-077). The `capacity` op names the open tasks of the agent of a task; the sidecar applies the limit. These commands do not depend on the computer switch.
use super::refusal::{refusal, resolve};
use super::{ComputerHub, HubError};
use orbit_store::{Agent, AgentStatus, AgentTier, NewAgentProposal, NewOwnSkill, NewTask, Store};
use serde_json::{Value, json};

/// The label of a task that an agent made in a chat.
const FROM_CHAT: &str = "from-chat";

/// One `agent` line from the sidecar, already parsed. `op` is `list`, `capacity`, `task`, `goal`, `propose` or `skill`.
#[derive(Debug, Default)]
pub struct AgentCall {
    pub op: String,
    pub title: Option<String>,
    pub detail: Option<String>,
    /// An agent id or an agent name.
    pub agent: Option<String>,
    /// The task of the calling run (G1). Used only when that task still exists.
    pub parent_task_id: Option<String>,
    /// A dispatch receipt, project directory and live Board agents supplied by the sidecar.
    pub assignment_key: Option<String>,
    pub project_root: Option<String>,
    pub active_agent_ids: Vec<String>,
    /// The fields of `propose`. `reports_to` is an agent id or an agent name.
    pub name: Option<String>,
    pub role: Option<String>,
    pub soul: Option<String>,
    pub reports_to: Option<String>,
    /// `manager` or `agent`.
    pub tier: Option<String>,
    pub department: Option<String>,
    /// The task of `capacity`.
    pub task_id: Option<String>,
    /// ADR-181 (S5). The caller is a chat that the owner started, so it acts as the CEO. `propose` then makes the agent at once when the store allows it.
    pub ceo: Option<bool>,
    pub worker: Option<orbit_store::ProposedWorker>,
}

/// A proposal carries a name, a role, a soul text, a tier, a department and a manager. Nothing else: the owner sets model, browser, folders and skills later.
fn propose(store: &Store, agents: &[Agent], call: AgentCall) -> Result<Value, HubError> {
    let name = call.name.ok_or_else(|| HubError::new("BAD_REQUEST", "propose needs a name"))?;
    let role = call.role.ok_or_else(|| HubError::new("BAD_REQUEST", "propose needs a role"))?;
    let tier = match call.tier.as_deref().map(str::trim) {
        None | Some("") | Some("agent") => AgentTier::Agent,
        Some("manager") => AgentTier::Manager,
        _ => return Err(HubError::new("BAD_REQUEST", "tier is manager or agent")),
    };
    let reports_to = resolve(agents, call.reports_to.as_deref())?;
    let new = NewAgentProposal { name, role, soul: call.soul, reports_to, tier: Some(tier), department: call.department };
    // ADR-181 (S5). A chat of the owner acts as the CEO: when a CEO agent exists and the limit is not reached, the agent is made now. Else it is a proposal.
    if call.worker.is_none() && call.ceo == Some(true)
        && let Some(made) = store.ceo_create_agent(new.clone()).map_err(refusal)?
    {
        let manager = made.reports_to.as_deref().and_then(|id| agents.iter().find(|m| m.id == id)).map(|m| m.name.clone());
        let created = json!({"id": made.id, "name": made.name, "role": made.role, "tier": made.tier, "reportsTo": made.reports_to, "reportsToName": manager});
        return Ok(json!({"ok": true, "cmd": "agent", "created": created}));
    }
    let p = store.propose_agent_with_worker(new, call.worker).map_err(refusal)?;
    let proposal = json!({"id": p.id, "name": p.name, "role": p.role, "tier": p.tier, "department": p.department, "soul": p.soul, "reportsTo": p.reports_to, "createdAt": p.created_at, "worker": p.worker});
    Ok(json!({"ok": true, "cmd": "agent", "proposal": proposal}))
}

/// ADR-181 (S5b). A chat of the owner makes an own skill at once. Only such a chat (`ceo`) may, and only when the limit allows it.
/// The fields `name`, `role` and `soul` carry the name, the description and the text of the skill. There is no proposal for a skill: a refusal says why.
fn skill(store: &Store, call: AgentCall) -> Result<Value, HubError> {
    if call.ceo != Some(true) {
        return Err(HubError::new("REFUSED", "only a chat that the owner started may make a skill. Ask the owner to add it on the Library page"));
    }
    let name = call.name.ok_or_else(|| HubError::new("BAD_REQUEST", "skill needs a name"))?;
    let body = call.soul.ok_or_else(|| HubError::new("BAD_REQUEST", "skill needs the text of the skill"))?;
    let description = call.role.unwrap_or_default();
    match store.ceo_create_skill(NewOwnSkill { name, description, body, source_ref: None }).map_err(refusal)? {
        Some(made) => Ok(json!({"ok": true, "cmd": "agent", "skill": {"id": made.id, "name": made.name, "description": made.description}})),
        None => Err(HubError::new(
            "REFUSED",
            "chats have made the limit of skills. Ask the owner to remove some on the Library page",
        )),
    }
}

/// The most teammates one `task` answer names.
const TEAM_MAX: usize = 12;

/// The manager of an agent as `{id, name}`, or `null` when it has none or the manager is gone.
fn manager_of(agents: &[Agent], agent: &Agent) -> Value {
    let manager = agent.reports_to.as_deref().and_then(|id| agents.iter().find(|m| m.id == id));
    manager.map_or(Value::Null, |m| json!({"id": m.id, "name": m.name}))
}

/// The direct reports of an agent, paused ones left out, ordered by name, at most [`TEAM_MAX`].
fn team_of(agents: &[Agent], id: &str) -> Vec<Value> {
    let mut team: Vec<&Agent> =
        agents.iter().filter(|a| a.reports_to.as_deref() == Some(id) && a.status != AgentStatus::Paused).collect();
    team.sort_by_cached_key(|a| (a.name.to_lowercase(), a.id.clone()));
    team.into_iter().take(TEAM_MAX).map(|a| json!({"id": a.id, "name": a.name, "role": a.role})).collect()
}

fn run(store: &Store, call: AgentCall) -> Result<Value, HubError> {
    let agents = store.list_agents().map_err(refusal)?;
    match call.op.as_str() {
        "list" => {
            let list: Vec<Value> = agents.iter().map(|a| json!({"id": a.id, "name": a.name, "role": a.role, "status": a.status, "tier": a.tier, "department": a.department, "maxRuns": a.max_runs, "reportsTo": a.reports_to, "manager": manager_of(&agents, a)}))
                .collect();
            Ok(json!({"ok": true, "cmd": "agent", "agents": list}))
        }
        "capacity" => {
            let task_id = call.task_id.ok_or_else(|| HubError::new("BAD_REQUEST", "capacity needs a task_id"))?;
            let (agent_id, max_runs, task_ids) = store.agent_capacity(&task_id).map_err(refusal)?;
            let agent_name = agents.iter().find(|a| Some(&a.id) == agent_id.as_ref()).map(|a| a.name.clone());
            Ok(json!({"ok": true, "cmd": "agent", "agentId": agent_id, "agentName": agent_name, "maxRuns": max_runs, "taskIds": task_ids}))
        }
        "task" => {
            let title = call.title.ok_or_else(|| HubError::new("BAD_REQUEST", "task needs a title"))?;
            let id = resolve(&agents, call.agent.as_deref())?.ok_or_else(|| HubError::new("BAD_REQUEST", "task needs an agent"))?;
            let parent_id = call.parent_task_id.filter(|p| store.get_task(p).is_ok());
            let input = NewTask { title, detail: call.detail, agent_id: Some(id.clone()), labels: Some(vec![FROM_CHAT.to_owned()]), parent_id };
            let (task, assigned) = match call.assignment_key {
                Some(key) => store.assign_available_specialist(
                    &key, &id, &call.active_agent_ids, call.project_root.as_deref().map(std::path::Path::new), input,
                ).map_err(refusal)?,
                None => (store.create_task(input).map_err(refusal)?, store.get_agent(&id).map_err(refusal)?),
            };
            let manager = manager_of(&agents, &assigned);
            let team = team_of(&agents, &assigned.id);
            Ok(json!({"ok": true, "cmd": "agent", "task_id": task.id, "agent_id": assigned.id,
                "agent_name": assigned.name, "model": assigned.model, "manager": manager, "team": team, "soul": assigned.soul,
                "copied": assigned.id != id}))
        }
        // ADR-185. The job of a project bot on the Board. A bot is not an agent, so the task has none.
        "goal" => {
            let title = call.title.ok_or_else(|| HubError::new("BAD_REQUEST", "goal needs a title"))?;
            let input = NewTask { title, detail: call.detail, agent_id: None, labels: Some(vec![FROM_CHAT.to_owned()]), parent_id: None };
            let task = store.create_task(input).map_err(refusal)?;
            Ok(json!({"ok": true, "cmd": "agent", "task_id": task.id}))
        }
        "propose" => propose(store, &agents, call),
        "skill" => skill(store, call),
        _ => Err(HubError::new("BAD_REQUEST", "op is list, capacity, task, goal, propose or skill")),
    }
}

fn run_skills(store: &Store, agent_id: &str, home: Option<&std::path::Path>, task: Option<&str>) -> Result<Value, HubError> {
    let (skills, omitted, inactive) = store.resolve_task_skills(agent_id, home, task).map_err(refusal)?;
    let skills: Vec<_> = skills.into_iter().map(|skill| json!({"id": skill.id, "name": skill.name, "body": skill.body})).collect();
    Ok(json!({"ok": true, "skills": skills, "omitted": omitted, "inactive": inactive}))
}

impl ComputerHub {
    pub async fn agent_run_skills(&self, agent_id: String) -> Result<Value, HubError> {
        self.task_skills(agent_id, None).await
    }

    pub async fn task_skills(&self, agent_id: String, task: Option<String>) -> Result<Value, HubError> {
        let store = self.store().ok_or_else(|| HubError::new("STORE_UNAVAILABLE", "the Orbit data file is not open"))?;
        let home = self.0.skill_home.lock().unwrap_or_else(|e| e.into_inner()).clone();
        tokio::task::spawn_blocking(move || run_skills(&store, &agent_id, home.as_deref(), task.as_deref())).await
            .map_err(|_| HubError::new("INTERNAL", "the skill lookup stopped"))?
    }


    /// Run one agent command. The most it does is make a queued task. The sidecar starts the run.
    pub async fn agent_command(&self, call: AgentCall) -> Result<Value, HubError> {
        let store = self.store().ok_or_else(|| HubError::new("STORE_UNAVAILABLE", "the Orbit data file is not open"))?;
        match tokio::task::spawn_blocking(move || run(&store, call)).await {
            Ok(result) => result,
            Err(err) => {
                tracing::error!(error = %err, "an agent command stopped");
                Err(HubError::new("INTERNAL", "an agent command stopped"))
            }
        }
    }
}

#[cfg(test)]
mod assignment_tests {
    use super::*;
    use orbit_store::NewAgent;
    use std::sync::Arc;

    #[test]
    fn a_repeated_busy_assignment_returns_one_new_agent_and_one_task() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::open(tmp.path(), Arc::new(|_| {})).unwrap();
        let source = store.create_agent(NewAgent {
            name: "Test agent".into(), role: "Tester".into(), soul: Some("Test thoroughly.".into()),
            reports_to: None, tier: None, department: None, max_runs: None,
        }).unwrap();
        let dispatch = |active_agent_ids| run(&store, AgentCall {
            op: "task".into(), title: Some("Test expiry".into()), agent: Some(source.name.clone()),
            assignment_key: Some("goal:testing".into()), active_agent_ids, ..AgentCall::default()
        }).unwrap();
        let first = dispatch(vec![source.id.clone()]);
        let replay = dispatch(vec![]);
        assert_eq!(first, replay);
        assert_eq!(first["copied"], true);
        assert_eq!(first["agent_name"], "Test agent 2");
        assert_ne!(first["agent_id"], source.id);
        assert_eq!(first["soul"], source.soul);
        assert_eq!(store.list_tasks().unwrap().len(), 1);
        assert_eq!(store.list_agents().unwrap().len(), 2);
    }
}
