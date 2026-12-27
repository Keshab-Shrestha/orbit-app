//! Usage counting through the real proxy (ADR-030): a fake upstream emits turn frames, the proxy relays them unchanged, and
//! the observer turns them into usage rows that the `/orbit/api/usage` routes show. A real store in a temp dir. The fake
//! sidecar knows only the sign-in check and a WebSocket echo. Nothing here touches the owner's data or a real provider.
mod common;

use axum::{
    Router,
    extract::ws::{Message, WebSocket, WebSocketUpgrade},
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::get,
};
use common::{http, next, ws_connect};
use futures_util::{SinkExt, StreamExt};
use orbit_proxy::{api::ApiState, state::ProxyState, upstream::Upstream, usage::{Sink, UsageObserver}};
use orbit_store::{Recorded, Store, UsageFact, time::{iso, now_ms}};
use serde_json::{Value, json};
use std::{
    net::SocketAddr,
    sync::{Arc, atomic::{AtomicBool, AtomicU64, Ordering}},
    time::{Duration, Instant},
};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message as CMessage;

const COOKIE: &str = "orbit_session=good";

async fn session(headers: HeaderMap) -> ([(&'static str, &'static str); 1], String) {
    let ok = headers.get("cookie").is_some_and(|c| c == COOKIE);
    let permissions = if ok { vec!["diagnostics:read"] } else { vec![] };
    ([("content-type", "application/json")], json!({"authenticated": ok,
        "sessionMethod": "browser-session-cookie", "permissions": permissions}).to_string())
}

/// Echoes every text frame. A frame that the client sends is a frame "from the sidecar" for the proxy's down direction.
async fn echo(mut sock: WebSocket) {
    while let Some(Ok(msg)) = sock.next().await {
        match msg {
            Message::Text(t) => {
                if sock.send(Message::Text(t)).await.is_err() {
                    return;
                }
            }
            Message::Close(_) => return,
            _ => {}
        }
    }
}

async fn ws_route(ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(echo)
}

async fn start(state: impl FnOnce(ProxyState) -> ProxyState) -> SocketAddr {
    let sidecar = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream = sidecar.local_addr().unwrap();
    let app = Router::new().route("/api/auth/session", get(session)).route("/ws", get(ws_route)).fallback(|| async { (StatusCode::IM_A_TEAPOT, "forwarded") });
    tokio::spawn(async move { axum::serve(sidecar, app).await.unwrap() });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let proxy = state(ProxyState::new(Upstream::parse_loopback(&format!("http://{upstream}")).unwrap(), Vec::new()));
    tokio::spawn(async move {
        let _ = orbit_proxy::serve(listener, proxy, std::future::pending()).await;
    });
    addr
}

async fn get_json(addr: SocketAddr, path: &str) -> (u16, Value) {
    let resp = http(addr, "GET", &format!("/orbit/api{path}"), &[("cookie", COOKIE)], Vec::new()).await;
    (resp.status.as_u16(), serde_json::from_slice(&resp.body).unwrap_or(Value::Null))
}

/// A `provider-turn.updated` chunk, in the shape of the sidecar contract (`OrchestrationV2ThreadStreamItem`).
struct Turn<'a> {
    thread: &'a str,
    turn: &'a str,
    status: &'a str,
    driver: &'a str,
    at: i64,
    input: u64,
    output: u64,
    cache_read: u64,
}

fn turn_frame(t: Turn) -> String {
    let Turn { thread, turn, status, driver, at, input, output, cache_read } = t;
    json!({"_tag": "Chunk", "requestId": "4", "values": [{
        "kind": "event", "sequence": 7,
        "event": {
            "id": format!("evt-{turn}"), "type": "provider-turn.updated", "threadId": thread, "driver": driver, "occurredAt": iso(at),
            "payload": {
                "id": turn, "providerThreadId": "pt-1", "status": status, "model": "model-a",
                "turnTokenUsage": {"usageScope": "main_agent", "usageStatus": "complete", "hasSubagents": false,
                    "inputTokens": input, "outputTokens": output, "cachedInputTokens": cache_read}
            }
        }
    }]})
    .to_string()
}

async fn eventually(what: &str, mut check: impl AsyncFnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !check().await {
        assert!(Instant::now() < deadline, "timeout: {what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn turn_frames_from_the_upstream_reach_the_client_unchanged_and_show_in_the_summary() {
    let dir = tempfile::tempdir().unwrap();
    let addr = start(|s| s.with_api(ApiState::open(dir.path())).with_usage()).await;
    let now = now_ms();
    let mut ws = ws_connect(addr, "/ws", &[("cookie", COOKIE)]).await.unwrap();
    let frames = [
        turn_frame(Turn { thread: "thr-1", turn: "turn-a", status: "completed", driver: "codex", at: now, input: 1_000, output: 200, cache_read: 600 }),
        turn_frame(Turn { thread: "thr-1", turn: "turn-a", status: "completed", driver: "codex", at: now, input: 1_000, output: 200, cache_read: 600 }), // a replay: the same turn
        turn_frame(Turn { thread: "thr-2", turn: "turn-b", status: "failed", driver: "claude", at: now, input: 50, output: 5, cache_read: 0 }),
        turn_frame(Turn { thread: "thr-2", turn: "turn-c", status: "running", driver: "claude", at: now, input: 70, output: 7, cache_read: 0 }), // not final: not counted
        r#"{"_tag":"Pong"}"#.to_owned(),
        "provider-turn.updated but not json".to_owned(), // looks like usage, does not parse: one failure
        r#"{ "odd":   "spacing" }"#.to_owned(),
    ];
    for f in &frames {
        ws.send(CMessage::Text(f.clone().into())).await.unwrap();
    }
    for f in &frames {
        let CMessage::Text(got) = next(&mut ws).await else { panic!("not text") };
        assert_eq!(got.as_str(), f, "the relay keeps every frame byte for byte and in order");
    }
    eventually("two turns counted", async || get_json(addr, "/usage/summary?range=today").await.1["totals"]["events"] == 2).await;

    let (status, summary) = get_json(addr, "/usage/summary?range=today").await;
    assert_eq!(status, 200);
    assert_eq!(summary["totals"], json!({"events": 2, "failed": 1, "inputTokens": 1_050, "outputTokens": 205, "cacheReadTokens": 600, "cacheWriteTokens": 0, "freshInputTokens": 450, "totalTokens": 1_255}));
    assert_eq!(summary["byProvider"][0]["provider"], "codex");
    assert_eq!(summary["byProvider"][1]["provider"], "claude");
    assert_eq!(summary["byModel"][0]["model"], "model-a");
    assert_eq!(summary["days"].as_array().unwrap().len(), 1);
    assert_eq!((summary["range"].as_str(), summary["tzOffsetMin"].as_i64()), (Some("today"), Some(0)));
    let text = summary.to_string();
    assert!(!text.contains("thr-1") && !text.contains("turn-a"), "ids stay in the store: {text}");

    let (_, st) = get_json(addr, "/usage/status").await;
    assert_eq!((st["available"].clone(), st["observing"].clone(), st["droppedFrames"].clone(), st["parseFailures"].clone(), st["writeFailures"].clone()), (json!(true), json!(true), json!(0), json!(1), json!(0)));
    assert!(st["since"].as_str().is_some_and(|s| s.ends_with('Z')));

    // The Home page: the observer runs, so usage is real. No "not connected yet".
    let (status, body) = get_json(addr, "/dashboard/status").await;
    assert_eq!((status, body["usage"].clone()), (200, json!(true)));
    assert!(body["git"].is_boolean(), "git depends on whether a git program runs");
    let (_, stats) = get_json(addr, "/dashboard/stats").await;
    // New = fresh input (1 050 - 600) + output 205. Cached = the 600 cache reads. Nothing is counted twice.
    assert_eq!((stats["usage"]["newTokensToday"].clone(), stats["usage"]["cachedTokensToday"].clone()), (json!(655), json!(600)));
    assert_eq!((stats["usage"]["newTokensWeek"].clone(), stats["usage"]["cachedTokensWeek"].clone()), (json!(655), json!(600)));
    assert_eq!(stats["usage"]["tokenMix"], json!([{"label": "Fresh input", "tokens": 450}, {"label": "Cached input", "tokens": 600}, {"label": "Output", "tokens": 205}]));
    assert_eq!(stats["usage"]["days"][6], json!({"day": stats["usage"]["days"][6]["day"].clone(), "freshInputTokens": 450, "cachedInputTokens": 600, "outputTokens": 205, "runs": 2}));
    assert_eq!((stats["usage"]["recorded"].clone(), stats["usage"]["preview"].clone()), (json!(true), json!(false)));
    assert_eq!(stats["usage"]["days"].as_array().unwrap().len(), 7);
    assert_eq!(stats["usage"]["days"][6]["runs"], 2);
    assert!(stats["usage"].get("costWeekUsd").is_none(), "no money");
    let (_, brief) = get_json(addr, "/dashboard/brief").await;
    assert_eq!(brief["lines"].as_array().unwrap().last().unwrap(), "Usage: 655 new tokens and 600 cached tokens in the last 24 hours.");

    // A new connection counts too, and the same turn again from it is still one row.
    let mut again = ws_connect(addr, "/ws", &[("cookie", COOKIE)]).await.unwrap();
    again.send(CMessage::Text(frames[0].clone().into())).await.unwrap();
    again.send(CMessage::Text(turn_frame(Turn { thread: "thr-9", turn: "turn-z", status: "completed", driver: "codex", at: now, input: 1, output: 1, cache_read: 0 }).into())).await.unwrap();
    next(&mut again).await;
    next(&mut again).await;
    eventually("third turn", async || get_json(addr, "/usage/summary?range=7d").await.1["totals"]["events"] == 3).await;
}

#[tokio::test]
async fn without_the_observer_usage_is_not_connected_and_the_routes_say_so() {
    let dir = tempfile::tempdir().unwrap();
    let addr = start(|s| s.with_api(ApiState::open(dir.path()))).await;
    let mut ws = ws_connect(addr, "/ws", &[("cookie", COOKIE)]).await.unwrap();
    ws.send(CMessage::Text(turn_frame(Turn { thread: "t", turn: "u", status: "completed", driver: "codex", at: now_ms(), input: 5, output: 5, cache_read: 0 }).into())).await.unwrap();
    next(&mut ws).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    let (status, body) = get_json(addr, "/dashboard/status").await;
    assert_eq!((status, body["usage"].clone()), (200, json!(false)));
    assert!(body["git"].is_boolean(), "git depends on whether a git program runs");
    assert_eq!(get_json(addr, "/dashboard/stats").await.1["usage"], Value::Null);
    let (_, st) = get_json(addr, "/usage/status").await;
    assert_eq!((st["available"].clone(), st["observing"].clone(), st["since"].clone()), (json!(true), json!(false), Value::Null));
    assert_eq!(get_json(addr, "/usage/summary").await.1["totals"]["events"], 0, "nothing was counted");
    // A store that did not open: 503 for the summary, and the status still answers.
    let none = start(|s| s).await;
    assert_eq!(get_json(none, "/usage/summary").await.0, 503);
    assert_eq!(get_json(none, "/usage/status").await.1["available"], false);
}

#[tokio::test]
async fn the_summary_asks_for_a_known_range_and_a_real_offset_and_buckets_by_it() {
    let dir = tempfile::tempdir().unwrap();
    let api = ApiState::open(dir.path());
    let store: Arc<Store> = api.store().unwrap().clone();
    let addr = start(|s| s.with_api(api).with_usage()).await;
    let now = now_ms();
    let fact = |turn: &str, at: i64| UsageFact { at, provider: "codex".into(), model: "m".into(), thread_id: "t".into(), turn_id: turn.into(), input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0, ok: true };
    store.record_usage(&[fact("now", now), fact("old", now - 3 * 86_400_000), fact("older", now - 20 * 86_400_000)]).unwrap();
    for (range, events, days) in [("today", 1, 1), ("7d", 2, 7), ("30d", 3, 30)] {
        let (status, s) = get_json(addr, &format!("/usage/summary?range={range}&tz_offset_min=540")).await;
        assert_eq!((status, s["totals"]["events"].clone(), s["days"].as_array().map(Vec::len), s["tzOffsetMin"].clone()), (200, json!(events), Some(days), json!(540)), "{range}");
        assert!(s["from"].as_str().is_some_and(|f| f.ends_with("Z")) && s["to"].as_str().is_some());
    }
    assert_eq!(get_json(addr, "/usage/summary").await.1["range"], "7d", "7d is the default");
    for bad in ["?range=year", "?range=", "?tz_offset_min=abc", "?tz_offset_min=900", "?tz_offset_min=-841", "?range=7d&since=1", "?tz_offset_min="] {
        let (status, body) = get_json(addr, &format!("/usage/summary{bad}")).await;
        assert_eq!((status, body["error"]["code"].clone()), (400, json!("invalid_query")), "{bad}");
    }
    assert_eq!(get_json(addr, "/usage/summary?tz_offset_min=-840").await.0, 200);
    assert_eq!(get_json(addr, "/dashboard/stats?tz_offset_min=999").await.0, 400);
    // The routes need the sign-in like every other route.
    let resp = http(addr, "GET", "/orbit/api/usage/status", &[], Vec::new()).await;
    assert_eq!(resp.status.as_u16(), 401);
}

#[tokio::test]
async fn a_stalled_writer_neither_slows_nor_reorders_the_relay_and_every_frame_is_stored_or_counted_as_dropped() {
    const FRAMES: usize = 3_000;
    let stored = Arc::new(AtomicU64::new(0));
    let released = Arc::new(AtomicBool::new(false)); // the writer waits for this flag, on a blocking thread
    let sink: Sink = {
        let (stored, released) = (stored.clone(), released.clone());
        Arc::new(move |facts: Vec<UsageFact>| {
            while !released.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(5));
            }
            stored.fetch_add(facts.len() as u64, Ordering::SeqCst);
            Ok(Recorded { changed: facts.len(), refused: 0 })
        })
    };
    let observer = UsageObserver::start_with(sink, None);
    let watch = observer.clone();
    let addr = start(|s| s.with_observer(observer)).await;
    let ws = ws_connect(addr, "/ws", &[("cookie", COOKIE)]).await.unwrap();
    let (mut tx, mut rx) = ws.split();
    let now = now_ms();
    let sent: Vec<String> = (0..FRAMES).map(|i| turn_frame(Turn { thread: "thr", turn: &format!("turn-{i}"), status: "completed", driver: "codex", at: now, input: 100, output: 10, cache_read: 0 })).collect();
    let started = Instant::now();
    let sender = {
        let sent = sent.clone();
        tokio::spawn(async move {
            for f in sent {
                tx.send(CMessage::Text(f.into())).await.unwrap();
            }
            tx
        })
    };
    for (i, f) in sent.iter().enumerate() {
        let got = tokio::time::timeout(Duration::from_secs(20), rx.next()).await.expect("the relay stalled").expect("closed").expect("error");
        let CMessage::Text(got) = got else { panic!("not text") };
        assert_eq!(got.as_str(), f, "frame {i} arrived out of order or changed");
    }
    let elapsed = started.elapsed();
    let _tx = sender.await.unwrap();
    assert!(elapsed < Duration::from_secs(15), "the relay took {elapsed:?} while the writer was stalled");
    let dropped_while_stalled = watch.status().dropped_frames;
    assert!(dropped_while_stalled > 0, "a stalled writer must show as dropped frames, got {dropped_while_stalled}");
    assert_eq!(stored.load(Ordering::SeqCst), 0, "the writer was stalled: nothing is stored yet");
    released.store(true, Ordering::SeqCst);
    eventually("the writer drains", async || {
        let s = watch.status();
        stored.load(Ordering::SeqCst) + s.dropped_frames == FRAMES as u64
    })
    .await;
    let s = watch.status();
    assert_eq!((s.parse_failures, s.write_failures), (0, 0));
    assert!(stored.load(Ordering::SeqCst) > 0, "what fit in the queues is stored");
}
