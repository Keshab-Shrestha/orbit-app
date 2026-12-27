//! `/orbit/api` Home dashboard and reply drafts (ADR-028). A real store in a temp dir and a fake sidecar (sign-in only).
//! A draft has no route that makes it (no message channel exists), so a test seeds it through the store handle, as the
//! writer of a later milestone will. Nothing here touches the owner's data.
#[path = "common/api_kit.rs"]
mod api_kit;
mod common;

use api_kit::COOKIE;
use common::http;
use orbit_proxy::api::ApiState;
use orbit_store::{NewReplyDraft, ReplyDraft, Store};
use serde_json::{Value, json};
use std::{net::SocketAddr, sync::Arc};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

struct Rig {
    addr: SocketAddr,
    store: Arc<Store>,
    dir: TempDir,
}

async fn rig() -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let api = ApiState::open(dir.path());
    let store = api.store().unwrap().clone();
    Rig { addr: api_kit::start_with(api).await, store, dir }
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

fn seed_draft(store: &Store, from: &str, message: &str, text: &str) -> ReplyDraft {
    store.create_reply_draft(serde_json::from_value::<NewReplyDraft>(json!({"channel": "Telegram", "from": from, "message": message, "text": text})).unwrap()).unwrap()
}

#[tokio::test]
async fn an_empty_store_answers_zero_counts_no_usage_and_no_notice() {
    let r = rig().await;
    let (status, stats) = call(r.addr, "GET", "/dashboard/stats", None).await;
    assert_eq!(status, 200);
    assert_eq!(
        stats,
        json!({
            "agents": 0,
            "tasks": {"queued": 0, "running": 0, "needsYou": 0, "held": 0, "done": 0, "failed": 0, "doneToday": 0, "failedWeek": 0},
            "plansWaiting": 0, "repliesWaiting": 0, "needsYou": 0,
            "automations": {"workflows": 0, "workflowsOn": 0, "routines": 0, "routinesActive": 0},
            "memory": {"facts": 0, "episodes": 0, "notes": 0, "suggestionsOpen": 0},
            "runner": {"available": false},
            "usage": null
        })
    );
    let (status, body) = call(r.addr, "GET", "/dashboard/status", None).await;
    assert_eq!((status, body["usage"].clone()), (200, json!(false)));
    assert!(body["git"].is_boolean(), "git is true when a git program runs on this Mac");
    assert_eq!(call(r.addr, "GET", "/dashboard/needs-you", None).await, (200, json!({"items": []})));
    assert_eq!(call(r.addr, "GET", "/dashboard/notices", None).await, (200, json!({"items": []})), "no demo notice");
    let (status, brief) = call(r.addr, "GET", "/dashboard/brief", None).await;
    assert_eq!(status, 200);
    assert_eq!(brief["lines"][0], "Nothing needs you now.");
    assert_eq!(brief["lines"].as_array().unwrap().last().unwrap(), "Usage: not connected yet.");
    assert!(brief["generatedAt"].as_str().unwrap().ends_with('Z'));
}

#[tokio::test]
async fn the_dashboard_follows_what_the_other_routes_make() {
    let r = rig().await;
    let (_, agent) = call(r.addr, "POST", "/agents", Some(json!({"name": "Pip", "role": "T"}))).await;
    let (_, task) = call(r.addr, "POST", "/tasks", Some(json!({"title": "Order paper"}))).await;
    call(r.addr, "POST", "/workflows", Some(json!({"name": "W", "trigger": {"kind": "manual"}}))).await;
    call(r.addr, "POST", "/memory/items", Some(json!({"text": "a fact"}))).await;
    seed_draft(&r.store, "Mira", "m", "t");
    let (_, stats) = call(r.addr, "GET", "/dashboard/stats", None).await;
    assert_eq!(stats["agents"], 1);
    assert_eq!(stats["tasks"]["queued"], 1);
    assert_eq!((stats["plansWaiting"].clone(), stats["repliesWaiting"].clone(), stats["needsYou"].clone()), (json!(0), json!(1), json!(1)));
    assert_eq!((stats["automations"]["workflowsOn"].clone(), stats["memory"]["facts"].clone()), (json!(1), json!(1)));
    let _ = (agent, task);
    let (_, needs) = call(r.addr, "GET", "/dashboard/needs-you", None).await;
    let kinds: Vec<&str> = needs["items"].as_array().unwrap().iter().map(|i| i["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["reply"]);
    // The scheduler notice, a real one.
    let (_, notices) = call(r.addr, "GET", "/dashboard/notices", None).await;
    let ids: Vec<&str> = notices["items"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["runner-off"]);
}

#[tokio::test]
async fn a_notice_can_be_dismissed_and_the_dismissal_is_kept() {
    let r = rig().await;
    call(r.addr, "POST", "/workflows", Some(json!({"name": "W", "trigger": {"kind": "manual"}}))).await;
    assert_eq!(call(r.addr, "POST", "/dashboard/notices/nope/dismiss", None).await.0, 404);
    assert_eq!(call(r.addr, "POST", "/dashboard/notices/tasks-failed%3A3/dismiss", None).await.0, 404, "only a current notice");
    assert_eq!(call(r.addr, "POST", "/dashboard/notices/runner-off/dismiss", None).await, (204, Value::Null));
    assert_eq!(call(r.addr, "GET", "/dashboard/notices", None).await.1, json!({"items": []}));
    let again = api_kit::start_with(ApiState::open(r.dir.path())).await;
    assert_eq!(call(again, "GET", "/dashboard/notices", None).await.1, json!({"items": []}), "kept in the file");
}

#[tokio::test]
async fn a_draft_is_listed_edited_inserted_and_dismissed() {
    let r = rig().await;
    assert_eq!(call(r.addr, "GET", "/replies/status", None).await, (200, json!({"channels": true, "drafting": false})));
    assert_eq!(call(r.addr, "GET", "/replies", None).await, (200, json!({"items": []})));
    let d = seed_draft(&r.store, "Mira", "Can you move Friday?", "Friday works.");
    let (status, list) = call(r.addr, "GET", "/replies", None).await;
    assert_eq!(status, 200);
    assert_eq!(
        list["items"][0],
        json!({"id": d.id, "channel": "Telegram", "from": "Mira", "message": "Can you move Friday?", "text": "Friday works.", "state": "proposed", "createdAt": list["items"][0]["createdAt"], "decidedAt": null})
    );
    let (status, edited) = call(r.addr, "PATCH", &format!("/replies/{}", d.id), Some(json!({"text": "Friday is fine."}))).await;
    assert_eq!((status, edited["text"].clone()), (200, json!("Friday is fine.")));
    let (status, inserted) = call(r.addr, "POST", &format!("/replies/{}/insert", d.id), None).await;
    assert_eq!((status, inserted["state"].clone(), inserted["text"].clone()), (200, json!("inserted"), json!("Friday is fine.")), "insert gives the text back");
    assert!(inserted["decidedAt"].as_str().is_some());
    for (method, path, body) in [
        ("POST", format!("/replies/{}/insert", d.id), None),
        ("POST", format!("/replies/{}/dismiss", d.id), None),
        ("PATCH", format!("/replies/{}", d.id), Some(json!({"text": "late"}))),
    ] {
        let (status, e) = call(r.addr, method, &path, body).await;
        assert_eq!((status, code(&e)), (409, "already_decided"), "{method} {path}");
    }
    let other = seed_draft(&r.store, "Dev", "m", "t");
    assert_eq!(call(r.addr, "POST", &format!("/replies/{}/dismiss", other.id), None).await.1["state"], "dismissed");
    let none = "00000000-0000-4000-8000-000000000000";
    assert_eq!(call(r.addr, "POST", &format!("/replies/{none}/insert"), None).await.0, 404);
    assert_eq!(code(&call(r.addr, "POST", "/replies/not-an-id/insert", None).await.1), "invalid_id");
    // There is no route that makes a draft or deletes one by id.
    assert_eq!(call(r.addr, "POST", "/replies", Some(json!({"channel": "x", "message": "m", "text": "t"}))).await.0, 405);
    assert_eq!(call(r.addr, "DELETE", &format!("/replies/{}", d.id), None).await.0, 405);
}

#[tokio::test]
async fn clear_deletes_decided_drafts_for_good_and_keeps_the_waiting_ones() {
    let r = rig().await;
    let waiting = seed_draft(&r.store, "W", "msg-waiting-31", "txt-waiting-31");
    let done = seed_draft(&r.store, "D", "msg-done-31", "txt-done-31");
    call(r.addr, "POST", &format!("/replies/{}/insert", done.id), None).await;
    assert_eq!(call(r.addr, "POST", "/replies/clear", Some(json!({"scope": "decided"}))).await, (204, Value::Null));
    let (_, list) = call(r.addr, "GET", "/replies", None).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 1);
    assert_eq!(list["items"][0]["id"], json!(waiting.id));
    // The file and its log hold no text of the deleted draft.
    let mut bytes = std::fs::read(r.dir.path().join("orbit.sqlite")).unwrap();
    bytes.extend(std::fs::read(r.dir.path().join("orbit.sqlite-wal")).unwrap_or_default());
    let holds = |needle: &str| bytes.windows(needle.len()).any(|w| w == needle.as_bytes());
    assert!(!holds("txt-done-31") && !holds("msg-done-31"));
    assert!(holds("txt-waiting-31"));
    let (s, e) = call(r.addr, "POST", "/replies/clear", Some(json!({"scope": "everything"}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_body"));
    let (s, e) = call(r.addr, "POST", "/replies/clear", Some(json!({}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_body"), "a clear without a scope is refused, never a default");
    assert_eq!(call(r.addr, "POST", "/replies/clear", Some(json!({"scope": "all"}))).await.0, 204);
    assert_eq!(call(r.addr, "GET", "/replies", None).await.1, json!({"items": []}));
}

#[tokio::test]
async fn no_error_repeats_a_draft_or_a_message() {
    let r = rig().await;
    let secret = "private-draft-words-77";
    let d = seed_draft(&r.store, "Mira", secret, secret);
    let big = "x".repeat(20_001);
    let (s, e) = call(r.addr, "PATCH", &format!("/replies/{}", d.id), Some(json!({"text": big, "extra": secret}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_body"));
    assert!(!e.to_string().contains(secret), "{e}");
    let (s, e) = call(r.addr, "PATCH", &format!("/replies/{}", d.id), Some(json!({"text": "  "}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_input"));
    assert!(!e.to_string().contains(secret), "{e}");
    let (s, e) = call(r.addr, "PATCH", &format!("/replies/{}", d.id), Some(json!({"text": 5}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_body"));
    assert!(!e.to_string().contains(secret), "{e}");
}

#[tokio::test]
async fn the_local_backup_says_it_is_not_connected_and_the_workspace_says_it_is_read_only() {
    let r = rig().await;
    assert_eq!(call(r.addr, "GET", "/local-backup/status", None).await, (200, json!({"available": false})));
    assert_eq!(call(r.addr, "GET", "/workspace/status", None).await, (200, json!({"available": true, "readOnly": true})));
    assert_eq!(call(r.addr, "GET", "/workspace", None).await.0, 404);
    assert_eq!(call(r.addr, "GET", "/local-backup", None).await.0, 404);
}

#[tokio::test]
async fn every_new_route_needs_a_session_and_a_write_needs_the_page_origin() {
    let r = rig().await;
    let any = "00000000-0000-4000-8000-000000000000";
    let routes = [
        ("GET", "/dashboard/status".to_owned()),
        ("GET", "/dashboard/stats".to_owned()),
        ("GET", "/dashboard/needs-you".to_owned()),
        ("GET", "/dashboard/brief".to_owned()),
        ("GET", "/dashboard/notices".to_owned()),
        ("POST", "/dashboard/notices/runner-off/dismiss".to_owned()),
        ("GET", "/replies".to_owned()),
        ("GET", "/replies/status".to_owned()),
        ("PATCH", format!("/replies/{any}")),
        ("POST", format!("/replies/{any}/insert")),
        ("POST", format!("/replies/{any}/dismiss")),
        ("POST", "/replies/clear".to_owned()),
        ("GET", "/local-backup/status".to_owned()),
        ("GET", "/workspace/status".to_owned()),
    ];
    let origin = format!("http://{}", r.addr);
    let draft = seed_draft(&r.store, "Mira", "m", "kept-text");
    for (method, path) in routes {
        let full = format!("/orbit/api{path}");
        let json_type = ("content-type", "application/json");
        let unsigned = http(r.addr, method, &full, &[("origin", origin.as_str()), json_type], b"{}".to_vec()).await;
        assert_eq!(unsigned.status, 401, "{method} {path} without a session");
        if method != "GET" {
            let foreign = http(r.addr, method, &full, &[("cookie", COOKIE), ("origin", "http://evil.test"), json_type], b"{\"scope\":\"all\"}".to_vec()).await;
            assert_eq!(foreign.status, 403, "{method} {path} from a foreign origin");
            let bare = http(r.addr, method, &full, &[("cookie", COOKIE), json_type], b"{\"scope\":\"all\"}".to_vec()).await;
            assert_eq!(bare.status, 403, "{method} {path} without an origin");
        }
    }
    let (_, list) = call(r.addr, "GET", "/replies", None).await;
    assert_eq!((list["items"].as_array().unwrap().len(), list["items"][0]["id"].clone()), (1, json!(draft.id)), "no refused call changed data");
}

#[tokio::test]
async fn drafts_and_dismissals_survive_a_restart() {
    let r = rig().await;
    let d = seed_draft(&r.store, "Mira", "m", "t");
    call(r.addr, "POST", &format!("/replies/{}/insert", d.id), None).await;
    let again = api_kit::start_with(ApiState::open(r.dir.path())).await;
    assert_eq!(call(again, "GET", "/replies", None).await.1["items"][0]["state"], "inserted");
}

async fn read_until(stream: &mut tokio::net::TcpStream, seen: &mut String, needle: &str) {
    let mut buf = [0u8; 4096];
    while !seen.contains(needle) {
        let n = tokio::time::timeout(std::time::Duration::from_secs(5), stream.read(&mut buf)).await.expect("timeout").unwrap();
        assert!(n > 0, "stream closed; got: {seen}");
        seen.push_str(&String::from_utf8_lossy(&buf[..n]));
    }
}

#[tokio::test]
async fn reply_and_dashboard_changes_reach_the_event_stream() {
    let r = rig().await;
    call(r.addr, "POST", "/workflows", Some(json!({"name": "W", "trigger": {"kind": "manual"}}))).await;
    let mut stream = tokio::net::TcpStream::connect(r.addr).await.unwrap();
    stream.write_all(format!("GET /orbit/api/events HTTP/1.1\r\nHost: {}\r\nCookie: {COOKIE}\r\n\r\n", r.addr).as_bytes()).await.unwrap();
    let mut seen = String::new();
    read_until(&mut stream, &mut seen, "event: ready").await;
    let d = seed_draft(&r.store, "Mira", "m", "t");
    call(r.addr, "PATCH", &format!("/replies/{}", d.id), Some(json!({"text": "t2"}))).await;
    call(r.addr, "POST", &format!("/replies/{}/insert", d.id), None).await;
    call(r.addr, "POST", "/dashboard/notices/runner-off/dismiss", None).await;
    call(r.addr, "POST", "/replies/clear", Some(json!({"scope": "decided"}))).await;
    read_until(&mut stream, &mut seen, r#"data: {"collection":"replies","kind":"deleted"}"#).await;
    let kinds: Vec<String> = seen
        .lines()
        .filter_map(|l| l.strip_prefix("data: "))
        .filter(|d| d.contains("collection"))
        .map(|d| {
            let v: Value = serde_json::from_str(d).unwrap();
            format!("{}/{}", v["collection"].as_str().unwrap(), v["kind"].as_str().unwrap())
        })
        .collect();
    assert_eq!(kinds, ["replies/created", "replies/updated", "replies/updated", "dashboard/updated", "replies/deleted"]);
}
