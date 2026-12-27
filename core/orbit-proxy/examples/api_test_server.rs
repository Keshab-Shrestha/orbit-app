//! A proxy with a real store in a temp dir and a fake sidecar, for the web contract test.
//! The skill reader gets a fake home with two skills (`alpha`, `beta`). Never the owner's home.
//! Prints `LISTENING <port>` and `SEED <port>`, then runs until it is killed. The page origin is `http://127.0.0.1:<port>`.
//! The fake sidecar accepts the cookie `orbit_session=good`. Never ships: it is an example.
//!
//! `SEED` is a second loopback port with two routes that make rows through the store: `POST /reply` (body: a `NewReplyDraft`) and `POST /usage` (body: `{provider, model, input, output, cacheRead}`, one finished
//! turn). No `/orbit/api` route makes a reply draft (the writer of a later
//! milestone will) or a usage row (the observer does, from WebSocket frames), so the contract test needs this.
//! The usage observer runs, so the Home page reports usage as counted.
#[path = "../tests/common/api_kit.rs"]
mod api_kit;

use axum::{Router, body::Bytes, http::StatusCode, routing::post};
use orbit_proxy::api::ApiState;
use orbit_store::{NewReplyDraft, Store, UsageFact, time::now_ms};
use std::sync::Arc;

async fn seed_reply(store: Arc<Store>, body: Bytes) -> (StatusCode, String) {
    let Ok(input) = serde_json::from_slice::<NewReplyDraft>(&body) else { return (StatusCode::BAD_REQUEST, "bad draft".into()) };
    match tokio::task::spawn_blocking(move || store.create_reply_draft(input)).await {
        Ok(Ok(draft)) => (StatusCode::CREATED, serde_json::to_string(&draft).unwrap_or_default()),
        Ok(Err(err)) => (StatusCode::BAD_REQUEST, err.to_string()),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "stopped".into()),
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SeedUsage {
    provider: String,
    model: String,
    input: u64,
    output: u64,
    cache_read: u64,
}

async fn seed_usage(store: Arc<Store>, body: Bytes) -> (StatusCode, String) {
    let Ok(input) = serde_json::from_slice::<SeedUsage>(&body) else { return (StatusCode::BAD_REQUEST, "bad usage".into()) };
    let fact = UsageFact {
        at: now_ms(),
        provider: input.provider,
        model: input.model,
        thread_id: "contract-thread".into(),
        turn_id: orbit_store::new_id(),
        input_tokens: input.input,
        output_tokens: input.output,
        cache_read_tokens: input.cache_read,
        cache_write_tokens: 0,
        ok: true,
    };
    match tokio::task::spawn_blocking(move || store.record_usage(&[fact])).await {
        Ok(Ok(_)) => (StatusCode::CREATED, "{}".into()),
        Ok(Err(err)) => (StatusCode::BAD_REQUEST, err.to_string()),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "stopped".into()),
    }
}

#[tokio::main]
async fn main() {
    let dir = std::env::temp_dir().join(format!("orbit-api-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    // A fake home with two skills, so the contract test has real skill files to read (the owner's home is never read).
    let home = dir.join("home");
    for (name, text) in [("alpha", "---\nname: Alpha\ndescription: First test skill\n---\n# Alpha\n"), ("beta", "# Beta\n")] {
        let folder = home.join(".claude/skills").join(name);
        std::fs::create_dir_all(&folder).expect("make the test skill folder");
        std::fs::write(folder.join("SKILL.md"), text).expect("write the test skill");
    }
    // The hub reads from a closed port on this machine: a test that names a source never reaches the internet.
    let api = ApiState::open(&dir).with_home(home).with_hub_bases("http://127.0.0.1:1", "http://127.0.0.1:1");
    let store = api.store().expect("the test store opens").clone();
    let seed = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let seed_port = seed.local_addr().unwrap().port();
    let reply_store = store.clone();
    let usage_store = store.clone();
    let app = Router::new()
        .route("/failed-run", post(move |id: String| async move {
            match store.move_task_from_run(&id, orbit_store::TaskRunLane::Failed) {
                Ok(_) => StatusCode::NO_CONTENT,
                Err(_) => StatusCode::BAD_REQUEST,
            }
        }))
        .route("/reply", post(move |body: Bytes| seed_reply(reply_store.clone(), body)))
        .route("/usage", post(move |body: Bytes| seed_usage(usage_store.clone(), body)));
    tokio::spawn(async move { axum::serve(seed, app).await.unwrap() });
    let addr = api_kit::start_observed(api).await;
    println!("SEED {seed_port}");
    println!("LISTENING {}", addr.port());
    std::future::pending::<()>().await;
}
