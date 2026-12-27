//! `/orbit/api/apps` (ADR-076). A real store in a temp folder. Nothing here touches the owner's data.
#[path = "common/api_kit.rs"]
mod api_kit;
mod common;

use api_kit::COOKIE;
use common::http;
use orbit_proxy::api::ApiState;
use serde_json::{Value, json};
use std::net::SocketAddr;
use tempfile::TempDir;

async fn rig() -> (SocketAddr, TempDir) {
    let dir = tempfile::tempdir().unwrap();
    (api_kit::start_with(ApiState::open(dir.path())).await, dir)
}

/// Like `rig`, plus the store itself: a proposal has no HTTP route, so a test makes one the way the helper socket does.
async fn rig_with_store() -> (SocketAddr, TempDir, std::sync::Arc<orbit_store::Store>) {
    let dir = tempfile::tempdir().unwrap();
    let api = ApiState::open(dir.path());
    let store = api.store().unwrap().clone();
    (api_kit::start_with(api).await, dir, store)
}

async fn call(addr: SocketAddr, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
    let origin = format!("http://{addr}");
    let mut headers = vec![("cookie", COOKIE), ("origin", origin.as_str())];
    let raw = body.map(|b| b.to_string().into_bytes());
    if raw.is_some() {
        headers.push(("content-type", "application/json"));
    }
    let resp = http(addr, method, &format!("/orbit/api{path}"), &headers, raw.unwrap_or_default()).await;
    (resp.status.as_u16(), serde_json::from_slice(&resp.body).unwrap_or(Value::Null))
}

fn code(v: &Value) -> &str {
    v["error"]["code"].as_str().unwrap_or("")
}

fn timer() -> Value {
    json!({"name": "Timer", "description": "A timer.", "html": "<p>hi</p>", "canAsk": false})
}

#[tokio::test]
async fn an_app_is_made_read_changed_and_removed_over_http() {
    let (addr, _dir) = rig().await;
    assert_eq!(call(addr, "GET", "/apps", None).await, (200, json!({"items": []})));

    let (status, app) = call(addr, "POST", "/apps", Some(timer())).await;
    assert_eq!(status, 201, "{app}");
    assert_eq!((app["id"].as_str(), app["version"].as_u64(), app["canAsk"].as_bool()), (Some("timer"), Some(1), Some(false)));
    assert!(app.get("html").is_none(), "a create answer has no page");

    let (_, list) = call(addr, "GET", "/apps", None).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 1);
    assert!(list["items"][0].get("html").is_none(), "the list has no page text");

    let (status, page) = call(addr, "GET", "/apps/timer", None).await;
    assert_eq!((status, page["html"].as_str(), page["name"].as_str()), (200, Some("<p>hi</p>"), Some("Timer")));

    let change = json!({"name": "Timer 2", "description": "New.", "html": "<p>v2</p>", "canAsk": true});
    let (status, app) = call(addr, "PUT", "/apps/timer", Some(change)).await;
    assert_eq!((status, app["version"].as_u64(), app["canAsk"].as_bool()), (200, Some(2), Some(true)));

    assert_eq!(call(addr, "DELETE", "/apps/timer", None).await.0, 204);
    let (status, err) = call(addr, "GET", "/apps/timer", None).await;
    assert_eq!((status, code(&err)), (404, "not_found"));
    assert_eq!(call(addr, "DELETE", "/apps/timer", None).await.0, 404);
}

#[tokio::test]
async fn bad_input_gets_a_plain_error() {
    let (addr, _dir) = rig().await;
    let mut outside = timer();
    outside["html"] = json!("<script src=\"https://x.example/a.js\"></script>");
    let (status, err) = call(addr, "POST", "/apps", Some(outside)).await;
    assert_eq!((status, code(&err)), (400, "app_reaches_outside"));

    let mut unknown = timer();
    unknown["extra"] = json!(1);
    assert_eq!(call(addr, "POST", "/apps", Some(unknown)).await.0, 400);

    let (status, err) = call(addr, "GET", "/apps/Not-An-Id", None).await;
    assert_eq!((status, code(&err)), (400, "invalid_id"));
    assert_eq!(call(addr, "GET", "/apps", None).await, (200, json!({"items": []})));
}

#[tokio::test]
async fn notes_are_kept_per_app_over_http() {
    let (addr, _dir) = rig().await;
    call(addr, "POST", "/apps", Some(timer())).await;
    let mut other = timer();
    other["name"] = json!("Other");
    call(addr, "POST", "/apps", Some(other)).await;

    assert_eq!(call(addr, "GET", "/apps/timer/notes/k", None).await, (200, json!({"value": null})));
    assert_eq!(call(addr, "PUT", "/apps/timer/notes/k", Some(json!({"value": "one"}))).await.0, 204);
    assert_eq!(call(addr, "GET", "/apps/timer/notes/k", None).await, (200, json!({"value": "one"})));
    assert_eq!(call(addr, "GET", "/apps/other/notes/k", None).await, (200, json!({"value": null})), "no other app's data");
    assert_eq!(call(addr, "GET", "/apps/timer/notes", None).await, (200, json!({"items": ["k"]})));

    let (status, err) = call(addr, "PUT", "/apps/timer/notes/k", Some(json!({"value": "x".repeat(16_001)}))).await;
    assert_eq!((status, code(&err)), (400, "invalid_input"));
    assert_eq!(call(addr, "PUT", "/apps/gone/notes/k", Some(json!({"value": "x"}))).await.0, 404);

    assert_eq!(call(addr, "DELETE", "/apps/timer/notes/k", None).await.0, 204);
    assert_eq!(call(addr, "GET", "/apps/timer/notes", None).await, (200, json!({"items": []})));
}

#[tokio::test]
async fn a_request_without_the_session_cookie_is_refused() {
    let (addr, _dir) = rig().await;
    let resp = http(addr, "GET", "/orbit/api/apps", &[], Vec::new()).await;
    assert_eq!(resp.status.as_u16(), 401);
}

#[tokio::test]
async fn the_owner_approves_or_rejects_a_proposal_over_http_and_cannot_make_one() {
    let (addr, _dir, store) = rig_with_store().await;
    let propose = |name: &str| {
        store
            .propose_app(orbit_store::NewAppProposal {
                action: orbit_store::ProposalAction::Create,
                app_id: None,
                name: Some(name.into()),
                description: Some("A timer.".into()),
                html: Some("<p>hi</p>".into()),
                can_ask: false,
            })
            .unwrap()
    };
    let (keep, drop) = (propose("Timer"), propose("Clock"));

    let (status, list) = call(addr, "GET", "/app-proposals", None).await;
    assert_eq!((status, list["items"].as_array().map(Vec::len)), (200, Some(2)));
    assert!(list["items"][0].get("html").is_none(), "the list has no page text");
    let (status, one) = call(addr, "GET", &format!("/app-proposals/{}", keep.id), None).await;
    assert_eq!((status, one["html"].as_str(), one["action"].as_str()), (200, Some("<p>hi</p>"), Some("create")));
    assert_eq!(call(addr, "GET", "/apps", None).await, (200, json!({"items": []})), "nothing is an app yet");

    let (status, done) = call(addr, "POST", &format!("/app-proposals/{}/approve", keep.id), None).await;
    assert_eq!((status, done["app"]["id"].as_str()), (200, Some("timer")));
    assert_eq!(call(addr, "POST", &format!("/app-proposals/{}/reject", drop.id), None).await.0, 204);
    assert_eq!(call(addr, "GET", "/app-proposals", None).await, (200, json!({"items": []})));
    assert_eq!(call(addr, "POST", &format!("/app-proposals/{}/approve", keep.id), None).await.0, 404);

    // The window cannot make a proposal: there is no such route.
    assert_eq!(call(addr, "POST", "/app-proposals", Some(json!({"action": "remove", "appId": "timer"}))).await.0, 405);
}

#[tokio::test]
async fn versions_are_listed_read_and_restored_over_http() {
    let (addr, _dir) = rig().await;
    call(addr, "POST", "/apps", Some(timer())).await;
    let change = json!({"name": "Timer 2", "description": "New.", "html": "<p>v2</p>", "canAsk": true});
    call(addr, "PUT", "/apps/timer", Some(change)).await;

    let (status, list) = call(addr, "GET", "/apps/timer/versions", None).await;
    assert_eq!(status, 200);
    let items = list["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[1]["version"], 1);
    assert_eq!(items[1]["current"], false);
    assert!(items[0].get("html").is_none(), "the list has no page");
    assert_eq!((items[0]["version"].clone(), items[0]["name"].clone(), items[0]["canAsk"].clone(), items[0]["source"].clone(), items[0]["current"].clone()), (json!(2), json!("Timer 2"), json!(true), json!("owner"), json!(true)));
    assert!(items[0]["savedAt"].is_i64());

    let (status, v1) = call(addr, "GET", "/apps/timer/versions/1", None).await;
    assert_eq!((status, v1["html"].as_str(), v1["name"].as_str()), (200, Some("<p>hi</p>"), Some("Timer")));
    assert_eq!(call(addr, "GET", "/apps/timer/versions/9", None).await.0, 404);
    assert_eq!(call(addr, "GET", "/apps/gone/versions", None).await.0, 404);

    let (status, app) = call(addr, "POST", "/apps/timer/restore", Some(json!({"version": 1}))).await;
    assert_eq!((status, app["version"].as_u64(), app["name"].as_str(), app["canAsk"].as_bool()), (200, Some(3), Some("Timer"), Some(false)));
    let (_, page) = call(addr, "GET", "/apps/timer", None).await;
    assert_eq!(page["html"], "<p>hi</p>");
    let (_, list) = call(addr, "GET", "/apps/timer/versions", None).await;
    assert_eq!((list["items"][0]["version"].clone(), list["items"][0]["source"].clone()), (json!(3), json!("restore")));
    assert_eq!(call(addr, "POST", "/apps/timer/restore", Some(json!({"version": 99}))).await.0, 404);
    assert_eq!(call(addr, "POST", "/apps/timer/restore", Some(json!({"version": 1, "x": 1}))).await.0, 400);
}
