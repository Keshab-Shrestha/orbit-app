//! `/orbit/api/agent-proposals`. A real store in a temp folder. Nothing here touches the owner's data.
#[path = "common/api_kit.rs"]
mod api_kit;
mod common;

use api_kit::COOKIE;
use common::http;
use orbit_proxy::api::ApiState;
use orbit_store::{AgentTier, NewAgentProposal};
use serde_json::{Value, json};
use std::net::SocketAddr;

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

#[tokio::test]
async fn the_owner_approves_or_rejects_an_agent_proposal_over_http_and_cannot_make_one() {
    let dir = tempfile::tempdir().unwrap();
    let api = ApiState::open(dir.path());
    let store = api.store().unwrap().clone();
    let addr = api_kit::start_with(api).await;
    let propose = |name: &str| {
        store.propose_agent(NewAgentProposal { name: name.into(), role: "Finds sources".into(), soul: Some("Calm.".into()), reports_to: None, tier: Some(AgentTier::Manager), department: Some("Research".into()) }).unwrap()
    };
    let (keep, drop) = (propose("Scout"), propose("Archivist"));

    let (status, list) = call(addr, "GET", "/agent-proposals", None).await;
    assert_eq!((status, list["items"].as_array().map(Vec::len)), (200, Some(2)));
    let item = list["items"].as_array().unwrap().iter().find(|i| i["id"] == keep.id.as_str()).unwrap();
    assert_eq!((item["id"].as_str(), item["name"].as_str(), item["tier"].as_str(), item["reportsTo"].clone()), (Some(keep.id.as_str()), Some("Scout"), Some("manager"), Value::Null));
    assert_eq!((item["soul"].as_str(), item["department"].as_str(), item.get("kit")), (Some("Calm."), Some("Research"), None));
    assert_eq!(call(addr, "GET", "/agents", None).await, (200, json!({"items": []})), "nothing is an agent yet");

    let (status, made) = call(addr, "POST", &format!("/agent-proposals/{}/approve", keep.id), None).await;
    assert_eq!((status, made["name"].as_str(), made["browser"].as_bool(), made["soulVersion"].as_u64()), (200, Some("Scout"), Some(false), Some(1)));
    assert_eq!((made["soul"].as_str(), made["tier"].as_str(), made["department"].as_str()), (Some("Calm."), Some("manager"), Some("Research")));
    assert_eq!(call(addr, "GET", "/agents", None).await.1["items"].as_array().map(Vec::len), Some(1));
    assert_eq!(call(addr, "POST", &format!("/agent-proposals/{}/reject", drop.id), None).await.0, 204);
    assert_eq!(call(addr, "GET", "/agent-proposals", None).await, (200, json!({"items": []})));
    assert_eq!(call(addr, "POST", &format!("/agent-proposals/{}/approve", keep.id), None).await.0, 404);

    // The window cannot make a proposal: there is no such route.
    assert_eq!(call(addr, "POST", "/agent-proposals", Some(json!({"name": "X", "role": ""}))).await.0, 405);
}
