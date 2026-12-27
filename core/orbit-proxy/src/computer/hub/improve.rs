//! The existing helper socket queues Improver edits for native owner review.
use super::refusal::{refusal, resolve};
use super::{ComputerHub, HubError};
use orbit_store::{Error as StoreError, ImprovementKind, NewImprovement, OWN_SKILL_PREFIX, Store, SuggestionSource};
use serde_json::{Value, json};

const RECENT: usize = 10;

/// One `improve` line from the sidecar, already parsed. `op` is `review`, `read` or `edit`.
#[derive(Debug, Default)]
pub struct ImproveCall {
    pub op: String,
    /// `soul` or `skill`.
    pub kind: Option<String>,
    /// An agent id or name (soul), an own-skill id or folder (skill).
    pub target: Option<String>,
    /// The FULL new text.
    pub text: Option<String>,
    pub why: Option<String>,
    pub evidence: Option<Vec<String>>,
    /// The task of the calling run. The hub takes its agent to refuse a self edit.
    pub caller_task_id: Option<String>,
    pub source_ref: Option<SuggestionSource>,
}

fn kind_of(call: &ImproveCall) -> Result<ImprovementKind, HubError> {
    call.kind.as_deref().and_then(ImprovementKind::parse).ok_or_else(|| HubError::new("BAD_REQUEST", "kind is soul or skill"))
}

fn skill_id(wanted: &str) -> String {
    let wanted = wanted.trim();
    if wanted.starts_with(OWN_SKILL_PREFIX) { wanted.to_owned() } else { format!("{OWN_SKILL_PREFIX}{wanted}") }
}

/// The store id of the target. A soul target is an agent id or name; a skill target is an `own:` id or a folder.
fn target_id(store: &Store, kind: ImprovementKind, call: &ImproveCall) -> Result<String, HubError> {
    let wanted = call.target.as_deref().ok_or_else(|| HubError::new("BAD_REQUEST", "this op needs a target"))?;
    match kind {
        ImprovementKind::Skill => Ok(skill_id(wanted)),
        ImprovementKind::Soul => {
            let agents = store.list_agents().map_err(refusal)?;
            resolve(&agents, Some(wanted))?.ok_or_else(|| HubError::new("BAD_REQUEST", "this op needs a target"))
        }
    }
}

fn store_error(err: StoreError) -> HubError {
    match err {
        StoreError::Rejected { message, .. } => HubError::new("REFUSED", message),
        StoreError::NotFound { what } => HubError::new("BAD_REQUEST", format!("no such {what}")),
        other => refusal(other),
    }
}

fn review(store: &Store) -> Result<Value, HubError> {
    let agents: Vec<Value> = store
        .agent_reviews()
        .map_err(refusal)?
        .into_iter()
        .map(|a| {
            let low: Vec<Value> = a.low.iter().map(|t| json!({"taskId": t.task_id, "title": t.title, "rating": t.rating, "note": t.note, "detail": t.detail})).collect();
            json!({"id": a.id, "name": a.name, "tier": a.tier, "department": a.department, "tasks": a.tasks, "ratings": a.ratings, "avgRating": a.avg_rating, "low": low})
        })
        .collect();
    let skills: Vec<Value> = store.improvement_skills().into_iter().map(|(id, name, description)| json!({"id": id, "name": name, "description": description})).collect();
    let recent: Vec<Value> = store
        .list_improvements(None, RECENT)
        .map_err(refusal)?
        .into_iter()
        .map(|i| json!({"id": i.id, "kind": i.kind, "targetName": i.target_name, "state": i.state, "why": i.why}))
        .collect();
    Ok(json!({"ok": true, "cmd": "improve", "agents": agents, "skills": skills, "recent": recent}))
}

fn read(store: &Store, call: &ImproveCall) -> Result<Value, HubError> {
    let kind = kind_of(call)?;
    let id = target_id(store, kind, call)?;
    let t = store.improvement_target(kind, &id).map_err(store_error)?;
    let mut v = json!({"ok": true, "cmd": "improve", "kind": kind, "target": t.target, "name": t.name, "text": t.text});
    if let Some(version) = t.version {
        v["version"] = version.into();
    }
    Ok(v)
}

fn edit(store: &Store, call: ImproveCall) -> Result<Value, HubError> {
    let kind = kind_of(&call)?;
    let id = target_id(store, kind, &call)?;
    let text = call.text.ok_or_else(|| HubError::new("BAD_REQUEST", "edit needs the full new text"))?;
    let why = call.why.ok_or_else(|| HubError::new("BAD_REQUEST", "edit needs a why"))?;
    // A task that is gone gives no caller: the check then rests on the target alone.
    let caller_agent = call.caller_task_id.as_deref().and_then(|t| store.get_task(t).ok()).and_then(|t| t.agent_id);
    let row = store
        .submit_improvement(NewImprovement { kind, target: id, text, why, evidence: call.evidence.unwrap_or_default(), caller_agent, source_ref: call.source_ref, expected_text: None })
        .map_err(store_error)?;
    Ok(json!({"ok": true, "cmd": "improve", "id": row.id, "state": row.state, "message": "Queued for owner review."}))
}

fn run(store: &Store, call: ImproveCall) -> Result<Value, HubError> {
    match call.op.as_str() {
        "review" => review(store),
        "read" => read(store, &call),
        "edit" => edit(store, call),
        _ => Err(HubError::new("BAD_REQUEST", "op is review, read or edit")),
    }
}

impl ComputerHub {
    /// Run one improve command. Edits wait for owner approval.
    pub async fn improve_command(&self, call: ImproveCall) -> Result<Value, HubError> {
        let store = self.store().ok_or_else(|| HubError::new("STORE_UNAVAILABLE", "the Orbit data file is not open"))?;
        match tokio::task::spawn_blocking(move || run(&store, call)).await {
            Ok(result) => result,
            Err(err) => {
                tracing::error!(error = %err, "an improve command stopped");
                Err(HubError::new("INTERNAL", "an improve command stopped"))
            }
        }
    }
}
