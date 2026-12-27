//! `/orbit/api/preferences` (ADR-164). A real store in a temp folder. Nothing here touches the owner's data.
#[path = "common/api_kit.rs"]
mod api_kit;
mod common;

use api_kit::COOKIE;
use common::http;
use orbit_proxy::api::ApiState;
use serde_json::{Value, json};
use std::net::SocketAddr;

async fn call(addr: SocketAddr, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
    let origin = format!("http://{addr}");
    let mut headers = vec![("cookie", COOKIE), ("origin", origin.as_str())];
    if body.is_some() {
        headers.push(("content-type", "application/json"));
    }
    let bytes = body.map(|b| b.to_string().into_bytes()).unwrap_or_default();
    let resp = http(addr, method, &format!("/orbit/api{path}"), &headers, bytes).await;
    (resp.status.as_u16(), serde_json::from_slice(&resp.body).unwrap_or(Value::Null))
}

#[tokio::test]
async fn the_window_reads_and_merges_its_preferences() {
    let dir = tempfile::tempdir().unwrap();
    let addr = api_kit::start_with(ApiState::open(dir.path())).await;
    assert_eq!(call(addr, "GET", "/preferences", None).await, (200, json!({"values": {}, "revision": 0})));
    assert_eq!(call(addr, "GET", "/preferences/problems", None).await, (200, json!({"items": []})));

    let put = |v: Value| call(addr, "PUT", "/preferences", Some(json!({"values": v})));
    assert_eq!(put(json!({"orbit:theme": "\"dark\"", "orbit:rail": "[1,2]"})).await, (200, json!({"revision": 1})));
    assert_eq!(put(json!({"orbit:rail": null, "orbit:w": "300"})).await, (200, json!({"revision": 2})));
    assert_eq!(call(addr, "GET", "/preferences", None).await, (200, json!({"values": {"orbit:theme": "\"dark\"", "orbit:w": "300"}, "revision": 2})));
    let on_disk: Value = serde_json::from_str(&std::fs::read_to_string(dir.path().join("preferences.json")).unwrap()).unwrap();
    assert_eq!(on_disk["schema"], 1);

    let (status, body) = put(json!({"orbit:ok": "1", "bad key": "1"})).await;
    assert_eq!((status, body["error"]["code"].as_str()), (400, Some("invalid_input")));
    assert!(body["error"]["message"].as_str().unwrap().contains("bad key"));
    let (status, body) = put(json!({"orbit:n": 5})).await;
    assert_eq!((status, body["error"]["code"].as_str()), (400, Some("invalid_body")));
    let (status, body) = call(addr, "PUT", "/preferences", Some(json!({"values": {}, "more": 1}))).await;
    assert_eq!((status, body["error"]["code"].as_str()), (400, Some("invalid_body")));
    assert_eq!(call(addr, "GET", "/preferences", None).await.1["revision"], 2);
}

#[tokio::test]
async fn a_hand_edit_shows_up_and_a_bad_edit_is_listed() {
    let dir = tempfile::tempdir().unwrap();
    let api = ApiState::open(dir.path());
    let store = api.store().unwrap().clone();
    let addr = api_kit::start_with(api).await;
    call(addr, "PUT", "/preferences", Some(json!({"values": {"orbit:a": "1"}}))).await;

    std::fs::write(dir.path().join("preferences.json"), r#"{"schema":1,"values":{"orbit:a":"2"}}"#).unwrap();
    store.poll_preferences();
    assert_eq!(call(addr, "GET", "/preferences", None).await, (200, json!({"values": {"orbit:a": "2"}, "revision": 2})));

    std::fs::write(dir.path().join("preferences.json"), "{oops").unwrap();
    store.poll_preferences();
    let (status, body) = call(addr, "GET", "/preferences/problems", None).await;
    assert_eq!((status, body["items"].as_array().map(Vec::len)), (200, Some(1)));
    assert!(body["items"][0]["problem"].as_str().is_some());
    assert_eq!(call(addr, "GET", "/preferences", None).await.1["values"]["orbit:a"], "2");
}

#[tokio::test]
async fn the_routes_need_the_sign_in() {
    let dir = tempfile::tempdir().unwrap();
    let addr = api_kit::start_with(ApiState::open(dir.path())).await;
    let resp = http(addr, "GET", "/orbit/api/preferences", &[], Vec::new()).await;
    assert_eq!(resp.status.as_u16(), 401);
}
