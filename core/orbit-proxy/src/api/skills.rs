//! Skills (ADR-027, ADR-083). Two kinds of skill file exist.
//! Own skills (`own:<folder>`) live in `<data dir>/skills`. Orbit creates, changes and removes only these, and keeps the old body when a save changes it.
//! Other skills (`user:...`, `project:...`) are files in `~/.claude/skills` and in project folders. Orbit only reads them:
//! a change or a remove of one answers `501 not_available`. The module also adds the agents that use each skill (`agents.skill_ids`).
use super::{ApiError, blocking, items, json, projects::sidecar_projects, read_json};
use crate::state::ProxyState;
use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use orbit_store::{AgentPatch, Change, ChangeKind, Collection, DiskSkill, NewOwnSkill, OWN_SKILL_PREFIX, OwnSkill, OwnSkillPatch, SkillRoot};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::PathBuf;

pub fn routes() -> Router<ProxyState> {
    Router::new().route("/skills", get(list).post(create)).route("/skills/status", get(status)).route("/skills/{id}", get(one).patch(update).delete(remove))
        .route("/skills/{id}/restore", post(restore))
        .route("/skills/{id}/merges/{change}/undo", post(undo_merge))
        .route("/skills/{id}/versions", get(versions))
        .route("/skills/{id}/versions/{version}", get(compare_version))
        .route("/skills/{id}/versions/{version}/restore", post(restore_version))
}

pub(super) fn not_available(what: &'static str) -> ApiError {
    ApiError::new(StatusCode::NOT_IMPLEMENTED, "not_available", what)
}

const OUTSIDE_FILE: &str = "Orbit changes only its own skills. This skill is a file outside Orbit";
const NO_FOLDER: &str = "Orbit has no data folder, so it cannot save a skill";

/// `{"available": true}` when Orbit can write its own skills.
async fn status(State(state): State<ProxyState>) -> Response {
    json(StatusCode::OK, &json!({"available": state.api.skills_dir.is_some()}))
}

fn own_dir(state: &ProxyState) -> Result<PathBuf, ApiError> {
    state.api.skills_dir.clone().ok_or_else(|| not_available(NO_FOLDER))
}

/// Home skill folder, then the skill folder of each project that the sidecar lists (archived ones too: their files are still there).
/// If the sidecar list fails, the home folder alone is read: a skill list must not fail because of projects.
async fn roots(state: &ProxyState, headers: &HeaderMap) -> Vec<SkillRoot> {
    let projects = sidecar_projects(state, headers).await.unwrap_or_default();
    let mut roots: Vec<SkillRoot> = state.api.home.as_deref().and_then(orbit_store::user_skill_root).into_iter().collect();
    roots.extend(projects.iter().filter_map(|p| orbit_store::project_skill_root(p["id"].as_str()?, p["workspaceRoot"].as_str()?)));
    roots
}

type AgentSkills = [(String, Vec<String>)];

/// `readOnly` is true for a file outside Orbit: the editor shows its text and offers no save.
fn skill_json(id: &str, name: &str, description: &str, body: &str, backup: Option<&str>, read_only: bool, agents: &AgentSkills) -> Value {
    let agent_ids: Vec<&str> = agents.iter().filter(|(_, skills)| skills.iter().any(|s| s == id)).map(|(agent, _)| agent.as_str()).collect();
    json!({"id": id, "name": name, "description": description, "body": body, "agentIds": agent_ids, "source": "own", "backup": backup, "readOnly": read_only})
}

fn disk_json(skill: &DiskSkill, agents: &AgentSkills) -> Value {
    skill_json(&skill.id, &skill.name, &skill.description, &skill.body, None, true, agents)
}

fn own_json(skill: &OwnSkill, agents: &AgentSkills) -> Value {
    let mut value = skill_json(&skill.id, &skill.name, &skill.description, &skill.body, skill.backup.as_deref(), false, agents);
    if skill.hub {
        value["source"] = json!("hub"); // a skill that came from the community hub (ADR-090)
    }
    // ADR-181 (S5b). `ceo` for a skill that the CEO agent made at once. The owner can delete it like any own skill.
    if let Some(source) = &skill.source_ref {
        value["sourceRef"] = json!(source);
    }
    value["createdBy"] = json!(if skill.ceo { "ceo" } else { "owner" });
    value
}

async fn agent_skills(state: &ProxyState) -> Result<Vec<(String, Vec<String>)>, ApiError> {
    Ok(blocking(state, |s| s.list_agents()).await?.into_iter().map(|a| (a.id, a.skill_ids)).collect())
}

fn stopped<T>(result: Result<T, tokio::task::JoinError>) -> Result<T, ApiError> {
    result.map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "the skill file work stopped"))
}

pub(super) async fn all(state: &ProxyState, headers: &HeaderMap) -> Result<Vec<Value>, ApiError> {
    let roots = roots(state, headers).await;
    let own = state.api.skills_dir.clone();
    let (scan, own_skills) = stopped(
        tokio::task::spawn_blocking(move || (orbit_store::scan_skills(&roots), own.map(|dir| orbit_store::list_own_skills(&dir)).unwrap_or_default())).await,
    )?;
    let agents = agent_skills(state).await?;
    let (own_skills, archived, merged, merges) = blocking(state, move |store| {
        let (archived, merged) = store.skill_lifecycle_status(&own_skills)?;
        Ok((own_skills, archived, merged, store.applied_skill_merges()?))
    }).await?;
    let mut out: Vec<Value> = own_skills.iter().map(|skill| {
        let mut value = own_json(skill, &agents);
        if archived.contains(&skill.id) { value["archived"] = json!(true); }
        if cfg!(target_os = "macos") && let Some(change) = merges.get(&skill.id) {
            value["appliedMerge"] = json!({"id":change.id, "targetId":change.target_id, "targetName":change.target_name});
        }
        if let Some(body) = merged.get(&skill.id) { value["mergedBody"] = json!(body); }
        value
    }).collect();
    let automatic = blocking(state, |store| store.automatic_skill_agents()).await?;
    out.extend(scan.skills.iter().map(|skill| {
        let mut value = disk_json(skill, &agents);
        if let Some(ids) = automatic.get(&skill.id) {
            value["automaticAgentIds"] = json!(ids);
        }
        value
    }));
    Ok(out)
}

async fn list(State(state): State<ProxyState>, headers: HeaderMap) -> Result<Response, ApiError> {
    Ok(items(&all(&state, &headers).await?))
}

async fn one(State(state): State<ProxyState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Response, ApiError> {
    let found = all(&state, &headers).await?.into_iter().find(|s| s["id"] == id.as_str());
    found.map(|s| json(StatusCode::OK, &s)).ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "not_found", "no such skill"))
}

/// Run one file job on the blocking pool, then send the change notice. A delete gives no skill: its notice still names the id.
async fn write_job(
    state: &ProxyState,
    kind: ChangeKind,
    id: Option<String>,
    job: impl FnOnce(PathBuf) -> orbit_store::Result<Option<OwnSkill>> + Send + 'static,
) -> Result<Option<OwnSkill>, ApiError> {
    let dir = own_dir(state)?;
    let done = stopped(tokio::task::spawn_blocking(move || job(dir)).await)?.map_err(ApiError::from)?;
    let notice_id = done.as_ref().map(|skill| skill.id.clone()).or(id);
    state.api.notify(Change { collection: Collection::Skills, id: notice_id, kind });
    Ok(done)
}

fn one_skill(done: Option<OwnSkill>) -> Result<OwnSkill, ApiError> {
    done.ok_or_else(|| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "the skill file work gave no skill"))
}

async fn create(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: NewOwnSkill = read_json(&headers, body).await?;
    let skill = one_skill(write_job(&state, ChangeKind::Created, None, move |dir| orbit_store::create_own_skill(&dir, input).map(Some)).await?)?;
    Ok(json(StatusCode::CREATED, &own_json(&skill, &agent_skills(&state).await?)))
}

async fn update(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    if !id.starts_with(OWN_SKILL_PREFIX) {
        return Err(not_available(OUTSIDE_FILE));
    }
    own_dir(&state)?;
    let patch: OwnSkillPatch = read_json(&headers, body).await?;
    let skill = blocking(&state, move |store| store.edit_managed_skill(&id, patch)).await?;
    Ok(json(StatusCode::OK, &own_json(&skill, &agent_skills(&state).await?)))
}

async fn remove(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    if !id.starts_with(OWN_SKILL_PREFIX) {
        return Err(not_available(OUTSIDE_FILE));
    }
    own_dir(&state)?;
    let gone = id.clone();
    blocking(&state, move |store| store.delete_managed_skill(&id)).await?;
    drop_from_agents(&state, &gone).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// A removed skill leaves the lists of the agents that named it. That list is Orbit's own data.
pub(super) async fn drop_from_agents(state: &ProxyState, gone: &str) -> Result<(), ApiError> {
    for (agent, skills) in agent_skills(state).await?.into_iter().filter(|(_, skills)| skills.iter().any(|s| s == gone)) {
        let kept: Vec<String> = skills.into_iter().filter(|s| s != gone).collect();
        blocking(state, move |s| s.update_agent(&agent, AgentPatch { skill_ids: Some(kept), ..Default::default() })).await?;
    }
    Ok(())
}

async fn undo_merge(State(state): State<ProxyState>, Path((id, change)): Path<(String,String)>) -> Result<Response, ApiError> {
    if !cfg!(target_os = "macos") { return Err(not_available("Merge review is available on Mac")); }
    blocking(&state, move |store| store.undo_skill_merge(&id, &change)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn restore(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |store| store.restore_archived_skill(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn versions(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, move |store| store.skill_versions(&id)).await?))
}

async fn compare_version(State(state): State<ProxyState>, Path((id, version)): Path<(String, String)>) -> Result<Response, ApiError> {
    let comparison = blocking(&state, move |store| store.compare_skill_version(&id, &version)).await?;
    Ok(json(StatusCode::OK, &comparison))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RestoreVersion { current_token: String }

async fn restore_version(State(state): State<ProxyState>, Path((id, version)): Path<(String, String)>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: RestoreVersion = read_json(&headers, body).await?;
    blocking(&state, move |store| store.restore_skill_version(&id, &version, &input.current_token)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
