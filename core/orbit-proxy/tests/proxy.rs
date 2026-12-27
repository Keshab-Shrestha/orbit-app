//! Proxy behaviour against a fake upstream. No Node needed.
mod common;
use orbit_proxy::handler::{Handlers, LocalHandler, RpcRequest, exit_success};
use common::*;
use futures_util::{SinkExt, StreamExt};
use http_body_util::BodyExt;
use hyper_util::{client::legacy::Client, rt::TokioExecutor};
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use tokio_tungstenite::tungstenite::{Message, protocol::{CloseFrame, frame::coding::CloseCode}};

async fn pair() -> (Fake, ProxyHandle) {
    let fake = start_fake().await;
    let proxy = start_proxy(fake.addr, Vec::new()).await;
    (fake, proxy)
}

#[tokio::test]
async fn http_request_arrives_unchanged_with_proxy_host() {
    let (fake, proxy) = pair().await;
    let body = vec![7u8; 1000];
    // The proxy keeps only the session cookies of the sidecar port it forwards to (the fake one here).
    let own_cookie = format!("orbit_session_{}_a=tok; k=v", fake.addr.port());
    let r = http(proxy.addr, "POST", "/api/x/y?a=1&b=%20z&a=2", &[("cookie", own_cookie.as_str()), ("authorization", "Bearer abc"), ("x-custom", "1"), ("connection", "x-hop"), ("x-hop", "gone")], body).await;
    let v: Value = serde_json::from_slice(&r.body).unwrap();
    assert_eq!(v["method"], "POST");
    assert_eq!(v["path"], "/api/x/y");
    assert_eq!(v["query"], "a=1&b=%20z&a=2");
    assert_eq!(v["host"], proxy.addr.to_string(), "Host must stay the proxy address");
    assert_eq!(v["cookie"], own_cookie.as_str());
    assert_eq!(v["authorization"], "Bearer abc");
    assert_eq!(v["x-custom"], "1");
    assert_eq!(v["body_len"], 1000);
    assert_eq!(v["has_connection_hdr"], false, "headers named in Connection are hop-by-hop");
}

#[tokio::test]
async fn http_response_status_headers_and_all_set_cookies_pass() {
    let (_fake, proxy) = pair().await;
    let r = http(proxy.addr, "GET", "/cookies", &[], vec![]).await;
    assert_eq!(r.status, 201);
    let cookies: Vec<_> = r.headers.get_all("set-cookie").iter().map(|v| v.to_str().unwrap().to_string()).collect();
    assert_eq!(cookies, ["orbit_session_3791_abc=v1; Path=/; HttpOnly; SameSite=Lax", "other=2; Path=/api"]);
    let t = http(proxy.addr, "GET", "/teapot", &[], vec![]).await;
    assert_eq!((t.status.as_u16(), t.headers["x-up"].to_str().unwrap(), &t.body[..]), (418, "1", &b"short and stout"[..]));
}

#[tokio::test]
async fn large_request_body_is_streamed_through() {
    let (_fake, proxy) = pair().await;
    let body = vec![1u8; 20 * 1024 * 1024];
    let r = http(proxy.addr, "PUT", "/api/upload", &[], body).await;
    let v: Value = serde_json::from_slice(&r.body).unwrap();
    assert_eq!(v["body_len"], 20 * 1024 * 1024);
}

#[tokio::test]
async fn sse_chunks_are_not_buffered() {
    let (_fake, proxy) = pair().await;
    let client: Client<_, http_body_util::Empty<axum::body::Bytes>> = Client::builder(TokioExecutor::new()).build_http();
    let t0 = Instant::now();
    let resp = client.get(format!("http://{}/sse", proxy.addr).parse().unwrap()).await.unwrap();
    assert_eq!(resp.headers()["content-type"], "text/event-stream");
    let mut body = resp.into_body();
    let first = body.frame().await.unwrap().unwrap().into_data().unwrap();
    assert_eq!(&first[..], b"data: 0\n\n");
    assert!(t0.elapsed() < Duration::from_millis(350), "first chunk waited for the stream end: {:?}", t0.elapsed());
    let mut n = 1;
    while let Some(f) = body.frame().await {
        if f.unwrap().is_data() {
            n += 1;
        }
    }
    assert_eq!(n, 3);
    assert!(t0.elapsed() >= Duration::from_millis(750));
}

#[tokio::test]
async fn dead_sidecar_gives_502_for_http_and_ws() {
    let dead = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap(); // closed at once
    let proxy = start_proxy(dead, Vec::new()).await;
    assert_eq!(http(proxy.addr, "GET", "/x", &[], vec![]).await.status, 502);
    match ws_connect(proxy.addr, "/ws", &[]).await {
        Err(tokio_tungstenite::tungstenite::Error::Http(r)) => assert_eq!(r.status(), 502),
        other => panic!("expected 502, got {:?}", other.map(|_| ())),
    }
}

#[tokio::test]
async fn ws_text_and_binary_frames_round_trip_at_all_sizes() {
    let (_fake, proxy) = pair().await;
    let mut ws = ws_connect(proxy.addr, "/ws", &[]).await.unwrap();
    let k48 = 48 * 1024;
    for n in [0, 1, k48 - 1, k48, k48 + 1, 2 * k48, 1 << 20, 4 << 20, 5 << 20] {
        let text: String = (0..n).map(|i| char::from(b'a' + (i % 26) as u8)).collect();
        ws.send(Message::Text(text.clone().into())).await.unwrap();
        match next(&mut ws).await {
            Message::Text(t) => assert!(t.as_str() == text, "text of {n} bytes changed"),
            m => panic!("{m:?}"),
        }
        let bin: Vec<u8> = (0..n).map(|i| (i % 251) as u8).collect();
        ws.send(Message::Binary(bin.clone().into())).await.unwrap();
        match next(&mut ws).await {
            Message::Binary(b) => assert!(b[..] == bin[..], "binary of {n} bytes changed"),
            m => panic!("{m:?}"),
        }
    }
    // Non-ASCII and JSON-looking text pass byte for byte.
    let odd = "{\"b\" : 1,\n \"a\":\"héllo \u{1F600}\"}";
    ws.send(Message::Text(odd.into())).await.unwrap();
    assert!(matches!(next(&mut ws).await, Message::Text(t) if t.as_str() == odd));
}

#[tokio::test]
async fn ws_upgrade_keeps_query_cookie_authorization_origin_and_host() {
    let (fake, proxy) = pair().await;
    let origin = format!("http://{}", proxy.addr);
    let own_cookie = format!("orbit_session_{}_z=abc", fake.addr.port());
    let mut ws = ws_connect(proxy.addr, "/ws?orchestrationProtocol=2&wsTicket=t%2Fk&frameParts=1", &[("cookie", own_cookie.as_str()), ("authorization", "Bearer q"), ("origin", &origin)]).await.unwrap();
    ws.send(Message::Text("hi".into())).await.unwrap();
    next(&mut ws).await;
    assert_eq!(fake.seen.ws_uris.lock().unwrap()[0], "/ws?orchestrationProtocol=2&wsTicket=t%2Fk&frameParts=1");
    let h = fake.seen.ws_headers.lock().unwrap()[0].clone();
    assert_eq!(h["cookie"], own_cookie.as_str());
    assert_eq!(h["authorization"], "Bearer q");
    assert_eq!(h["origin"], origin);
    assert_eq!(h["host"], proxy.addr.to_string());
}

#[tokio::test]
async fn ws_refused_by_sidecar_returns_its_status_and_body() {
    let (_fake, proxy) = pair().await;
    match ws_connect(proxy.addr, "/ws-deny", &[]).await {
        Err(tokio_tungstenite::tungstenite::Error::Http(r)) => {
            assert_eq!(r.status(), 401);
            assert_eq!(r.body().as_deref(), Some(&b"no ticket"[..]));
        }
        other => panic!("{:?}", other.map(|_| ())),
    }
}

#[tokio::test]
async fn ws_client_close_reaches_the_sidecar_and_ends_both_sides() {
    let (_fake, proxy) = pair().await;
    let mut ws = ws_connect(proxy.addr, "/ws", &[]).await.unwrap();
    ws.close(Some(CloseFrame { code: CloseCode::Normal, reason: "bye".into() })).await.unwrap();
    let end = tokio::time::timeout(Duration::from_secs(5), async { while ws.next().await.is_some() {} }).await;
    assert!(end.is_ok(), "client side did not finish");
}

#[tokio::test]
async fn ws_sidecar_close_code_and_reason_reach_the_client() {
    let (_fake, proxy) = pair().await;
    let mut ws = ws_connect(proxy.addr, "/ws", &[]).await.unwrap();
    ws.send(Message::Text("close:4001:go away".into())).await.unwrap();
    match next(&mut ws).await {
        Message::Close(Some(f)) => assert_eq!((u16::from(f.code), f.reason.as_str()), (4001, "go away")),
        m => panic!("{m:?}"),
    }
}

#[tokio::test]
async fn ws_sidecar_vanishing_closes_the_client_with_1011() {
    let (_fake, proxy) = pair().await;
    let mut ws = ws_connect(proxy.addr, "/ws", &[]).await.unwrap();
    ws.send(Message::Text("drop".into())).await.unwrap();
    match next(&mut ws).await {
        Message::Close(Some(f)) => assert_eq!(u16::from(f.code), 1011),
        m => panic!("{m:?}"),
    }
}

#[tokio::test]
async fn ws_reconnect_makes_a_new_upstream_connection_and_clients_are_independent() {
    let (fake, proxy) = pair().await;
    let mut a = ws_connect(proxy.addr, "/ws?wsTicket=one", &[]).await.unwrap();
    let mut b = ws_connect(proxy.addr, "/ws?wsTicket=two", &[]).await.unwrap();
    a.send(Message::Text("from a".into())).await.unwrap();
    b.send(Message::Text("from b".into())).await.unwrap();
    assert!(matches!(next(&mut a).await, Message::Text(t) if t.as_str() == "from a"));
    assert!(matches!(next(&mut b).await, Message::Text(t) if t.as_str() == "from b"));
    a.close(None).await.unwrap();
    drop(a);
    let mut a2 = ws_connect(proxy.addr, "/ws?wsTicket=three", &[]).await.unwrap();
    a2.send(Message::Text("again".into())).await.unwrap();
    assert!(matches!(next(&mut a2).await, Message::Text(t) if t.as_str() == "again"));
    assert!(matches!(next_after(&mut b, "still").await, Message::Text(t) if t.as_str() == "still"));
    assert_eq!(fake.seen.connections.load(std::sync::atomic::Ordering::SeqCst), 3);
    let uris = fake.seen.ws_uris.lock().unwrap().clone();
    assert!(uris.contains(&"/ws?wsTicket=three".to_string()));
}

async fn next_after(ws: &mut Ws, text: &str) -> Message {
    ws.send(Message::Text(text.into())).await.unwrap();
    next(ws).await
}

#[tokio::test]
async fn ws_level_ping_gets_a_pong_with_the_same_payload() {
    let (_fake, proxy) = pair().await;
    let mut ws = ws_connect(proxy.addr, "/ws", &[]).await.unwrap();
    ws.send(Message::Ping(b"abc"[..].into())).await.unwrap();
    let got = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(Ok(Message::Pong(p))) = ws.next().await {
                return p;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(&got[..], b"abc");
}

#[tokio::test]
async fn ws_slow_reader_still_gets_every_frame_in_order() {
    let (_fake, proxy) = pair().await;
    let mut ws = ws_connect(proxy.addr, "/ws", &[]).await.unwrap();
    ws.send(Message::Text("burst:300:65536".into())).await.unwrap();
    for i in 0..300 {
        let Message::Text(t) = next(&mut ws).await else { panic!("not text") };
        assert!(t.as_str().starts_with(&format!("{i}:")), "frame {i} out of order");
        assert_eq!(t.len(), format!("{i}:").len() + 65536);
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
}

struct DemoHandler;
impl LocalHandler for DemoHandler {
    fn claim(&self, r: &RpcRequest) -> Option<Value> {
        (r.tag == "orbit.demo.hello").then(|| exit_success(json!({"hello": "from rust", "echo": r.payload})))
    }
}

#[tokio::test]
async fn local_handler_claims_one_tag_and_everything_else_passes_with_ids_and_order_intact() {
    let fake = start_fake().await;
    let handlers: Handlers = vec![Box::new(DemoHandler)];
    let proxy = start_proxy(fake.addr, handlers).await;
    let mut ws = ws_connect(proxy.addr, "/ws", &[]).await.unwrap();
    // Odd spacing and key order: an unclaimed frame must reach the sidecar as the same bytes.
    let a = r#"{ "id":"1", "_tag":"Request", "tag":"server.getConfig","payload":{},"headers":[] }"#;
    let b = r#"{"_tag":"Request","id":"2","tag":"orbit.demo.hello","payload":{"n":5},"headers":[]}"#;
    let c = r#"{"_tag":"Request","id":"3","tag":"orchestration.subscribeShell","payload":{},"headers":[]}"#;
    let d = r#"{"_tag":"Ping"}"#;
    for f in [a, b, c, d] {
        ws.send(Message::Text(f.into())).await.unwrap();
    }
    let mut passed = Vec::new();
    let mut local = None;
    while passed.len() < 3 || local.is_none() {
        let Message::Text(t) = next(&mut ws).await else { panic!("not text") };
        if t.as_str().contains("from rust") {
            local = Some(serde_json::from_str::<Value>(t.as_str()).unwrap());
        } else {
            passed.push(t.as_str().to_string());
        }
    }
    assert_eq!(passed, [a, c, d], "unclaimed frames: same bytes, same order");
    let reply = local.unwrap();
    assert_eq!(reply["_tag"], "Exit");
    assert_eq!(reply["requestId"], "2");
    assert_eq!(reply["exit"]["_tag"], "Success");
    assert_eq!(reply["exit"]["value"]["echo"]["n"], 5);
    assert_eq!(*fake.seen.texts.lock().unwrap(), [a, c, d], "the claimed call never reached the sidecar");
}

#[tokio::test]
async fn run_refuses_a_non_loopback_sidecar_url() {
    use orbit_proxy::config::{Config, SidecarMode};
    let cfg = Config { listen: "127.0.0.1:0".parse().unwrap(), sidecar: SidecarMode::Url("http://192.168.1.5:3791".into()) };
    let err = orbit_proxy::run(cfg).await.unwrap_err();
    assert!(format!("{err:#}").contains("loopback"), "{err:#}");
}
