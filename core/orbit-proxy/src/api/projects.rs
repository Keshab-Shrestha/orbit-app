//! Projects (ADR-027). The sidecar owns them (name, folder, archive state, chats). This module reads and writes them through
//! the sidecar's own HTTP API (`/api/projects`, `/api/projects/mutate`) as the signed-in window. It never opens the sidecar's database.
//! Orbit keeps only its own notes in `orbit-store` (source folders, remote address).
//! Fields that the sidecar's project list does not hold stay unknown: `threadCount` and `lastOpenedAt` are `null`.
use super::{ApiError, blocking, items, json, read_json, sidecar};
use crate::state::ProxyState;
use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};
use orbit_store::{Change, ChangeKind, Collection, ProjectMeta};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;

const NAME_MAX: usize = 200;

pub fn routes() -> Router<ProxyState> {
    Router::new().route("/projects", get(list).post(create)).route("/projects/{id}", get(one).patch(update).delete(remove))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewProject {
    name: String,
    path: String,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProjectPatch {
    name: Option<String>,
    archived: Option<bool>,
    sources: Option<Vec<String>>,
    #[serde(default, deserialize_with = "double_option")]
    remote_url: Option<Option<String>>,
}

fn double_option<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

fn refused(what: &'static str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "project_refused", what)
}

/// One sidecar project and the notes of Orbit, as an Orbit `Project`. `None` for a project that is deleted or has no folder.
fn map_project(raw: &Value, meta: Option<&ProjectMeta>) -> Option<Value> {
    if !raw["deletedAt"].is_null() {
        return None;
    }
    let (id, name, path) = (raw["id"].as_str()?, raw["title"].as_str()?, raw["workspaceRoot"].as_str()?);
    let mut out = json!({
        "id": id,
        "name": name,
        "path": path,
        "branch": orbit_store::git_branch(path),
        "threadCount": null,
        "model": raw["defaultModelSelection"]["model"].as_str(),
        "lastOpenedAt": null,
        "archived": !raw["archivedAt"].is_null(),
        "sources": meta.map(|m| m.sources.clone()).unwrap_or_default(),
        "remoteUrl": meta.and_then(|m| m.remote_url.clone()),
    });
    if !std::path::Path::new(path).is_dir() {
        out["missing"] = json!(true);
    }
    Some(out)
}

/// The raw projects of the sidecar that are not deleted.
pub(super) async fn sidecar_projects(state: &ProxyState, headers: &HeaderMap) -> Result<Vec<Value>, ApiError> {
    let answer = sidecar::call(state, headers, "GET", "/api/projects", None).await?;
    if !answer.status.is_success() {
        return Err(ApiError::new(StatusCode::BAD_GATEWAY, "sidecar_unavailable", "the sidecar did not give the project list"));
    }
    Ok(answer.body["projects"].as_array().map(|all| all.iter().filter(|p| p["deletedAt"].is_null()).cloned().collect()).unwrap_or_default())
}

async fn metas(state: &ProxyState) -> Result<HashMap<String, ProjectMeta>, ApiError> {
    blocking(state, |s| s.project_meta()).await
}

async fn mapped(state: &ProxyState, headers: &HeaderMap) -> Result<Vec<Value>, ApiError> {
    let (raw, metas) = (sidecar_projects(state, headers).await?, metas(state).await?);
    // The branch read touches the disk, so it runs off the async threads.
    tokio::task::spawn_blocking(move || raw.iter().filter_map(|p| map_project(p, p["id"].as_str().and_then(|id| metas.get(id)))).collect())
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "the project list stopped"))
}

fn notify(state: &ProxyState, id: &str, kind: ChangeKind) {
    let _ = state.api.events.send(Change { collection: Collection::Projects, id: Some(id.to_owned()), kind });
}

fn check_id(id: &str) -> Result<(), ApiError> {
    if id.is_empty() || id.chars().count() > 128 || id.chars().any(|c| c.is_control() || c.is_whitespace() || c == '/') {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_id", "the id is not valid"));
    }
    Ok(())
}

fn name_of(raw: &str) -> Result<String, ApiError> {
    let name = raw.trim();
    let bad = name.is_empty() || name.chars().count() > NAME_MAX || name.chars().any(char::is_control);
    if bad {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_input", format!("name: must have 1 to {NAME_MAX} characters on one line")));
    }
    Ok(name.to_owned())
}

async fn list(State(state): State<ProxyState>, headers: HeaderMap) -> Result<Response, ApiError> {
    Ok(items(&mapped(&state, &headers).await?))
}

async fn find(state: &ProxyState, headers: &HeaderMap, id: &str) -> Result<Value, ApiError> {
    check_id(id)?;
    mapped(state, headers).await?.into_iter().find(|p| p["id"] == id).ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "not_found", "no such project"))
}

async fn one(State(state): State<ProxyState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &find(&state, &headers, &id).await?))
}

async fn mutate(state: &ProxyState, headers: &HeaderMap, body: Value) -> Result<Value, ApiError> {
    let answer = sidecar::call(state, headers, "POST", "/api/projects/mutate", Some(&body)).await?;
    if answer.status.is_success() { Ok(answer.body) } else { Err(refused("the sidecar did not accept the change (a project that still has chats cannot be removed: archive it instead)")) }
}

async fn create(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: NewProject = read_json(&headers, body).await?;
    let name = name_of(&input.name)?;
    // The same folder rule as a source folder: it exists, it is a folder, it is not too broad. The stored path is the real path.
    let path = tokio::task::spawn_blocking(move || orbit_store::folder_path(&input.path))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "the folder check stopped"))??;
    if sidecar_projects(&state, &headers).await?.iter().any(|p| p["workspaceRoot"] == path.as_str()) {
        return Err(ApiError::new(StatusCode::CONFLICT, "project_exists", "a project already uses this folder"));
    }
    let id = orbit_store::new_id();
    let created = mutate(
        &state,
        &headers,
        json!({"type": "project.create", "commandId": orbit_store::new_id(), "projectId": id, "title": name, "workspaceRoot": path}),
    )
    .await?;
    notify(&state, &id, ChangeKind::Created);
    let project = map_project(&created, None).ok_or_else(|| ApiError::new(StatusCode::BAD_GATEWAY, "sidecar_unavailable", "the sidecar answer has no project"))?;
    Ok(json(StatusCode::CREATED, &project))
}

async fn update(State(state): State<ProxyState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Result<Response, ApiError> {
    let patch: ProjectPatch = read_json(&headers, body).await?;
    let name = patch.name.as_deref().map(name_of).transpose()?;
    find(&state, &headers, &id).await?; // 404 before anything changes
    if name.is_some() || patch.archived.is_some() {
        let mut command = json!({"type": "project.update", "commandId": orbit_store::new_id(), "projectId": id});
        if let Some(name) = &name {
            command["title"] = json!(name);
        }
        if let Some(archived) = patch.archived {
            command["archived"] = json!(archived);
        }
        mutate(&state, &headers, command).await?;
        notify(&state, &id, ChangeKind::Updated);
    }
    // Orbit's own notes. Each call validates and notifies. A refused value changes nothing in its own call.
    if let Some(sources) = patch.sources {
        let key = id.clone();
        blocking(&state, move |s| s.set_project_sources(&key, &sources)).await?;
    }
    if let Some(remote) = patch.remote_url {
        let key = id.clone();
        blocking(&state, move |s| s.set_project_remote_url(&key, remote.as_deref())).await?;
    }
    Ok(json(StatusCode::OK, &find(&state, &headers, &id).await?))
}

async fn remove(State(state): State<ProxyState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Response, ApiError> {
    find(&state, &headers, &id).await?;
    // Not forced: a project that still has chats is refused by the sidecar. The owner archives it instead.
    mutate(&state, &headers, json!({"type": "project.delete", "commandId": orbit_store::new_id(), "projectId": id})).await?;
    let key = id.clone();
    blocking(&state, move |s| s.forget_project(&key)).await?;
    notify(&state, &id, ChangeKind::Deleted);
    Ok(StatusCode::NO_CONTENT.into_response())
}
