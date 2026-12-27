//! Kit for the `/orbit/api` tests and the web contract example: a fake sidecar that only knows the
//! sign-in check, and the real proxy with a real store in front of it. Include it with `#[path]`.
#![allow(dead_code)]
use axum::{Router, body::Bytes, extract::State, http::{HeaderMap, StatusCode}, routing::{get, post}};
use orbit_proxy::{api::ApiState, computer::ComputerHub, state::ProxyState, upstream::Upstream};
use serde_json::{Value, json};
use std::{net::SocketAddr, path::Path, sync::{Arc, Mutex}};
use tokio::net::TcpListener;

pub const COOKIE: &str = "orbit_session=good";

async fn session(headers: HeaderMap) -> ([(&'static str, &'static str); 1], String) {
    let ok = headers.get("cookie").is_some_and(|c| c == COOKIE);
    let permissions = match headers.get("authorization").and_then(|value| value.to_str().ok()) {
        Some("Bearer fixture-read") => Some(vec!["orchestration:read"]),
        Some("Bearer fixture-operate") => Some(vec!["orchestration:read", "orchestration:operate"]),
        _ => None,
    };
    let body = if let Some(permissions) = permissions {
        json!({"authenticated": true, "sessionMethod": "bearer-access-token", "permissions": permissions})
    } else {
        // Mirror the owner session returned by the desktop sidecar. Restricted
        // bearer tokens above still model separate read and operate grants.
        let owner = ["orchestration:read","orchestration:operate","diagnostics:read",
            "access:read","access:write","filesystem:read","settings:write","providers:manage","environment:maintain"];
        json!({"authenticated": ok, "sessionMethod": "browser-session-cookie",
            "permissions":if ok {&owner[..]} else {&[]}})
    };
    ([("content-type", "application/json")], body.to_string())
}

/// The projects of the fake sidecar: the same two routes as the real one (`GET /api/projects`, `POST /api/projects/mutate`).
/// A project whose title holds `busy` refuses a delete, like a project that still has chats.
pub type FakeProjects = Arc<Mutex<Vec<Value>>>;

fn signed_in(headers: &HeaderMap) -> bool {
    headers.get("cookie").is_some_and(|c| c == COOKIE)
}

type Reply = (StatusCode, [(&'static str, &'static str); 1], String);

fn reply(status: StatusCode, body: &Value) -> Reply {
    (status, [("content-type", "application/json")], body.to_string())
}

async fn projects_get(State(rows): State<FakeProjects>, headers: HeaderMap) -> Reply {
    if !signed_in(&headers) {
        return reply(StatusCode::UNAUTHORIZED, &Value::Null);
    }
    reply(StatusCode::OK, &json!({"projects": *rows.lock().unwrap(), "updatedAt": "2026-11-14T00:00:00.000Z"}))
}

async fn projects_mutate(State(rows): State<FakeProjects>, headers: HeaderMap, raw: Bytes) -> Reply {
    if !signed_in(&headers) || !headers.contains_key("origin") {
        return reply(StatusCode::UNAUTHORIZED, &Value::Null);
    }
    let body: Value = serde_json::from_slice(&raw).unwrap_or(Value::Null);
    let mut rows = rows.lock().unwrap();
    let id = body["projectId"].as_str().unwrap_or_default().to_owned();
    match body["type"].as_str() {
        Some("project.create") => {
            let project = json!({"id": id, "title": body["title"], "workspaceRoot": body["workspaceRoot"], "defaultModelSelection": null,
                "scripts": [], "archivedAt": null, "createdAt": "2026-11-14T00:00:00.000Z", "updatedAt": "2026-11-14T00:00:00.000Z", "deletedAt": null});
            rows.push(project.clone());
            reply(StatusCode::OK, &project)
        }
        Some("project.update") => match rows.iter_mut().find(|p| p["id"] == id.as_str()) {
            Some(p) => {
                if let Some(title) = body.get("title") {
                    p["title"] = title.clone();
                }
                if let Some(archived) = body["archived"].as_bool() {
                    p["archivedAt"] = if archived { json!("2026-11-14T01:00:00.000Z") } else { Value::Null };
                }
                reply(StatusCode::OK, p)
            }
            None => reply(StatusCode::BAD_REQUEST, &Value::Null),
        },
        Some("project.delete") => match rows.iter().position(|p| p["id"] == id.as_str()) {
            Some(i) if rows[i]["title"].as_str().is_some_and(|t| t.contains("busy")) => reply(StatusCode::BAD_REQUEST, &Value::Null),
            Some(i) => reply(StatusCode::OK, &rows.remove(i)),
            None => reply(StatusCode::BAD_REQUEST, &Value::Null),
        },
        _ => reply(StatusCode::BAD_REQUEST, &Value::Null),
    }
}

/// Start the fake sidecar and the proxy. The store lives in `data_dir`. Returns the proxy address.
/// Any other path reaches the sidecar and gets `418 forwarded`, so a test can see what was not claimed.
pub async fn start(data_dir: &Path) -> SocketAddr {
    start_with(ApiState::open(data_dir)).await
}

/// Like [`start_with`], and the usage observer runs (ADR-030): `dashboard/status.usage` is true.
pub async fn start_observed(api: ApiState) -> SocketAddr {
    start_inner(api, true, None).await
}

pub async fn start_with(api: ApiState) -> SocketAddr {
    start_inner(api, false, None).await
}

/// Like [`start_with`], with a computer hub that the test made (the hub keeps the test's own driver and timeout).
pub async fn start_with_hub(api: ApiState, hub: ComputerHub) -> SocketAddr {
    start_inner(api, false, Some(hub)).await
}

async fn start_inner(api: ApiState, observe: bool, hub: Option<ComputerHub>) -> SocketAddr {
    let sidecar = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream = sidecar.local_addr().unwrap();
    let app = Router::new()
        .route("/api/auth/session", get(session))
        .route("/api/projects", get(projects_get))
        .route("/api/projects/mutate", post(projects_mutate))
        .with_state(FakeProjects::default())
        .fallback(|| async { (axum::http::StatusCode::IM_A_TEAPOT, "forwarded") });
    tokio::spawn(async move { axum::serve(sidecar, app).await.unwrap() });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let mut state = ProxyState::new(Upstream::parse_loopback(&format!("http://{upstream}")).unwrap(), Vec::new()).with_api(api);
    if let Some(hub) = hub {
        state = state.with_computer(hub);
    }
    if observe {
        state = state.with_usage();
    }
    tokio::spawn(async move {
        let _ = orbit_proxy::serve(listener, state, std::future::pending()).await;
    });
    addr
}
