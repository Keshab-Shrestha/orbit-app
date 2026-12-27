//! `/orbit/api` automations (ADR-026): workflows, routines, run records, the runner answer.
//! A real store in a temp dir. Run records have no route that makes them, so a test seeds them through the
//! store handle, as the runner of a later milestone will.
#[path = "common/api_kit.rs"]
mod api_kit;
mod common;

use api_kit::COOKIE;
use common::http;
use orbit_proxy::api::ApiState;
use orbit_store::{RunOwner, RunResult, Store};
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

fn id(v: &Value) -> String {
    v["id"].as_str().unwrap().to_owned()
}

async fn make_agent(addr: SocketAddr, name: &str) -> String {
    let (status, agent) = call(addr, "POST", "/agents", Some(json!({"name": name, "role": "Tester"}))).await;
    assert_eq!(status, 201, "{agent}");
    id(&agent)
}

#[tokio::test]
async fn a_workflow_goes_through_its_whole_life() {
    let r = rig().await;
    let agent = make_agent(r.addr, "Kame").await;
    let (s, w) = call(r.addr, "POST", "/workflows", Some(json!({"name": "  Monday brief ", "trigger": {"kind": "manual"}}))).await;
    assert_eq!(s, 201, "{w}");
    let wid = id(&w);
    assert_eq!(
        w,
        json!({"id": wid, "name": "Monday brief", "enabled": true, "trigger": {"kind": "manual"}, "steps": [],
               "layout": {"trigger": {"x": 0.0, "y": 0.0}}, "lastRunAt": null})
    );
    let path = format!("/workflows/{wid}");
    let schedule = "Every Mon, Wed at 08:00 (Asia/Tokyo)";
    let patch = json!({
        "trigger": {"kind": "schedule", "every": schedule},
        "steps": [{"id": "s1", "agentId": agent, "prompt": "Find items"}, {"id": "s2", "agentId": "", "prompt": ""}],
        "layout": {"trigger": {"x": 0, "y": 0}, "s1": {"x": 296, "y": 32}, "s2": {"x": 592, "y": 0}}
    });
    let (s, u) = call(r.addr, "PATCH", &path, Some(patch)).await;
    assert_eq!(s, 200, "{u}");
    assert_eq!(u["trigger"], json!({"kind": "schedule", "every": schedule}), "the schedule text is stored as written");
    assert_eq!(u["steps"][1], json!({"id": "s2", "agentId": "", "prompt": ""}));
    assert_eq!(call(r.addr, "GET", &path, None).await, (200, u.clone()));
    let (_, off) = call(r.addr, "PATCH", &path, Some(json!({"enabled": false}))).await;
    assert_eq!((off["enabled"].clone(), off["steps"].clone()), (json!(false), u["steps"].clone()));
    let (s, copy) = call(r.addr, "POST", &format!("{path}/duplicate"), None).await;
    assert_eq!((s, copy["name"].as_str(), copy["enabled"].clone()), (201, Some("Monday brief copy"), json!(false)));
    assert_ne!(id(&copy), wid);
    let (_, list) = call(r.addr, "GET", "/workflows", None).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
    assert_eq!(call(r.addr, "GET", &format!("{path}/history"), None).await, (200, json!({"items": []})));
    assert_eq!(call(r.addr, "DELETE", &path, None).await.0, 204);
    assert_eq!(call(r.addr, "GET", &path, None).await.0, 404);
    assert_eq!(call(r.addr, "DELETE", &path, None).await.0, 404);
    assert_eq!(call(r.addr, "GET", &format!("{path}/history"), None).await.0, 404);
}

#[tokio::test]
async fn workflow_input_is_checked_and_nothing_changes_when_it_is_refused() {
    let r = rig().await;
    let (_, w) = call(r.addr, "POST", "/workflows", Some(json!({"name": "w", "trigger": {"kind": "manual"}}))).await;
    let path = format!("/workflows/{}", id(&w));
    let step = |n: usize| json!({"id": format!("s{n}"), "agentId": "", "prompt": "p"});
    let nine: Vec<_> = (1..=9).map(step).collect();
    let cases: Vec<(Value, u16, &str)> = vec![
        (json!({"steps": nine}), 400, "invalid_input"),
        (json!({"steps": [step(1), step(1)]}), 400, "invalid_input"),
        (json!({"steps": [{"id": "s1", "agentId": "00000000-0000-4000-8000-000000000000", "prompt": ""}]}), 400, "invalid_input"),
        (json!({"trigger": {"kind": "schedule", "every": "bad;text"}}), 400, "invalid_input"),
        (json!({"trigger": {"kind": "schedule", "every": "x".repeat(201)}}), 400, "invalid_input"),
        (json!({"layout": {"s1": {"x": 1, "y": 1}}}), 400, "invalid_input"),
        (json!({"layout": {"trigger": {"x": 100_001, "y": 0}}}), 400, "invalid_input"),
        (json!({"layout": {"trigger": {"x": 0}}}), 400, "invalid_body"),
        (json!({"trigger": {"kind": "cron"}}), 400, "invalid_body"),
        (json!({"lastRunAt": "2026-01-01T00:00:00Z"}), 400, "invalid_body"),
        (json!({"name": ""}), 400, "invalid_input"),
        (json!({"enabled": "yes"}), 400, "invalid_body"),
    ];
    for (body, status, error) in cases {
        let (s, e) = call(r.addr, "PATCH", &path, Some(body.clone())).await;
        assert_eq!((s, code(&e)), (status, error), "{body}");
    }
    assert_eq!(call(r.addr, "GET", &path, None).await.1, w, "no refused call changed the workflow");
    assert_eq!(call(r.addr, "GET", "/workflows/not-an-id", None).await.0, 400);
    assert_eq!(code(&call(r.addr, "GET", "/workflows/not-an-id", None).await.1), "invalid_id");
    let (s, e) = call(r.addr, "POST", "/workflows", Some(json!({"trigger": {"kind": "manual"}}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_body"));
}

#[tokio::test]
async fn the_canvas_saves_one_position_at_a_time() {
    let r = rig().await;
    let layout = |x: f64| json!({"trigger": {"x": 0, "y": 0}, "s1": {"x": x, "y": 32}});
    let (_, w) = call(
        r.addr,
        "POST",
        "/workflows",
        Some(json!({"name": "w", "trigger": {"kind": "manual"}, "steps": [{"id": "s1", "agentId": "", "prompt": "p"}], "layout": layout(296.0)})),
    )
    .await;
    let path = format!("/workflows/{}", id(&w));
    let (s, moved) = call(r.addr, "PATCH", &path, Some(json!({"layout": layout(310.5)}))).await;
    assert_eq!((s, moved["layout"]["s1"].clone()), (200, json!({"x": 310.5, "y": 32.0})));
    assert_eq!(moved["steps"], w["steps"], "a position save leaves the steps alone");
    assert_eq!(call(r.addr, "GET", &path, None).await.1["layout"], moved["layout"]);
}

#[tokio::test]
async fn nothing_starts_a_run_and_the_api_says_so() {
    let r = rig().await;
    let agent = make_agent(r.addr, "Kame").await;
    let (_, w) = call(r.addr, "POST", "/workflows", Some(json!({"name": "w", "trigger": {"kind": "manual"}, "steps": [{"id": "s1", "agentId": agent, "prompt": "p"}]}))).await;
    let wid = id(&w);
    let (s, e) = call(r.addr, "POST", &format!("/workflows/{wid}/run"), None).await;
    assert_eq!((s, code(&e)), (503, "runner_unavailable"));
    let (s, e) = call(r.addr, "POST", "/workflows/00000000-0000-4000-8000-000000000000/run", None).await;
    assert_eq!((s, code(&e)), (404, "not_found"));
    assert_eq!(call(r.addr, "POST", "/workflows/not-an-id/run", None).await.0, 400);
    assert_eq!(call(r.addr, "GET", "/automations/runner", None).await, (200, json!({"available": false})));
    // The refused run left no record, and the workflow claims no last run.
    assert_eq!(call(r.addr, "GET", &format!("/workflows/{wid}/history"), None).await.1, json!({"items": []}));
    assert_eq!(call(r.addr, "GET", &format!("/workflows/{wid}"), None).await.1["lastRunAt"], Value::Null);
    let (_, routine) = call(r.addr, "POST", "/routines", Some(json!({"name": "r", "schedule": "Every day at 08:00", "prompt": "p"}))).await;
    assert_eq!((routine["nextRunAt"].clone(), routine["lastRunAt"].clone(), routine["lastResult"].clone()), (Value::Null, Value::Null, Value::Null));
    // No run route exists for a routine, and no route writes a run record.
    assert_eq!(call(r.addr, "POST", &format!("/routines/{}/run", id(&routine)), None).await.0, 404);
    assert_eq!(call(r.addr, "POST", &format!("/workflows/{wid}/history"), None).await.0, 405);
}

#[tokio::test]
async fn run_records_show_as_history_and_last_run() {
    let r = rig().await;
    let (_, w) = call(r.addr, "POST", "/workflows", Some(json!({"name": "w", "trigger": {"kind": "manual"}}))).await;
    let (_, routine) = call(r.addr, "POST", "/routines", Some(json!({"name": "r", "schedule": "Every day at 08:00", "prompt": "p"}))).await;
    // 1_794_646_800_000 ms is 2026-11-14T09:00:00Z.
    r.store.record_run(RunOwner::Workflow(&id(&w)), 1_794_646_800_000, 41_000, RunResult::Ok).unwrap();
    r.store.record_run(RunOwner::Workflow(&id(&w)), 1_794_646_900_000, 9_000, RunResult::Failed).unwrap();
    r.store.record_run(RunOwner::Routine(&id(&routine)), 1_794_646_800_000, 1, RunResult::Ok).unwrap();
    let (_, history) = call(r.addr, "GET", &format!("/workflows/{}/history", id(&w)), None).await;
    let runs = history["items"].as_array().unwrap();
    assert_eq!(runs.len(), 2);
    assert_eq!((runs[0]["result"].as_str(), runs[0]["durationMs"].clone(), runs[0]["workflowId"].clone()), (Some("failed"), json!(9_000), json!(id(&w))));
    assert_eq!(runs[1]["startedAt"], "2026-11-14T09:00:00.000Z");
    assert_eq!(call(r.addr, "GET", &format!("/workflows/{}", id(&w)), None).await.1["lastRunAt"], "2026-11-14T09:01:40.000Z");
    let (_, after) = call(r.addr, "GET", &format!("/routines/{}", id(&routine)), None).await;
    assert_eq!((after["lastResult"].as_str(), after["lastRunAt"].as_str(), after["nextRunAt"].clone()), (Some("ok"), Some("2026-11-14T09:00:00.000Z"), Value::Null));
}

#[tokio::test]
async fn routines_full_cycle() {
    let r = rig().await;
    let agent = make_agent(r.addr, "Moss").await;
    let (s, routine) = call(r.addr, "POST", "/routines", Some(json!({"name": "Inbox", "schedule": "Every weekday at 08:30", "prompt": "Read mail", "agentId": agent}))).await;
    assert_eq!(s, 201, "{routine}");
    let rid = id(&routine);
    let updated = routine["updatedAt"].as_str().expect("routine revision timestamp");
    assert_eq!(updated.len(), 24);
    assert!(updated.ends_with('Z') && updated.as_bytes()[10] == b'T');
    assert_eq!(
        routine,
        json!({"id": rid, "updatedAt": updated, "name": "Inbox", "schedule": "Every weekday at 08:30", "agentId": agent, "prompt": "Read mail", "paused": false,
               "lastRunAt": null, "lastResult": null, "nextRunAt": null})
    );
    let path = format!("/routines/{rid}");
    let (s, paused) = call(r.addr, "PATCH", &path, Some(json!({"paused": true}))).await;
    assert_eq!((s, paused["paused"].clone()), (200, json!(true)));
    assert!(paused["updatedAt"].as_str().is_some_and(|at| at >= updated));
    let (_, cleared) = call(r.addr, "PATCH", &path, Some(json!({"agentId": null}))).await;
    assert_eq!(cleared["agentId"], Value::Null);
    for (body, error) in [
        (json!({"name": "n", "schedule": "a;b", "prompt": "p"}), "invalid_input"),
        (json!({"name": "n", "schedule": "x", "prompt": " "}), "invalid_input"),
        (json!({"name": "n", "schedule": "x", "prompt": "p", "agentId": "00000000-0000-4000-8000-000000000000"}), "invalid_input"),
        (json!({"name": "n", "schedule": "x", "prompt": "p", "nextRunAt": "2026-01-01T00:00:00Z"}), "invalid_body"),
    ] {
        let (s, e) = call(r.addr, "POST", "/routines", Some(body)).await;
        assert_eq!((s, code(&e)), (400, error));
    }
    assert_eq!(code(&call(r.addr, "PATCH", &path, Some(json!({"lastResult": "ok"}))).await.1), "invalid_body");
    assert_eq!(call(r.addr, "GET", "/routines", None).await.1["items"].as_array().unwrap().len(), 1);
    assert_eq!(call(r.addr, "DELETE", &path, None).await.0, 204);
    assert_eq!(call(r.addr, "GET", &path, None).await.0, 404);
}

#[tokio::test]
async fn deleting_an_agent_clears_the_link_in_steps_and_routines() {
    let r = rig().await;
    let agent = make_agent(r.addr, "Gone").await;
    let (_, w) = call(r.addr, "POST", "/workflows", Some(json!({"name": "w", "trigger": {"kind": "manual"}, "steps": [{"id": "s1", "agentId": agent, "prompt": "p"}]}))).await;
    let (_, routine) = call(r.addr, "POST", "/routines", Some(json!({"name": "r", "schedule": "x", "prompt": "p", "agentId": agent}))).await;
    assert_eq!(call(r.addr, "DELETE", &format!("/agents/{agent}"), None).await.0, 204);
    assert_eq!(call(r.addr, "GET", &format!("/workflows/{}", id(&w)), None).await.1["steps"][0]["agentId"], "");
    assert_eq!(call(r.addr, "GET", &format!("/routines/{}", id(&routine)), None).await.1["agentId"], Value::Null);
}

#[tokio::test]
async fn every_new_route_needs_a_session_and_a_write_needs_the_page_origin() {
    let r = rig().await;
    let any = "00000000-0000-4000-8000-000000000000";
    let routes = [
        ("GET", "/workflows"),
        ("POST", "/workflows"),
        ("GET", &format!("/workflows/{any}")),
        ("PATCH", &format!("/workflows/{any}")),
        ("DELETE", &format!("/workflows/{any}")),
        ("POST", &format!("/workflows/{any}/duplicate")),
        ("GET", &format!("/workflows/{any}/history")),
        ("POST", &format!("/workflows/{any}/run")),
        ("GET", "/automations/runner"),
        ("GET", "/routines"),
        ("POST", "/routines"),
        ("PATCH", &format!("/routines/{any}")),
        ("DELETE", &format!("/routines/{any}")),
    ];
    let origin = format!("http://{}", r.addr);
    for (method, path) in routes {
        let full = format!("/orbit/api{path}");
        let json_type = ("content-type", "application/json");
        let unsigned = http(r.addr, method, &full, &[("origin", origin.as_str()), json_type], b"{}".to_vec()).await;
        assert_eq!(unsigned.status, 401, "{method} {path} without a session");
        if method != "GET" {
            let foreign = http(r.addr, method, &full, &[("cookie", COOKIE), ("origin", "http://evil.test"), json_type], b"{}".to_vec()).await;
            assert_eq!(foreign.status, 403, "{method} {path} from a foreign origin");
            let bare = http(r.addr, method, &full, &[("cookie", COOKIE), json_type], b"{}".to_vec()).await;
            assert_eq!(bare.status, 403, "{method} {path} without an origin");
        }
    }
    assert_eq!(call(r.addr, "GET", "/workflows", None).await.1, json!({"items": []}), "no refused call changed data");
}

#[tokio::test]
async fn a_bad_body_never_repeats_the_prompt() {
    let r = rig().await;
    let secret = "private-prompt-words";
    let (s, e) = call(r.addr, "POST", "/workflows", Some(json!({"name": "w", "trigger": {"kind": "manual"}, "steps": [{"id": "s1", "agentId": "", "prompt": secret, "extra": secret}]}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_body"));
    assert!(!e.to_string().contains(secret), "{e}");
    let (s, e) = call(r.addr, "POST", "/workflows", Some(json!({"name": "w", "trigger": {"kind": "manual"}, "steps": [{"id": "bad id", "agentId": "", "prompt": secret}]}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_input"));
    assert!(!e.to_string().contains(secret), "{e}");
    let (s, e) = call(r.addr, "POST", "/routines", Some(json!({"name": secret, "schedule": "a;b", "prompt": secret}))).await;
    assert_eq!((s, code(&e)), (400, "invalid_input"));
    assert!(!e.to_string().contains(secret), "{e}");
}

#[tokio::test]
async fn automations_survive_a_restart() {
    let r = rig().await;
    let (_, w) = call(r.addr, "POST", "/workflows", Some(json!({"name": "Kept", "trigger": {"kind": "schedule", "every": "Every day at 08:00"}}))).await;
    let again = api_kit::start_with(ApiState::open(r.dir.path())).await;
    assert_eq!(call(again, "GET", &format!("/workflows/{}", id(&w)), None).await.1["name"], "Kept");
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
async fn changes_reach_the_event_stream() {
    let r = rig().await;
    let mut stream = tokio::net::TcpStream::connect(r.addr).await.unwrap();
    stream.write_all(format!("GET /orbit/api/events HTTP/1.1\r\nHost: {}\r\nCookie: {COOKIE}\r\n\r\n", r.addr).as_bytes()).await.unwrap();
    let mut seen = String::new();
    read_until(&mut stream, &mut seen, "event: ready").await;
    let (_, w) = call(r.addr, "POST", "/workflows", Some(json!({"name": "w", "trigger": {"kind": "manual"}}))).await;
    let (_, routine) = call(r.addr, "POST", "/routines", Some(json!({"name": "r", "schedule": "x", "prompt": "p"}))).await;
    call(r.addr, "DELETE", &format!("/workflows/{}", id(&w)), None).await;
    call(r.addr, "DELETE", &format!("/routines/{}", id(&routine)), None).await;
    let last = format!(r#"data: {{"collection":"routines","id":"{}","kind":"deleted"}}"#, id(&routine));
    read_until(&mut stream, &mut seen, &last).await;
    let kinds: Vec<String> = seen
        .lines()
        .filter_map(|l| l.strip_prefix("data: "))
        .filter(|d| d.contains("collection"))
        .map(|d| {
            let v: Value = serde_json::from_str(d).unwrap();
            format!("{}/{}", v["collection"].as_str().unwrap(), v["kind"].as_str().unwrap())
        })
        .collect();
    assert_eq!(
        kinds,
        ["workflows/created", "routines/created", "workflows/deleted", "routines/deleted"]
    );
}
