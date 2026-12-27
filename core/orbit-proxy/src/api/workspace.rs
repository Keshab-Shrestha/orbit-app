//! The workspace of a project (ADR-089): `GET /workspace/status` and `GET /workspace/{projectId}`. Read only. The folder comes from the
//! project list of the sidecar, by project id: the client never names a path. A project whose folder is gone gives `404`.
//! There is no terminal, no commit and no browser here: the status says `readOnly` so the page shows only files, changes and git.
use super::{ApiError, json, projects::sidecar_projects, workspace_read};
use crate::state::ProxyState;
use axum::{
    Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::get,
};
use serde_json::json;
use std::path::PathBuf;

pub fn routes() -> Router<ProxyState> {
    Router::new().route("/workspace/status", get(status)).route("/workspace/{project_id}", get(one))
}

/// `{"available": true, "readOnly": true}`: files, changes and git can be read. Nothing can be written from here.
async fn status() -> Response {
    json(StatusCode::OK, &json!({"available": true, "readOnly": true}))
}

fn gone(code: &'static str, what: String) -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, code, what)
}

fn is_scratch_under_data_dir(project: &serde_json::Value, root: &std::path::Path, data_dir: &std::path::Path) -> bool {
    if project["title"].as_str() != Some("No project") || root.file_name().is_none_or(|n| n != "scratch") {
        return false;
    }
    let Some(parent) = root.parent() else {
        return false;
    };
    matches!(
        (std::fs::canonicalize(parent), std::fs::canonicalize(data_dir)),
        (Ok(p), Ok(d)) if p == d
    )
}

async fn one(State(state): State<ProxyState>, headers: HeaderMap, Path(project_id): Path<String>) -> Result<Response, ApiError> {
    let projects = sidecar_projects(&state, &headers).await?;
    let project = projects
        .iter()
        .find(|p| p["id"] == project_id.as_str())
        .ok_or_else(|| gone("not_found", "no such project folder".into()))?;
    let root = project["workspaceRoot"]
        .as_str()
        .map(PathBuf::from)
        .filter(|root| root.is_absolute())
        .ok_or_else(|| gone("not_found", "no such project folder".into()))?;
    if !root.is_dir() {
        if let Some(data_dir) = state.api.data_dir() && is_scratch_under_data_dir(project, &root, data_dir) {
            let _ = std::fs::create_dir_all(&root);
        }
        if !root.is_dir() {
            return Err(gone(
                "workspace_missing",
                format!("Workspace folder no longer exists: {}", root.display()),
            ));
        }
    }
    Ok(json(StatusCode::OK, &workspace_read::read(&project_id, root).await))
}
