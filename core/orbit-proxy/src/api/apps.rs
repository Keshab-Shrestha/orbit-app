//! Apps (ADR-076): small pages that an agent writes, kept in `orbit-store`. These routes only store and read.
//! The window runs a page in a locked web view; the host checks a page and asks the owner before it calls the write routes.
use super::{ApiError, blocking, items, json, read_json};
use crate::state::ProxyState;
use axum::{
    Router,
    body::Body,
    extract::{Path, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use http_body_util::{BodyExt, Limited};
use std::time::Duration;
use orbit_store::{AppRestore, AppUpdate, NewApp};
use serde::Deserialize;
use serde_json::json as json_value;

pub fn routes() -> Router<ProxyState> {
    Router::new()
        .route("/apps", get(list).post(create))
        .route("/apps/{id}", get(one).put(update).delete(remove))
        .route("/apps/{id}/versions", get(version_list))
        .route("/apps/{id}/versions/{n}", get(version_one))
        .route("/apps/{id}/restore", post(restore))
        .route("/apps/{id}/notes", get(note_keys))
        .route("/apps/{id}/notes/{key}", get(note_get).put(note_set).delete(note_remove))
        // The window is the owner's side of an agent proposal. No route makes a proposal: only the helper socket does (ADR-076).
        .route("/app-proposals", get(proposal_list))
        .route("/app-proposals/{id}", get(proposal_one))
        .route("/app-proposals/{id}/approve", post(proposal_approve))
        .route("/app-proposals/{id}/reject", post(proposal_reject))
}

// Remote artifact cards use the paired environment's explicit bearer credential. Cookies and all other
// Orbit data routes retain the existing same-origin guard.
pub(super) async fn access(State(state): State<ProxyState>, req: Request, next: Next) -> Response {
    let preflight = req.method() == Method::OPTIONS;
    let bearer = req.headers().get(header::AUTHORIZATION)
        .filter(|value| value.to_str().is_ok_and(|value| value.starts_with("Bearer ")));
    if !preflight && bearer.is_none() {
        return super::guard(State(state), req, next).await;
    }

    let remote_origin = req.headers().get(header::ORIGIN).cloned();
    let mut response = if let Some(auth) = bearer {
        match artifact_session(&state, req.headers(), auth, artifact_scope(req.method())).await {
            Ok(()) => next.run(req).await,
            Err(err) => err.into_response(),
        }
    } else {
        StatusCode::NO_CONTENT.into_response()
    };
    if let Some(origin) = remote_origin {
        let headers = response.headers_mut();
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        headers.insert(header::VARY, HeaderValue::from_static("Origin"));
        headers.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, POST, PUT, DELETE, OPTIONS"));
        headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("Authorization, Content-Type"));
        // No credentialed CORS. The browser never sends cookies for requests to another environment.
    }
    response
}

fn artifact_scope(method: &Method) -> &'static str {
    if matches!(*method, Method::GET | Method::HEAD) { "orchestration:read" }
    else { "orchestration:operate" }
}

async fn artifact_session(
    state: &ProxyState, headers: &HeaderMap, auth: &HeaderValue, scope: &str,
) -> Result<(), ApiError> {
    let unavailable = || ApiError::new(StatusCode::BAD_GATEWAY, "sidecar_unavailable", "Could not verify the environment session.");
    let host = headers.get(header::HOST).ok_or_else(unavailable)?;
    let uri = state.upstream.http_uri("/api/auth/session").map_err(|_| unavailable())?;
    let request = hyper::Request::builder().method("GET").uri(uri)
        .header(header::HOST, host).header(header::AUTHORIZATION, auth)
        .body(Limited::new(Body::empty(), 1024)).map_err(|_| unavailable())?;
    let (status, body) = tokio::time::timeout(Duration::from_secs(5), async {
        let response = state.client.request(request).await.map_err(|_| unavailable())?;
        let status = response.status();
        let body = Limited::new(response.into_body(), 64 * 1024).collect().await.map_err(|_| unavailable())?.to_bytes();
        Ok::<_, ApiError>((status, body))
    }).await.map_err(|_| unavailable())??;
    let session: serde_json::Value = serde_json::from_slice(&body).map_err(|_| unavailable())?;
    if !status.is_success() || session["authenticated"] != true || session["sessionMethod"] != "bearer-access-token" {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "unauthorized", "Pair or reconnect this environment to open its artifacts."));
    }
    let permissions = session.get("permissions").unwrap_or(&session["scopes"]);
    if !permissions.as_array().is_some_and(|entries| entries.iter().any(|entry| entry == scope)) {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "forbidden_scope", "This environment connection does not grant artifact access."));
    }
    Ok(())
}

async fn proposal_list(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.list_app_proposals()).await?))
}

async fn proposal_one(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.get_app_proposal(&id)).await?))
}

/// Makes the change now. The answer is `{"app": App}` or `{"app": null}` after a remove.
async fn proposal_approve(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    let app = blocking(&state, move |s| s.approve_app_proposal(&id)).await?;
    Ok(json(StatusCode::OK, &json_value!({ "app": app })))
}

async fn proposal_reject(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.reject_app_proposal(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoteValue {
    value: String,
}

async fn list(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.list_apps()).await?))
}

async fn one(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.get_app_page(&id)).await?))
}

async fn create(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: NewApp = read_json(&headers, body).await?;
    Ok(json(StatusCode::CREATED, &blocking(&state, move |s| s.create_app(input)).await?))
}

async fn update(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: AppUpdate = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.update_app(&id, input)).await?))
}

async fn version_list(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, move |s| s.list_app_versions(&id)).await?))
}

async fn version_one(State(state): State<ProxyState>, Path((id, n)): Path<(String, u32)>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.get_app_version(&id, n)).await?))
}

/// Makes version `n` the current app as a new version. The answer is the app.
async fn restore(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: AppRestore = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.restore_app(&id, input.version)).await?))
}

async fn remove(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.delete_app(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn note_keys(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, move |s| s.app_note_keys(&id)).await?))
}

async fn note_get(State(state): State<ProxyState>, Path((id, key)): Path<(String, String)>) -> Result<Response, ApiError> {
    let value = blocking(&state, move |s| s.app_note_get(&id, &key)).await?;
    Ok(json(StatusCode::OK, &json_value!({ "value": value })))
}

async fn note_set(State(state): State<ProxyState>, Path((id, key)): Path<(String, String)>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: NoteValue = read_json(&headers, body).await?;
    blocking(&state, move |s| s.app_note_set(&id, &key, &input.value)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn note_remove(State(state): State<ProxyState>, Path((id, key)): Path<(String, String)>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.app_note_remove(&id, &key)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
