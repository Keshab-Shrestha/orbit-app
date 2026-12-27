//! `/orbit/api/improvements` (ADR-161). A real store in a temp folder. Nothing here touches the owner's data.
#[path = "common/api_kit.rs"]
mod api_kit;
mod common;

use api_kit::COOKIE;
use common::http;
use orbit_proxy::api::ApiState;
use orbit_store::{ImprovementKind, NewAgent, NewImprovement};
use serde_json::{Value, json};
use std::net::SocketAddr;

async fn call(addr: SocketAddr, method: &str, path: &str) -> (u16, Value) {
    let origin = format!("http://{addr}");
    let headers = vec![("cookie", COOKIE), ("origin", origin.as_str())];
    let resp = http(addr, method, &format!("/orbit/api{path}"), &headers, Vec::new()).await;
    (resp.status.as_u16(), serde_json::from_slice(&resp.body).unwrap_or(Value::Null))
}

fn edit(target: &str, text: &str) -> NewImprovement {
    NewImprovement { kind: ImprovementKind::Soul, target: target.into(), text: text.into(), why: "why".into(), evidence: vec!["t1".into()], caller_agent: None, source_ref: None, expected_text: None }
}

#[tokio::test]
async fn the_owner_lists_approves_rejects_and_reverts_improvements() {
    let dir = tempfile::tempdir().unwrap();
    let api = ApiState::open(dir.path());
    let store = api.store().unwrap().clone();
    let addr = api_kit::start_with(api).await;
    let a = store.create_agent(serde_json::from_value::<NewAgent>(json!({"name": "Scout", "role": "R", "soul": "Calm."})).unwrap()).unwrap().id;

    let applied = store.submit_improvement(edit(&a, "Calm.\nCheck.")).unwrap();
    let applied = store.approve_improvement(&applied.id).unwrap();
    let waiting = store.submit_improvement(edit(&a, "Whole.")).unwrap();
    let (status, list) = call(addr, "GET", "/improvements").await;
    assert_eq!((status, list["items"].as_array().map(Vec::len)), (200, Some(2)));
    assert_eq!(list["items"][0]["id"], waiting.id.as_str(), "newest first");
    let item = list["items"].as_array().unwrap().iter().find(|i| i["id"] == applied.id.as_str()).unwrap();
    assert_eq!((item["kind"].as_str(), item["state"].as_str(), item["targetName"].as_str(), item["oldText"].as_str(), item["newText"].as_str()), (Some("soul"), Some("applied"), Some("Scout"), Some("Calm."), Some("Calm.\nCheck.")));
    assert_eq!((item["evidence"].clone(), item["sourceAgent"].clone(), item["appliedVersion"].clone(), item["decidedAt"].is_number(), item["createdAt"].is_number()), (json!(["t1"]), Value::Null, json!(2), true, true));
    assert_eq!(call(addr, "GET", "/improvements?state=proposed").await.1["items"].as_array().map(Vec::len), Some(1));
    assert_eq!(call(addr, "GET", "/improvements?state=bogus").await.0, 400);

    // The target changed by hand: approve and revert conflict.
    store.add_soul_version(&a, "By hand.").unwrap();
    let (status, body) = call(addr, "POST", &format!("/improvements/{}/approve", waiting.id)).await;
    assert_eq!((status, body["error"]["code"].as_str()), (409, Some("changed_since")));
    let (status, body) = call(addr, "POST", &format!("/improvements/{}/revert", applied.id)).await;
    assert_eq!((status, body["error"]["code"].as_str()), (409, Some("changed_since")));

    let (status, body) = call(addr, "POST", &format!("/improvements/{}/reject", waiting.id)).await;
    assert_eq!((status, body["state"].as_str()), (200, Some("rejected")));
    assert_eq!(call(addr, "POST", &format!("/improvements/{}/reject", waiting.id)).await.0, 409);

    // A clean revert.
    store.add_soul_version(&a, "Calm.").unwrap();
    let again = store.submit_improvement(edit(&a, "Calm.\nMore.")).unwrap();
    store.approve_improvement(&again.id).unwrap();
    let (status, body) = call(addr, "POST", &format!("/improvements/{}/revert", again.id)).await;
    assert_eq!((status, body["state"].as_str()), (200, Some("reverted")));
    assert_eq!(store.get_agent(&a).unwrap().soul, "Calm.");
    // An approve of a proposal that still fits.
    let p = store.submit_improvement(edit(&a, "Rewritten.")).unwrap();
    let (status, body) = call(addr, "POST", &format!("/improvements/{}/approve", p.id)).await;
    assert_eq!((status, body["state"].as_str()), (200, Some("applied")));
    assert_eq!(store.get_agent(&a).unwrap().soul, "Rewritten.");
    assert_eq!(call(addr, "POST", &format!("/improvements/{}/approve", new_id())).await.0, 404);
    assert_eq!(call(addr, "POST", "/improvements").await.0, 415);
}

fn new_id() -> String {
    "00000000-0000-4000-8000-000000000000".into()
}
