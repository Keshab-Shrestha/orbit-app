//! The `/__orbit/native` bridge: auth, status, relay both ways, limits. A fake sidecar answers the session check.
mod common;
use orbit_proxy::{native::NativeHub, state::ProxyState, upstream::Upstream};
use axum::{Router, http::HeaderMap, routing::get};
use common::{Ws, http, next, ws_connect};
use futures_util::SinkExt;
use serde_json::{Value, json};
use std::{net::SocketAddr, time::Duration};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

const COOKIE: (&str, &str) = ("cookie", "orbit_session=good");

async fn session(headers: HeaderMap) -> ([(&'static str, &'static str); 1], String) {
    let ok = headers.get("cookie").is_some_and(|c| c == "orbit_session=good");
    ([("content-type", "application/json")], json!({"authenticated": ok}).to_string())
}

async fn setup() -> (SocketAddr, NativeHub) {
    let sidecar = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream = sidecar.local_addr().unwrap();
    let app = Router::new().route("/api/auth/session", get(session));
    tokio::spawn(async move { axum::serve(sidecar, app).await.unwrap() });
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let state = ProxyState::new(Upstream::parse_loopback(&format!("http://{upstream}")).unwrap(), Vec::new());
    let hub = state.native.clone();
    tokio::spawn(async move {
        let _ = orbit_proxy::serve(l, state, std::future::pending()).await;
    });
    (addr, hub)
}

async fn frame(ws: &mut Ws) -> Value {
    match next(ws).await {
        Message::Text(t) => serde_json::from_str(t.as_str()).unwrap(),
        other => panic!("not a text frame: {other:?}"),
    }
}

async fn connect(addr: SocketAddr) -> Ws {
    ws_connect(addr, "/__orbit/native", &[COOKIE]).await.expect("native bridge connects with the session cookie")
}

#[tokio::test]
async fn needs_the_session_cookie_and_the_same_origin() {
    let (addr, _hub) = setup().await;
    for extra in [vec![], vec![("cookie", "orbit_session=bad")]] {
        let err = ws_connect(addr, "/__orbit/native", &extra).await.expect_err("refused");
        assert!(format!("{err}").contains("401"), "{err}");
    }
    let origin = format!("http://{addr}");
    let evil = ws_connect(addr, "/__orbit/native", &[COOKIE, ("origin", "http://evil.test")]).await.expect_err("refused");
    assert!(format!("{evil}").contains("403"), "{evil}");
    assert!(ws_connect(addr, "/__orbit/native", &[COOKIE, ("origin", origin.as_str())]).await.is_ok());
    // A plain GET is not an upgrade.
    assert_eq!(http(addr, "GET", "/__orbit/native", &[COOKIE], vec![]).await.status, 400);
}

#[tokio::test]
async fn status_without_a_helper_then_with_one() {
    let (addr, hub) = setup().await;
    let mut ws = connect(addr).await;
    assert_eq!(frame(&mut ws).await, json!({"type": "status", "native": false}));
    let _commands = hub.attach();
    assert_eq!(frame(&mut ws).await, json!({"type": "status", "native": true}));
    hub.publish(json!({"type": "status", "native": true, "permissions": {"inputMonitoring": true, "accessibility": false}}));
    assert_eq!(frame(&mut ws).await["permissions"]["accessibility"], false);
    // A client that connects later gets the last status first.
    let mut late = connect(addr).await;
    assert_eq!(frame(&mut late).await["permissions"]["inputMonitoring"], true);
    hub.detach();
    assert_eq!(frame(&mut late).await, json!({"type": "status", "native": false}));
}

#[tokio::test]
async fn holds_relay_down_and_inserts_round_trip() {
    let (addr, hub) = setup().await;
    let mut commands = hub.attach();
    let mut ws = connect(addr).await;
    assert_eq!(frame(&mut ws).await["native"], true);
    hub.publish(json!({"type": "hold", "id": "dictate", "phase": "down"}));
    assert_eq!(frame(&mut ws).await, json!({"type": "hold", "id": "dictate", "phase": "down"}));

    ws.send(Message::text(r#"{"type":"configure","dictate":"fn","talk":"ctrl+opt","enabled":true,"junk":1}"#)).await.unwrap();
    assert_eq!(commands.recv().await.unwrap(), json!({"type": "configure", "enabled": true, "dictate": "fn", "talk": "ctrl+opt"}));
    ws.send(Message::text(r#"{"type":"insert","id":"r1","text":"hello wörld"}"#)).await.unwrap();
    assert_eq!(commands.recv().await.unwrap(), json!({"type": "insert", "id": "r1", "text": "hello wörld"}));
    hub.publish(json!({"type": "inserted", "id": "r1", "ok": true, "method": "paste", "reason": null}));
    assert_eq!(frame(&mut ws).await["method"], "paste");
}

#[tokio::test]
async fn bad_and_oversized_messages_are_refused() {
    let (addr, hub) = setup().await;
    let mut commands = hub.attach();
    let mut ws = connect(addr).await;
    let _ = frame(&mut ws).await;
    ws.send(Message::text("nope")).await.unwrap();
    assert_eq!(frame(&mut ws).await["code"], "bad_json");
    ws.send(Message::text(r#"{"type":"rm -rf"}"#)).await.unwrap();
    assert_eq!(frame(&mut ws).await["code"], "bad_message");
    ws.send(Message::binary(vec![1, 2, 3])).await.unwrap();
    assert_eq!(frame(&mut ws).await["code"], "bad_message");
    let long = "a".repeat(20_001);
    ws.send(Message::text(json!({"type": "insert", "id": "big", "text": long}).to_string())).await.unwrap();
    assert_eq!(frame(&mut ws).await["code"], "text_too_long");
    let failed = frame(&mut ws).await;
    assert_eq!((failed["type"].as_str(), failed["id"].as_str(), failed["reason"].as_str()), (Some("inserted"), Some("big"), Some("text_too_long")));
    assert!(commands.try_recv().is_err(), "nothing bad reached the helper");
    // A frame over 64 KB closes the connection.
    ws.send(Message::text("x".repeat(70 * 1024))).await.unwrap();
    let ended = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match common::next_opt(&mut ws).await {
                None | Some(Message::Close(_)) => return true,
                Some(_) => continue,
            }
        }
    })
    .await;
    assert_eq!(ended, Ok(true));
}

#[tokio::test]
async fn inserts_are_rate_limited_and_without_a_helper_they_fail_fast() {
    let (addr, hub) = setup().await;
    let mut ws = connect(addr).await;
    let _ = frame(&mut ws).await;
    ws.send(Message::text(r#"{"type":"insert","id":"n1","text":"x"}"#)).await.unwrap();
    assert_eq!(frame(&mut ws).await["code"], "no_native");
    assert_eq!(frame(&mut ws).await["reason"], "no_native");

    let mut commands = hub.attach();
    let _ = frame(&mut ws).await;
    for i in 0..11 {
        ws.send(Message::text(json!({"type": "insert", "id": format!("i{i}"), "text": "x"}).to_string())).await.unwrap();
    }
    // The first 9 more fit (the no_native one counted as 1 of 10); the rest are refused.
    let mut limited = 0;
    for _ in 0..4 {
        if let Ok(Message::Text(t)) = tokio::time::timeout(Duration::from_millis(500), next(&mut ws)).await {
            limited += usize::from(t.contains("rate_limited"));
        }
    }
    assert!(limited >= 1, "no rate_limited frame");
    let mut got = 0;
    while commands.try_recv().is_ok() {
        got += 1;
    }
    assert_eq!(got, 9, "inserts that passed the limit");
}

#[tokio::test]
async fn a_newer_client_replaces_the_older_one() {
    let (addr, _hub) = setup().await;
    let mut first = connect(addr).await;
    let _ = frame(&mut first).await;
    let mut second = connect(addr).await;
    let _ = frame(&mut second).await;
    match next(&mut first).await {
        Message::Close(Some(cf)) => assert_eq!(u16::from(cf.code), 4000),
        other => panic!("expected close 4000, got {other:?}"),
    }
}
