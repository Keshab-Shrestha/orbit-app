//! `/orbit/api`: auth, origin rules, validation, agents, tasks, events. A real store in a temp dir.
//! A fake sidecar answers the sign-in check. Nothing here touches the owner's data.
#[path = "common/api_kit.rs"]
mod api_kit;
mod common;

use api_kit::COOKIE;
use common::http;
use orbit_proxy::api::ApiState;
use serde_json::{Value, json};
use std::net::SocketAddr;
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

struct Rig {
    addr: SocketAddr,
    dir: TempDir,
}

async fn rig() -> Rig {
    let dir = tempfile::tempdir().unwrap();
    Rig { addr: api_kit::start(dir.path()).await, dir }
}

/// One signed-in, same-origin call. Returns the status and the JSON body (`Null` for no body).
async fn call(addr: SocketAddr, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
    let origin = format!("http://{addr}");
    let mut headers = vec![("cookie", COOKIE), ("origin", origin.as_str())];
    let raw = body.map(|b| b.to_string().into_bytes());
    if raw.is_some() {
        headers.push(("content-type", "application/json"));
    }
    let resp = http(addr, method, &format!("/orbit/api{path}"), &headers, raw.unwrap_or_default()).await;
    let value = serde_json::from_slice(&resp.body).unwrap_or(Value::Null);
    (resp.status.as_u16(), value)
}

fn code(v: &Value) -> &str {
    v["error"]["code"].as_str().unwrap_or("")
}

async fn make_agent(addr: SocketAddr, name: &str) -> Value {
    let (status, agent) = call(addr, "POST", "/agents", Some(json!({"name": name, "role": "Tester"}))).await;
    assert_eq!(status, 201, "{agent}");
    agent
}

#[tokio::test]
async fn health_is_open_and_says_the_version() {
    let r = rig().await;
    let resp = http(r.addr, "GET", "/orbit/api/health", &[], vec![]).await;
    assert_eq!(resp.status, 200);
    assert_eq!(resp.headers["orbit-api-version"], "1");
    assert_eq!(resp.headers["cache-control"], "no-store");
    assert_eq!(serde_json::from_slice::<Value>(&resp.body).unwrap(), json!({"api": 1, "store": "ready"}));
}

#[tokio::test]
async fn the_sign_in_and_the_origin_are_checked() {
    let r = rig().await;
    let origin = format!("http://{}", r.addr);
    let get = |headers: Vec<(&'static str, &'static str)>| {
        let addr = r.addr;
        async move { http(addr, "GET", "/orbit/api/agents", &headers, vec![]).await }
    };
    assert_eq!(get(vec![]).await.status, 401);
    assert_eq!(get(vec![("cookie", "orbit_session=bad")]).await.status, 401);
    assert_eq!(get(vec![("cookie", COOKIE), ("origin", "http://evil.test")]).await.status, 403);
    assert_eq!(get(vec![("cookie", COOKIE), ("sec-fetch-site", "cross-site")]).await.status, 403);
    let ok = get(vec![("cookie", COOKIE)]).await; // a same-origin read has no Origin header
    assert_eq!(ok.status, 200);
    assert_eq!(serde_json::from_slice::<Value>(&ok.body).unwrap(), json!({"items": []}));
    // A write without Origin, or with a foreign one, is refused before the body is read.
    let body = br#"{"name":"x","role":"r"}"#.to_vec();
    for headers in [vec![("cookie", COOKIE), ("content-type", "application/json")], vec![("cookie", COOKIE), ("origin", "http://evil.test"), ("content-type", "application/json")]] {
        let resp = http(r.addr, "POST", "/orbit/api/agents", &headers, body.clone()).await;
        assert_eq!((resp.status.as_u16(), code(&serde_json::from_slice(&resp.body).unwrap())), (403, "forbidden_origin"));
    }
    let unsigned = http(r.addr, "POST", "/orbit/api/agents", &[("origin", origin.as_str()), ("content-type", "application/json")], body).await;
    assert_eq!(unsigned.status, 401);
    let (_, list) = call(r.addr, "GET", "/agents", None).await;
    assert_eq!(list, json!({"items": []}), "no refused call changed data");
}

#[tokio::test]
async fn only_scoped_bearer_sessions_can_access_artifacts_from_another_origin() {
    let r = rig().await;
    let origin = ("origin", "http://127.0.0.1:49999");
    let path = "/orbit/api/apps";
    let preflight = http(r.addr, "OPTIONS", path, &[
        origin, ("access-control-request-method", "GET"), ("access-control-request-headers", "authorization"),
    ], vec![]).await;
    assert_eq!(preflight.status, 204);
    assert_eq!(preflight.headers["access-control-allow-origin"], origin.1);
    assert!(!preflight.headers.contains_key("access-control-allow-credentials"));

    let cookie = http(r.addr, "GET", path, &[origin, ("cookie", COOKIE)], vec![]).await;
    assert_eq!(cookie.status, 403);
    assert!(!cookie.headers.contains_key("access-control-allow-origin"));
    let invalid = http(r.addr, "GET", path, &[origin, ("cookie", COOKIE), ("authorization", "Bearer invalid")], vec![]).await;
    assert_eq!(invalid.status, 401);

    let read = ("authorization", "Bearer fixture-read");
    let list = http(r.addr, "GET", path, &[origin, read], vec![]).await;
    assert_eq!(list.status, 200);
    assert_eq!(list.headers["access-control-allow-origin"], origin.1);
    assert_eq!(http(r.addr, "GET", "/orbit/api/agents", &[origin, read], vec![]).await.status, 403);

    let body = br#"{"name":"Remote fixture","description":"Preview","html":"<p>Remote only</p>"}"#.to_vec();
    let json_type = ("content-type", "application/json");
    assert_eq!(http(r.addr, "POST", path, &[origin, read, json_type], body.clone()).await.status, 403);
    let operate = ("authorization", "Bearer fixture-operate");
    assert_eq!(http(r.addr, "POST", path, &[origin, operate, json_type], body).await.status, 201);
    let read_back = http(r.addr, "GET", "/orbit/api/apps/remote-fixture", &[origin, read], vec![]).await;
    assert_eq!(read_back.status, 200);
    assert_eq!(serde_json::from_slice::<Value>(&read_back.body).unwrap()["html"], "<p>Remote only</p>");
}

#[tokio::test]
async fn the_api_claims_its_paths_and_the_rest_goes_to_the_sidecar() {
    let r = rig().await;
    let (status, body) = call(r.addr, "GET", "/nothing", None).await;
    assert_eq!((status, code(&body)), (404, "not_found"));
    let other = http(r.addr, "GET", "/orbit/agents", &[], vec![]).await;
    assert_eq!((other.status.as_u16(), &other.body[..]), (418, &b"forwarded"[..]));
    assert_eq!(http(r.addr, "GET", "/somewhere", &[], vec![]).await.status, 418);
}

#[tokio::test]
async fn bodies_are_checked_for_type_size_and_shape() {
    let r = rig().await;
    let origin = format!("http://{}", r.addr);
    let post = |ct: Option<&'static str>, body: Vec<u8>| {
        let (addr, origin) = (r.addr, origin.clone());
        async move {
            let mut h = vec![("cookie", COOKIE), ("origin", origin.as_str())];
            if let Some(ct) = ct {
                h.push(("content-type", ct));
            }
            let resp = http(addr, "POST", "/orbit/api/agents", &h, body).await;
            (resp.status.as_u16(), serde_json::from_slice::<Value>(&resp.body).unwrap_or(Value::Null))
        }
    };
    let ok = br#"{"name":"x","role":"r"}"#.to_vec();
    assert_eq!(code(&post(None, ok.clone()).await.1), "unsupported_media_type");
    assert_eq!(post(Some("text/plain"), ok.clone()).await.0, 415);
    assert_eq!(post(Some("application/json; charset=utf-8"), ok).await.0, 201);
    assert_eq!(code(&post(Some("application/json"), b"{nope".to_vec()).await.1), "invalid_json");
    assert_eq!(code(&post(Some("application/json"), vec![]).await.1), "invalid_json");
    let unknown = post(Some("application/json"), br#"{"name":"x","role":"r","id":"mine"}"#.to_vec()).await;
    assert_eq!((unknown.0, code(&unknown.1)), (400, "invalid_body"));
    assert!(unknown.1["error"]["message"].as_str().unwrap().contains("unknown field"));
    assert_eq!(code(&post(Some("application/json"), br#"{"name":"x","role":"r","kit":"think"}"#.to_vec()).await.1), "invalid_body");
    let huge = format!(r#"{{"name":"x","role":"{}"}}"#, "r".repeat(600 * 1024));
    let big = post(Some("application/json"), huge.into_bytes()).await;
    assert_eq!((big.0, code(&big.1)), (413, "payload_too_large"));
    let long = post(Some("application/json"), format!(r#"{{"name":"{}","role":"r"}}"#, "n".repeat(81)).into_bytes()).await;
    assert_eq!((long.0, code(&long.1)), (400, "invalid_input"));
}

#[tokio::test]
async fn agents_full_cycle() {
    let r = rig().await;
    let a = make_agent(r.addr, "Pip").await;
    let id = a["id"].as_str().unwrap().to_owned();
    assert_eq!(
        a,
        json!({"id": id, "name": "Pip", "role": "Tester", "status": "idle", "model": null, "reportsTo": null, "tier": "agent", "department": null,
               "soulVersion": 1, "soul": "",
               "browser": false, "folderGrants": [], "skillIds": [], "maxRuns": 3, "createdBy": "owner"})
    );
    assert_eq!(call(r.addr, "GET", &format!("/agents/{id}"), None).await, (200, a.clone()));
    let (s, u) = call(r.addr, "PATCH", &format!("/agents/{id}"), Some(json!({"role": "QA", "model": "m1", "status": "paused"}))).await;
    assert_eq!((s, u["role"].as_str(), u["model"].as_str(), u["status"].as_str()), (200, Some("QA"), Some("m1"), Some("paused")));
    let boss = make_agent(r.addr, "Boss").await["id"].as_str().unwrap().to_owned();
    let (s, t) = call(r.addr, "PATCH", &format!("/agents/{id}"), Some(json!({"tier": "manager", "department": "Security", "reportsTo": boss}))).await;
    assert_eq!((s, t["tier"].as_str(), t["department"].as_str(), t["reportsTo"].as_str()), (200, Some("manager"), Some("Security"), Some(boss.as_str())));
    let (s, c) = call(r.addr, "PATCH", &format!("/agents/{boss}"), Some(json!({"tier": "ceo"}))).await;
    assert_eq!((s, c["tier"].as_str()), (200, Some("ceo")));
    let (s, e) = call(r.addr, "PATCH", &format!("/agents/{id}"), Some(json!({"tier": "ceo"}))).await;
    assert_eq!((s, e["error"]["code"].as_str()), (409, Some("ceo_exists")));
    call(r.addr, "PATCH", &format!("/agents/{boss}"), Some(json!({"tier": "agent"}))).await;
    call(r.addr, "PATCH", &format!("/agents/{id}"), Some(json!({"tier": "agent", "department": null, "reportsTo": null}))).await;
    let (_, cleared) = call(r.addr, "PATCH", &format!("/agents/{id}"), Some(json!({"model": null, "status": "idle"}))).await;
    assert_eq!((cleared["model"].clone(), cleared["status"].as_str()), (Value::Null, Some("idle")));
    let (s, e) = call(r.addr, "PATCH", &format!("/agents/{id}"), Some(json!({"status": "working"}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_input"));
    let (s, e) = call(r.addr, "PATCH", &format!("/agents/{id}"), Some(json!({"soul": {}}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_body")); // the soul has its own call
    let (s, e) = call(r.addr, "PATCH", &format!("/agents/{id}"), Some(json!({"reportsTo": id}))).await;
    assert_eq!((s, code(&e)), (409, "manager_loop"));
    let (s, _) = call(r.addr, "DELETE", &format!("/agents/{id}"), None).await;
    assert_eq!(s, 204);
    assert_eq!(call(r.addr, "GET", &format!("/agents/{id}"), None).await.0, 404);
    assert_eq!(call(r.addr, "DELETE", &format!("/agents/{id}"), None).await.0, 404);
    let (s, e) = call(r.addr, "GET", "/agents/not-an-id", None).await;
    assert_eq!((s, code(&e)), (400, "invalid_id"));
}

#[tokio::test]
async fn soul_versions_over_http() {
    let r = rig().await;
    let id = make_agent(r.addr, "Pip").await["id"].as_str().unwrap().to_owned();
    let soul = |p: &str| json!({"text": p});
    let (s, v2) = call(r.addr, "POST", &format!("/agents/{id}/souls"), Some(soul("warm"))).await;
    assert_eq!((s, v2["version"].clone()), (201, json!(2)));
    let (s, e) = call(r.addr, "POST", &format!("/agents/{id}/souls"), Some(soul("warm"))).await;
    assert_eq!((s, code(&e)), (409, "soul_unchanged"));
    let (s, e) = call(r.addr, "POST", &format!("/agents/{id}/souls"), Some(json!({"personality": "x"}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_body"));
    let (_, list) = call(r.addr, "GET", &format!("/agents/{id}/souls"), None).await;
    let versions: Vec<_> = list["items"].as_array().unwrap().iter().map(|v| v["version"].as_i64().unwrap()).collect();
    assert_eq!(versions, [2, 1]);
    assert_eq!((list["items"][0]["text"].as_str(), list["items"][1]["text"].as_str()), (Some("warm"), Some("")));
    assert!(list["items"][0]["savedAt"].as_i64().unwrap() > 0);
    assert_eq!(call(r.addr, "GET", &format!("/agents/{id}"), None).await.1["soul"], "warm");
    assert_eq!(call(r.addr, "GET", &format!("/agents/{id}"), None).await.1["soulVersion"], 2);
    let (s, usage) = call(r.addr, "GET", &format!("/agents/{id}/usage"), None).await;
    assert_eq!((s, usage), (200, json!({"tokensToday": 0, "tasksDoneToday": 0, "openJobs": 0})));
}

#[tokio::test]
async fn task_run_lanes_use_the_separate_api() {
    let r = rig().await;
    let (_, task) = call(r.addr, "POST", "/tasks", Some(json!({"title": "Run a check"}))).await;
    let path = format!("/tasks/{}", task["id"].as_str().unwrap());
    let run_path = format!("{path}/run-lane");
    for lane in ["running", "failed", "needs-you"] {
        let (status, error) = call(r.addr, "PATCH", &path, Some(json!({"state": lane}))).await;
        assert_eq!((status, code(&error)), (409, "illegal_move"));
        let (status, moved) = call(r.addr, "POST", &run_path, Some(json!({"lane": lane}))).await;
        assert_eq!((status, moved["state"].as_str()), (200, Some(lane)));
    }
    assert_eq!(call(r.addr, "POST", &run_path, Some(json!({"lane": "queued"}))).await.0, 400);
}

#[tokio::test]
async fn tasks_full_cycle_with_lane_moves() {
    let r = rig().await;
    let agent = make_agent(r.addr, "Pip").await["id"].as_str().unwrap().to_owned();
    let (s, t) = call(r.addr, "POST", "/tasks", Some(json!({"title": "Order paper", "labels": ["office"], "agentId": agent}))).await;
    assert_eq!(s, 201, "{t}");
    let id = t["id"].as_str().unwrap().to_owned();
    assert_eq!((t["state"].as_str(), t["detail"].as_str(), t["planId"].clone(), t["rating"].clone()), (Some("queued"), Some(""), Value::Null, Value::Null));
    assert!(t["createdAt"].as_str().unwrap().ends_with('Z'));
    let path = format!("/tasks/{id}");
    let (s, moved) = call(r.addr, "PATCH", &path, Some(json!({"state": "held"}))).await;
    assert_eq!((s, moved["state"].as_str()), (200, Some("held")));
    let (s, e) = call(r.addr, "PATCH", &path, Some(json!({"state": "running"}))).await;
    assert_eq!((s, code(&e)), (409, "illegal_move"));
    let (s, e) = call(r.addr, "PATCH", &path, Some(json!({"state": "doing"}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_body"));
    let (s, e) = call(r.addr, "PATCH", &path, Some(json!({"agentId": "00000000-0000-4000-8000-000000000000"}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_input"));
    let (_, edited) = call(r.addr, "PATCH", &path, Some(json!({"title": "Order A4", "rating": 5, "agentId": null}))).await;
    assert_eq!((edited["title"].as_str(), edited["rating"].clone(), edited["agentId"].clone()), (Some("Order A4"), json!(5), Value::Null));
    assert_eq!(call(r.addr, "PATCH", &path, Some(json!({"rating": 6}))).await.0, 400);
    let (s, n) = call(r.addr, "POST", &format!("{path}/notes"), Some(json!({"text": "  ring them  "}))).await;
    assert_eq!((s, n), (204, Value::Null));
    assert_eq!(call(r.addr, "POST", &format!("{path}/notes"), Some(json!({"text": " "}))).await.0, 400);
    let (_, detail) = call(r.addr, "GET", &format!("{path}/detail"), None).await;
    assert_eq!(detail["taskId"], id);
    assert_eq!((detail["report"].clone(), detail["checkpoints"].clone()), (Value::Null, json!([])));
    let texts: Vec<_> = detail["events"].as_array().unwrap().iter().map(|e| e["text"].as_str().unwrap()).collect();
    assert_eq!(texts, ["Moved from Queued to Quiet", "ring them"]);
    assert_eq!(call(r.addr, "GET", "/tasks", None).await.1["items"].as_array().unwrap().len(), 1);
    assert_eq!(call(r.addr, "DELETE", &path, None).await.0, 204);
    assert_eq!(call(r.addr, "GET", &format!("{path}/detail"), None).await.0, 404);
}

#[tokio::test]
async fn parallel_writes_are_all_kept() {
    let r = rig().await;
    let calls = (0..24).map(|i| call(r.addr, "POST", "/tasks", Some(json!({"title": format!("t{i}")}))));
    for (status, body) in futures_util::future::join_all(calls).await {
        assert_eq!(status, 201, "{body}");
    }
    assert_eq!(call(r.addr, "GET", "/tasks", None).await.1["items"].as_array().unwrap().len(), 24);
}

#[tokio::test]
async fn data_survives_a_restart_and_the_file_is_private() {
    let r = rig().await;
    make_agent(r.addr, "Pip").await;
    let file = r.dir.path().join("orbit.sqlite");
    assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&file).unwrap().permissions()) & 0o777, 0o600);
    let again = api_kit::start_with(ApiState::open(r.dir.path())).await;
    let (_, list) = call(again, "GET", "/agents", None).await;
    assert_eq!(list["items"][0]["name"], "Pip");
}

#[tokio::test]
async fn without_a_store_data_routes_answer_503_and_health_says_so() {
    let addr = api_kit::start_with(ApiState::unavailable()).await;
    let (s, e) = call(addr, "GET", "/agents", None).await;
    assert_eq!((s, code(&e)), (503, "store_unavailable"));
    assert_eq!(call(addr, "GET", "/events", None).await.0, 503);
    let health = http(addr, "GET", "/orbit/api/health", &[], vec![]).await;
    assert_eq!(serde_json::from_slice::<Value>(&health.body).unwrap()["store"], "unavailable");
}

/// Read one HTTP response head and then SSE text until `needle` shows up. Panics after 5 s.
async fn read_until(stream: &mut tokio::net::TcpStream, seen: &mut String, needle: &str) {
    let mut buf = [0u8; 4096];
    while !seen.contains(needle) {
        let n = tokio::time::timeout(std::time::Duration::from_secs(5), stream.read(&mut buf)).await.expect("timeout").unwrap();
        assert!(n > 0, "stream closed; got: {seen}");
        seen.push_str(&String::from_utf8_lossy(&buf[..n]));
    }
}

async fn open_events(addr: SocketAddr, headers: &str) -> tokio::net::TcpStream {
    let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
    s.write_all(format!("GET /orbit/api/events HTTP/1.1\r\nHost: {addr}\r\n{headers}\r\n").as_bytes()).await.unwrap();
    s
}

#[tokio::test]
async fn events_stream_ready_then_one_change_per_commit() {
    let r = rig().await;
    let mut denied = open_events(r.addr, "").await;
    let mut text = String::new();
    read_until(&mut denied, &mut text, "\r\n\r\n").await;
    assert!(text.starts_with("HTTP/1.1 401"), "{text}");

    let mut stream = open_events(r.addr, &format!("Cookie: {COOKIE}\r\n")).await;
    let mut seen = String::new();
    read_until(&mut stream, &mut seen, "event: ready").await;
    assert!(seen.contains("content-type: text/event-stream") && seen.contains("orbit-api-version: 1"), "{seen}");
    let agent = make_agent(r.addr, "Pip").await;
    let (_, task) = call(r.addr, "POST", "/tasks", Some(json!({"title": "T"}))).await;
    call(r.addr, "PATCH", &format!("/tasks/{}", task["id"].as_str().unwrap()), Some(json!({"state": "done"}))).await;
    call(r.addr, "DELETE", &format!("/agents/{}", agent["id"].as_str().unwrap()), None).await;
    let last = format!(r#"data: {{"collection":"agents","id":"{}","kind":"deleted"}}"#, agent["id"].as_str().unwrap());
    read_until(&mut stream, &mut seen, &last).await;
    let changes: Vec<Value> = seen
        .lines()
        .filter_map(|l| l.strip_prefix("data: "))
        .filter(|d| d.contains("collection"))
        .map(|d| serde_json::from_str(d).unwrap())
        .collect();
    let kinds: Vec<_> = changes.iter().map(|c| format!("{}/{}", c["collection"].as_str().unwrap(), c["kind"].as_str().unwrap())).collect();
    assert_eq!(kinds, ["agents/created", "tasks/created", "tasks/updated", "agents/deleted"]);
    assert_eq!(changes[1]["id"], task["id"]);
}

#[tokio::test]
async fn only_a_few_event_streams_may_stay_open() {
    let r = rig().await;
    let mut open = Vec::new();
    for _ in 0..8 {
        let mut s = open_events(r.addr, &format!("Cookie: {COOKIE}\r\n")).await;
        read_until(&mut s, &mut String::new(), "event: ready").await;
        open.push(s);
    }
    let mut ninth = open_events(r.addr, &format!("Cookie: {COOKIE}\r\n")).await;
    let mut text = String::new();
    read_until(&mut ninth, &mut text, "too_many_streams").await;
    assert!(text.starts_with("HTTP/1.1 429"), "{text}");
    drop(open.pop()); // a closed stream frees its place
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    let mut again = open_events(r.addr, &format!("Cookie: {COOKIE}\r\n")).await;
    read_until(&mut again, &mut String::new(), "event: ready").await;
}

// ---- Memory and Brain (ADR-024) ----

fn item_id(v: &Value) -> String {
    v["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn memory_items_full_cycle() {
    let r = rig().await;
    let (s, fact) = call(r.addr, "POST", "/memory/items", Some(json!({"text": "  Mina answers before noon.  "}))).await;
    assert_eq!(s, 201, "{fact}");
    assert_eq!((fact["kind"].as_str(), fact["text"].as_str(), fact["source"].as_str()), (Some("fact"), Some("Mina answers before noon."), Some("you told me")));
    assert!(fact["createdAt"].as_str().unwrap().ends_with('Z'));
    assert_eq!(fact.as_object().unwrap().len(), 5, "{fact}");
    let (_, note) = call(r.addr, "POST", "/memory/items", Some(json!({"text": "n", "kind": "note", "source": "Chat: X"}))).await;
    assert_eq!((note["kind"].as_str(), note["source"].as_str()), (Some("note"), Some("Chat: X")));
    let (s, chat) = call(r.addr, "POST", "/memory/chats", Some(json!({"title": "Menu redesign"}))).await;
    assert_eq!((s, chat["kind"].as_str(), chat["source"].as_str()), (201, Some("episode"), Some("Chat: Menu redesign")));
    let (_, list) = call(r.addr, "GET", "/memory/items", None).await;
    let kinds: Vec<_> = list["items"].as_array().unwrap().iter().map(|i| i["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["fact", "note", "episode"]);
    assert_eq!(call(r.addr, "GET", "/memory/status", None).await, (200, json!({"lastIndexedAt": null, "indexing": false, "keptChats": 1})));
    let fid = item_id(&fact);
    let (s, edited) = call(r.addr, "PATCH", &format!("/memory/items/{fid}"), Some(json!({"text": "Mina answers after lunch"}))).await;
    assert_eq!((s, edited["text"].as_str(), edited["createdAt"].clone()), (200, Some("Mina answers after lunch"), fact["createdAt"].clone()));
    // bad input
    for (body, want) in [
        (json!({"text": "  "}), "invalid_input"),
        (json!({"text": "x", "kind": "episode"}), "invalid_input"),
        (json!({"text": "x".repeat(2001)}), "invalid_input"),
        (json!({"text": "x", "kind": "dream"}), "invalid_body"),
        (json!({"text": "x", "id": "mine"}), "invalid_body"),
        (json!({}), "invalid_body"),
    ] {
        let (s, e) = call(r.addr, "POST", "/memory/items", Some(body)).await;
        assert_eq!((s, code(&e)), (400, want), "{e}");
    }
    let unknown = "00000000-0000-4000-8000-000000000000";
    assert_eq!(call(r.addr, "PATCH", &format!("/memory/items/{unknown}"), Some(json!({"text": "x"}))).await.0, 404);
    assert_eq!(call(r.addr, "DELETE", &format!("/memory/items/{unknown}"), None).await.0, 404);
    assert_eq!(code(&call(r.addr, "DELETE", "/memory/items/nope", None).await.1), "invalid_id");
    // forget is a real delete; clear takes an optional kind
    assert_eq!(call(r.addr, "DELETE", &format!("/memory/items/{fid}"), None).await.0, 204);
    assert_eq!(call(r.addr, "DELETE", &format!("/memory/items/{fid}"), None).await.0, 404);
    assert_eq!(call(r.addr, "POST", "/memory/clear", Some(json!({"kind": "episode"}))).await.0, 204);
    assert_eq!(call(r.addr, "GET", "/memory/items", None).await.1["items"].as_array().unwrap().len(), 1);
    assert_eq!(call(r.addr, "POST", "/memory/clear", Some(json!({"kind": "dream"}))).await.0, 400);
    assert_eq!(call(r.addr, "POST", "/memory/clear", Some(json!({}))).await.0, 204);
    assert_eq!(call(r.addr, "GET", "/memory/items", None).await.1, json!({"items": []}));
}

#[tokio::test]
async fn bad_bodies_never_echo_the_text() {
    let r = rig().await;
    for body in [json!({"text": "zebra-secret", "kind": "zebra-secret"}), json!({"text": 12345, "kind": "fact"}), json!({"text": "zebra-secret", "source": ["zebra-secret"]})] {
        let (s, e) = call(r.addr, "POST", "/memory/items", Some(body)).await;
        assert_eq!((s, code(&e)), (400, "invalid_body"));
        assert!(!e.to_string().contains("zebra-secret") && !e.to_string().contains("12345"), "{e}");
    }
    let (_, e) = call(r.addr, "POST", "/brain/notes", Some(json!({"title": "zebra-secret\u{7}", "body": "b"}))).await;
    assert_eq!(code(&e), "invalid_input");
    assert!(!e.to_string().contains("zebra-secret"), "{e}");
}

#[tokio::test]
async fn suggestions_over_http() {
    let dir = tempfile::tempdir().unwrap();
    let api = ApiState::open(dir.path());
    let store = api.store().unwrap().clone();
    let addr = api_kit::start_with(api).await;
    assert_eq!(call(addr, "GET", "/memory/suggestions", None).await.1, json!({"items": []}));
    let one = store.suggest_fact("Pine Dental is closed on Wednesdays.", "Chat: Kickoff", None).unwrap();
    let two = store.suggest_fact("Links open in the same tab.", "Chat: Review", None).unwrap();
    let (_, list) = call(addr, "GET", "/memory/suggestions", None).await;
    assert_eq!(list["items"][0]["id"], two.id);
    assert_eq!(list["items"][1], json!({"id": one.id, "text": one.text, "source": "Chat: Kickoff", "createdAt": list["items"][1]["createdAt"]}));
    let (s, fact) = call(addr, "POST", &format!("/memory/suggestions/{}/accept", one.id), None).await;
    assert_eq!((s, fact["kind"].as_str(), fact["source"].as_str()), (200, Some("fact"), Some("Chat: Kickoff")));
    let (s, e) = call(addr, "POST", &format!("/memory/suggestions/{}/accept", one.id), None).await;
    assert_eq!((s, code(&e)), (409, "already_decided"));
    assert_eq!(call(addr, "POST", &format!("/memory/suggestions/{}/deny", two.id), None).await.0, 204);
    assert_eq!(call(addr, "GET", "/memory/suggestions", None).await.1, json!({"items": []}));
    assert_eq!(call(addr, "POST", &format!("/memory/suggestions/{}/undo", one.id), None).await.0, 204);
    assert_eq!(call(addr, "GET", "/memory/items", None).await.1, json!({"items": []}), "undo forgot the fact");
    assert_eq!(call(addr, "POST", &format!("/memory/suggestions/{}/undo", two.id), None).await.0, 204);
    assert_eq!(call(addr, "GET", "/memory/suggestions", None).await.1["items"].as_array().unwrap().len(), 2);
    let unknown = "00000000-0000-4000-8000-000000000000";
    for action in ["accept", "deny", "undo"] {
        assert_eq!(call(addr, "POST", &format!("/memory/suggestions/{unknown}/{action}"), None).await.0, 404);
        assert_eq!(code(&call(addr, "POST", &format!("/memory/suggestions/x/{action}"), None).await.1), "invalid_id");
    }
}

#[tokio::test]
async fn brain_notes_graph_and_search() {
    let r = rig().await;
    let (s, empty) = call(r.addr, "GET", "/brain/graph", None).await;
    assert_eq!((s, empty), (200, json!({"nodes": [], "edges": [], "sources": []})));
    let (s, a) = call(r.addr, "POST", "/brain/notes", Some(json!({"title": " Cedar studio ", "body": "See [[Newsletter]] and [[Pine Dental]]."}))).await;
    assert_eq!((s, a["kind"].as_str(), a["title"].as_str()), (201, Some("note"), Some("Cedar studio")));
    let (_, b) = call(r.addr, "POST", "/brain/notes", Some(json!({"title": "Newsletter", "body": "First Tuesday, link the long read."}))).await;
    call(r.addr, "POST", "/memory/items", Some(json!({"text": "Tile quotes are valid for 30 days"}))).await;
    let (_, g) = call(r.addr, "GET", "/brain/graph", None).await;
    let kinds: Vec<_> = g["nodes"].as_array().unwrap().iter().map(|n| n["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["note", "note", "fact"]);
    assert_eq!(g["edges"], json!([
        {"from": a["id"], "to": b["id"], "targetTitle": "Newsletter", "resolved": true},
        {"from": a["id"], "to": null, "targetTitle": "Pine Dental", "resolved": false},
    ]));
    let (s, upd) = call(r.addr, "PATCH", &format!("/brain/notes/{}", item_id(&b)), Some(json!({"title": "Newsletter", "body": "Monthly, with a [[Cedar studio]] link."}))).await;
    assert_eq!((s, upd["body"].as_str()), (200, Some("Monthly, with a [[Cedar studio]] link.")));
    let (s, hits) = call(r.addr, "POST", "/brain/search", Some(json!({"query": "monthly"}))).await;
    assert_eq!((s, hits["items"].as_array().unwrap().len(), hits["items"][0]["id"].clone()), (200, 1, b["id"].clone()));
    assert_eq!(call(r.addr, "POST", "/brain/search", Some(json!({"query": "long read"}))).await.1["items"], json!([]), "the old text left the index");
    assert_eq!(call(r.addr, "POST", "/brain/search", Some(json!({"query": ""}))).await.1["items"].as_array().unwrap().len(), 2);
    for hostile in ["\"", "a OR", "(((", "title:x", "*"] {
        assert_eq!(call(r.addr, "POST", "/brain/search", Some(json!({"query": hostile}))).await.0, 200, "{hostile}");
    }
    assert_eq!(call(r.addr, "POST", "/brain/search", Some(json!({"query": "a".repeat(201)}))).await.0, 400);
    assert_eq!(call(r.addr, "POST", "/brain/search", Some(json!({"q": "x"}))).await.0, 400);
    let (s, e) = call(r.addr, "PATCH", "/brain/notes/00000000-0000-4000-8000-000000000000", Some(json!({"title": "t", "body": ""}))).await;
    assert_eq!((s, code(&e)), (404, "not_found"));
    assert_eq!(call(r.addr, "PATCH", &format!("/brain/notes/{}", item_id(&a)), Some(json!({"title": "t"}))).await.0, 400);
    assert_eq!(code(&call(r.addr, "POST", "/brain/notes", Some(json!({"title": " ", "body": ""}))).await.1), "invalid_input");
    assert_eq!(call(r.addr, "DELETE", &format!("/brain/notes/{}", item_id(&b)), None).await.0, 204);
    assert_eq!(call(r.addr, "DELETE", &format!("/brain/notes/{}", item_id(&b)), None).await.0, 404);
    let (_, after) = call(r.addr, "GET", "/brain/graph", None).await;
    assert!(after["edges"].as_array().unwrap().iter().all(|e| e["resolved"] == false));
    assert_eq!(call(r.addr, "POST", "/brain/search", Some(json!({"query": "monthly"}))).await.1["items"], json!([]));
}

#[tokio::test]
async fn brain_sources_need_a_real_folder_and_start_without_consent() {
    let r = rig().await;
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(folder.path().join("a.md"), "x").unwrap();
    let real = std::fs::canonicalize(folder.path()).unwrap();
    let (s, src) = call(r.addr, "POST", "/brain/sources", Some(json!({"path": folder.path().to_string_lossy()}))).await;
    assert_eq!(s, 201, "{src}");
    assert_eq!(
        src,
        json!({"id": src["id"], "path": real.to_string_lossy(), "enabled": false, "includeDocuments": false, "status": "idle", "noteCount": 0, "lastSyncAt": null, "skippedCount": 0, "errorCode": null})
    );
    let (s, dup) = call(r.addr, "POST", "/brain/sources", Some(json!({"path": real.to_string_lossy()}))).await;
    assert_eq!((s, code(&dup)), (409, "source_exists"));
    for (path, want) in [
        ("notes/relative".to_owned(), "path_not_absolute"),
        ("~other/notes".to_owned(), "path_not_absolute"),
        (real.join("nope").to_string_lossy().into_owned(), "path_not_found"),
        (real.join("a.md").to_string_lossy().into_owned(), "path_not_a_folder"),
        ("/".to_owned(), "path_too_broad"),
        ("/usr".to_owned(), "path_too_broad"),
    ] {
        let (s, e) = call(r.addr, "POST", "/brain/sources", Some(json!({"path": path}))).await;
        assert_eq!((s, code(&e)), (400, want), "{e}");
        assert!(!e.to_string().contains("nope") && !e.to_string().contains("relative"), "the error holds no path: {e}");
    }
    assert_eq!(code(&call(r.addr, "POST", "/brain/sources", Some(json!({"path": "  "}))).await.1), "invalid_input");
    let id = item_id(&src);
    let (s, off) = call(r.addr, "POST", &format!("/brain/sources/{id}/sync"), None).await;
    assert_eq!((s, code(&off)), (409, "source_disabled"), "a source that is off is not read");
    let (_, g) = call(r.addr, "GET", "/brain/graph", None).await;
    assert_eq!(g["nodes"], json!([]), "no file was read");
    let (s, on) = call(r.addr, "PATCH", &format!("/brain/sources/{id}"), Some(json!({"enabled": true}))).await;
    assert_eq!((s, on["enabled"].clone(), on["includeDocuments"].clone()), (200, json!(true), json!(false)));
    assert_eq!(call(r.addr, "PATCH", &format!("/brain/sources/{id}"), Some(json!({"status": "synced"}))).await.0, 400, "status is not for the client");
    let done = wait_synced(r.addr, &id).await;
    assert_eq!((done["status"].as_str(), done["noteCount"].as_u64()), (Some("synced"), Some(1)));
    drop(folder);
    let (s, gone) = call(r.addr, "POST", &format!("/brain/sources/{id}/sync"), None).await;
    assert_eq!((s, gone["status"].as_str()), (200, Some("missing")));
    assert_eq!(call(r.addr, "DELETE", &format!("/brain/sources/{id}"), None).await.0, 204);
    assert_eq!(call(r.addr, "DELETE", &format!("/brain/sources/{id}"), None).await.0, 404);
    assert_eq!(call(r.addr, "POST", &format!("/brain/sources/{id}/sync"), None).await.0, 404);
}

/// Poll the graph until the source has left `syncing`. Returns the source row.
async fn wait_synced(addr: SocketAddr, id: &str) -> Value {
    for _ in 0..400 {
        let (_, g) = call(addr, "GET", "/brain/graph", None).await;
        let row = g["sources"].as_array().unwrap().iter().find(|s| s["id"] == id).unwrap().clone();
        if row["status"] != "syncing" {
            return row;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    panic!("the reader did not finish");
}

#[tokio::test]
async fn the_folder_reader_fills_graph_and_search_and_forgets_on_disable() {
    let r = rig().await;
    let mut stream = open_events(r.addr, &format!("Cookie: {COOKIE}\r\n")).await;
    let mut seen = String::new();
    read_until(&mut stream, &mut seen, "event: ready").await;
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(folder.path().join("Plan.md"), "---\ntitle: The plan\ntags: [launch]\n---\nSee [[Ideas]] about zxqpelican and [more](sub/more.md).").unwrap();
    std::fs::create_dir(folder.path().join("sub")).unwrap();
    std::fs::write(folder.path().join("sub/more.md"), "# More\nzxqpelican again").unwrap();
    std::fs::write(folder.path().join("skip.rs"), "zxqpelican").unwrap();
    let (_, src) = call(r.addr, "POST", "/brain/sources", Some(json!({"path": folder.path().to_string_lossy()}))).await;
    let id = item_id(&src);
    let (s, on) = call(r.addr, "PATCH", &format!("/brain/sources/{id}"), Some(json!({"enabled": true}))).await;
    assert_eq!(s, 200, "returns at once with the run state: {on}");
    assert!(matches!(on["status"].as_str(), Some("syncing" | "synced")));
    let done = wait_synced(r.addr, &id).await;
    assert_eq!((done["status"].as_str(), done["noteCount"].as_u64(), done["skippedCount"].as_u64(), done["errorCode"].clone()), (Some("synced"), Some(2), Some(0), Value::Null));
    assert!(done["lastSyncAt"].as_str().is_some_and(|t| t.ends_with('Z')));
    // Sync events came while the reader worked.
    let brain_event = format!(r#"data: {{"collection":"brain","id":"{id}","kind":"updated"}}"#);
    read_until(&mut stream, &mut seen, &brain_event).await;
    read_until(&mut stream, &mut seen, r#"data: {"collection":"memory","kind":"updated"}"#).await;

    let (_, g) = call(r.addr, "GET", "/brain/graph", None).await;
    let nodes = g["nodes"].as_array().unwrap();
    assert_eq!(nodes.len(), 2);
    let plan = nodes.iter().find(|n| n["path"] == "Plan.md").unwrap();
    assert_eq!((plan["kind"].as_str(), plan["title"].as_str(), plan["sourceId"].as_str()), (Some("source"), Some("The plan"), Some(id.as_str())));
    assert!(plan.get("snippet").is_none());
    let targets: Vec<_> = g["edges"].as_array().unwrap().iter().map(|e| (e["targetTitle"].as_str().unwrap().to_owned(), e["resolved"].as_bool().unwrap())).collect();
    assert_eq!(targets, [("Ideas".to_owned(), false), ("more".to_owned(), true)]);
    let (s, hits) = call(r.addr, "POST", "/brain/search", Some(json!({"query": "zxqpelican"}))).await;
    assert_eq!(s, 200);
    let hits = hits["items"].as_array().unwrap();
    assert_eq!(hits.len(), 2, "a .rs file is not read");
    assert!(hits.iter().all(|h| h["kind"] == "source" && h["sourceId"] == id.as_str() && h["snippet"].as_str().unwrap().contains("zxqpelican")));
    let mut paths: Vec<_> = hits.iter().map(|h| h["path"].as_str().unwrap()).collect();
    paths.sort_unstable();
    assert_eq!(paths, ["Plan.md", "sub/more.md"]);
    let (_, status) = call(r.addr, "GET", "/memory/status", None).await;
    assert_eq!((status["indexing"].clone(), status["lastIndexedAt"].is_string()), (json!(false), true));

    // Off: everything learned from the folder is gone, from the answers and from the data file and its log.
    let (s, off) = call(r.addr, "PATCH", &format!("/brain/sources/{id}"), Some(json!({"enabled": false}))).await;
    assert_eq!((s, off["status"].as_str(), off["noteCount"].as_u64(), off["lastSyncAt"].clone()), (200, Some("idle"), Some(0), Value::Null));
    assert_eq!(call(r.addr, "GET", "/brain/graph", None).await.1["nodes"], json!([]));
    assert_eq!(call(r.addr, "POST", "/brain/search", Some(json!({"query": "zxqpelican"}))).await.1["items"], json!([]));
    let leftover = |needle: &[u8]| {
        let file = std::fs::read(r.dir.path().join("orbit.sqlite")).unwrap();
        let wal = std::fs::read(r.dir.path().join("orbit.sqlite-wal")).unwrap_or_default();
        [file, wal].iter().any(|b| b.windows(needle.len()).any(|w| w == needle))
    };
    assert!(!leftover(b"zxqpelican") && !leftover(b"The plan"), "no text of the folder is left");
    // Back on: it reads again. Removed: it is gone again.
    call(r.addr, "PATCH", &format!("/brain/sources/{id}"), Some(json!({"enabled": true}))).await;
    assert_eq!(wait_synced(r.addr, &id).await["noteCount"], 2);
    assert_eq!(call(r.addr, "DELETE", &format!("/brain/sources/{id}"), None).await.0, 204);
    assert_eq!(call(r.addr, "GET", "/brain/graph", None).await.1["nodes"], json!([]));
    assert!(!leftover(b"zxqpelican"), "removing the source forgets the text too");
    assert_eq!(std::fs::read_to_string(folder.path().join("sub/more.md")).unwrap(), "# More\nzxqpelican again", "the folder is unchanged");
}

#[tokio::test]
async fn a_source_folder_that_is_refused_says_why_with_a_code_only() {
    let r = rig().await;
    let folder = tempfile::tempdir().unwrap();
    let (_, src) = call(r.addr, "POST", "/brain/sources", Some(json!({"path": folder.path().to_string_lossy()}))).await;
    let id = item_id(&src);
    drop(folder);
    call(r.addr, "PATCH", &format!("/brain/sources/{id}"), Some(json!({"enabled": true}))).await;
    let row = wait_synced(r.addr, &id).await;
    assert_eq!((row["status"].as_str(), row["errorCode"].as_str()), (Some("missing"), Some("path_not_found")));
    let (s, again) = call(r.addr, "POST", &format!("/brain/sources/{id}/sync"), None).await;
    assert_eq!((s, again["status"].as_str(), again["errorCode"].as_str()), (200, Some("missing"), Some("path_not_found")));
    // Turning it off clears the code.
    let (_, off) = call(r.addr, "PATCH", &format!("/brain/sources/{id}"), Some(json!({"enabled": false}))).await;
    assert_eq!((off["status"].as_str(), off["errorCode"].clone()), (Some("idle"), Value::Null));
}

#[tokio::test]
async fn memory_and_brain_data_survive_a_restart_and_a_forgotten_fact_stays_gone() {
    let r = rig().await;
    let (_, keep) = call(r.addr, "POST", "/memory/items", Some(json!({"text": "kept-through-restart"}))).await;
    let (_, gone) = call(r.addr, "POST", "/memory/items", Some(json!({"text": "forgotten-before-restart"}))).await;
    call(r.addr, "POST", "/brain/notes", Some(json!({"title": "Persistent", "body": "findable after restart"}))).await;
    call(r.addr, "DELETE", &format!("/memory/items/{}", item_id(&gone)), None).await;
    let again = api_kit::start_with(ApiState::open(r.dir.path())).await;
    let (_, list) = call(again, "GET", "/memory/items", None).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 1);
    assert_eq!(list["items"][0]["id"], keep["id"]);
    assert_eq!(call(again, "POST", "/brain/search", Some(json!({"query": "findable"}))).await.1["items"].as_array().unwrap().len(), 1);
    let file = std::fs::read(r.dir.path().join("orbit.sqlite")).unwrap();
    let wal = std::fs::read(r.dir.path().join("orbit.sqlite-wal")).unwrap_or_default();
    assert!(![file, wal].iter().any(|b| b.windows(24).any(|w| w == b"forgotten-before-restart")), "a forgotten fact is not in the file");
}

#[tokio::test]
async fn memory_and_brain_changes_reach_the_event_stream() {
    let r = rig().await;
    let mut stream = open_events(r.addr, &format!("Cookie: {COOKIE}\r\n")).await;
    let mut seen = String::new();
    read_until(&mut stream, &mut seen, "event: ready").await;
    let (_, fact) = call(r.addr, "POST", "/memory/items", Some(json!({"text": "f"}))).await;
    let (_, note) = call(r.addr, "POST", "/brain/notes", Some(json!({"title": "t", "body": ""}))).await;
    call(r.addr, "DELETE", &format!("/memory/items/{}", item_id(&fact)), None).await;
    call(r.addr, "DELETE", &format!("/brain/notes/{}", item_id(&note)), None).await;
    let last = format!(r#"data: {{"collection":"brain","id":"{}","kind":"deleted"}}"#, item_id(&note));
    read_until(&mut stream, &mut seen, &last).await;
    let kinds: Vec<String> = seen
        .lines()
        .filter_map(|l| l.strip_prefix("data: "))
        .filter(|d| d.contains("collection"))
        .map(|d| {
            let v: Value = serde_json::from_str(d).unwrap();
            format!("{}/{}/{}", v["collection"].as_str().unwrap(), v["kind"].as_str().unwrap(), v.get("id").is_some())
        })
        .collect();
    assert_eq!(
        kinds,
        ["memory/created/true", "brain/updated/false", "brain/created/true", "memory/deleted/true", "brain/updated/false", "brain/deleted/true"]
    );
}

#[tokio::test]
async fn screen_permission_requests_need_sign_in_and_origin_and_fail_closed_without_a_helper() {
    let r = rig().await;
    let path = "/orbit/api/computer/permissions/request";
    assert_eq!(http(r.addr,"POST",path,&[],vec![]).await.status,403);
    let origin = format!("http://{}",r.addr);
    assert_eq!(http(r.addr,"POST",path,&[("origin",&origin)],vec![]).await.status,401);
    assert_eq!(http(r.addr,"POST",path,&[("cookie",COOKIE),("origin","https://foreign.example")],vec![]).await.status,403);
    let (status,body) = call(r.addr,"POST","/computer/permissions/request",None).await;
    assert_eq!(status,503);assert_eq!(code(&body),"HELPER_OFFLINE");
}

/// ADR-058: 0 steps and 0 minutes mean no limit; the settings API accepts 0 and refuses a value over the upper bounds.
#[tokio::test]
async fn computer_settings_accept_zero_for_no_limit() {
    let r = rig().await;
    let (s, v) = call(r.addr, "GET", "/computer/settings", None).await;
    assert_eq!((s, v["maxSteps"].as_u64(), v["maxMinutes"].as_u64()), (200, Some(0), Some(0)), "default is no limit");
    let (s, v) = call(r.addr, "PATCH", "/computer/settings", Some(json!({"maxSteps": 1_000_000, "maxMinutes": 100_000}))).await;
    assert_eq!((s, v["maxSteps"].as_u64(), v["maxMinutes"].as_u64()), (200, Some(1_000_000), Some(100_000)));
    let (s, v) = call(r.addr, "PATCH", "/computer/settings", Some(json!({"maxSteps": 0, "maxMinutes": 0}))).await;
    assert_eq!((s, v["maxSteps"].as_u64(), v["maxMinutes"].as_u64()), (200, Some(0), Some(0)));
    for bad in [json!({"maxSteps": 1_000_001}), json!({"maxMinutes": 100_001}), json!({"maxSteps": -1})] {
        let (s, e) = call(r.addr, "PATCH", "/computer/settings", Some(bad)).await;
        assert_eq!(s, 400, "{e}");
    }
}

#[tokio::test]
async fn a_task_takes_an_optional_parent_id_and_reports_it() {
    let r = rig().await;
    let (status, top) = call(r.addr, "POST", "/tasks", Some(json!({"title": "Goal"}))).await;
    assert_eq!((status, top["parentId"].clone()), (201, Value::Null));
    let (status, kid) = call(r.addr, "POST", "/tasks", Some(json!({"title": "Part", "parentId": top["id"]}))).await;
    assert_eq!((status, kid["parentId"].clone()), (201, top["id"].clone()), "{kid}");
    let (_, got) = call(r.addr, "GET", &format!("/tasks/{}", kid["id"].as_str().unwrap()), None).await;
    assert_eq!(got["parentId"], top["id"]);
    let (status, list) = call(r.addr, "GET", "/tasks", None).await;
    assert_eq!((status, list["items"][1]["parentId"].clone()), (200, top["id"].clone()), "{list}");
    let (status, bad) = call(r.addr, "POST", "/tasks", Some(json!({"title": "X", "parentId": "11111111-1111-4111-8111-111111111111"}))).await;
    assert_eq!((status, code(&bad)), (400, "invalid_input"), "{bad}");
    let (status, bad) = call(r.addr, "POST", "/tasks", Some(json!({"title": "X", "parent": "a"}))).await;
    assert_eq!((status, code(&bad)), (400, "invalid_body"));
}
