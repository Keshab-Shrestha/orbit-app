//! Test kit: a fake upstream (plain Rust, no Node), a proxy in front of it, and small clients.
#![allow(dead_code)]
use orbit_proxy::{handler::Handlers, state::ProxyState, upstream::Upstream};
use axum::{
    Router,
    body::{Body, Bytes},
    extract::{
        Request, State,
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, HeaderName, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::get,
};
use futures_util::StreamExt;
use http_body_util::{BodyExt, Full};
use hyper_util::{client::legacy::Client, rt::TokioExecutor};
use serde_json::json;
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex, atomic::{AtomicUsize, Ordering}},
    time::Duration,
};
use tokio::{net::TcpListener, sync::oneshot};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream,
    tungstenite::{Message as CMessage, client::IntoClientRequest},
};

#[derive(Default)]
pub struct Seen {
    pub ws_headers: Mutex<Vec<HashMap<String, String>>>,
    pub ws_uris: Mutex<Vec<String>>,
    pub texts: Mutex<Vec<String>>,
    pub connections: AtomicUsize,
}

pub struct Fake {
    pub addr: SocketAddr,
    pub seen: Arc<Seen>,
}

pub async fn start_fake() -> Fake {
    let seen = Arc::new(Seen::default());
    let app = Router::new()
        .route("/ws", get(ws_route))
        .route("/sse", get(sse))
        .route("/cookies", get(cookies))
        .route("/api/auth/browser-session", axum::routing::post(browser_session))
        .route("/teapot", get(|| async { (StatusCode::IM_A_TEAPOT, [("x-up", "1")], "short and stout") }))
        .route("/ws-deny", get(|| async { (StatusCode::UNAUTHORIZED, "no ticket") }))
        .fallback(echo)
        .with_state(seen.clone());
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    Fake { addr, seen }
}

/// Describes the request it got, so tests can compare it with what the client sent.
async fn echo(req: Request) -> Response {
    let (parts, body) = req.into_parts();
    let bytes = body.collect().await.unwrap().to_bytes();
    let h = |n: &str| parts.headers.get(n).and_then(|v| v.to_str().ok()).map(String::from);
    let body = json!({
        "method": parts.method.as_str(), "path": parts.uri.path(), "query": parts.uri.query(),
        "host": h("host"), "cookie": h("cookie"), "authorization": h("authorization"),
        "x-custom": h("x-custom"), "body_len": bytes.len(),
        "body_sum": bytes.iter().map(|b| u64::from(*b)).sum::<u64>(),
        "has_connection_hdr": parts.headers.contains_key("x-hop"),
    });
    ([(header::CONTENT_TYPE, "application/json")], body.to_string()).into_response()
}

async fn browser_session(headers: HeaderMap, body: Bytes) -> Response {
    let ok = String::from_utf8_lossy(&body).contains("\"credential\":\"launch-cred\"")
        && headers.get(header::HOST) == headers.get(header::ORIGIN).map(|o| o.to_str().unwrap().trim_start_matches("http://").parse().unwrap()).as_ref();
    if !ok {
        return (StatusCode::UNAUTHORIZED, "no").into_response();
    }
    let mut r = Response::new(Body::from("{}"));
    r.headers_mut().append(header::SET_COOKIE, "orbit_session_1_x=sess; Path=/; HttpOnly".parse().unwrap());
    r
}

async fn cookies() -> Response {
    let mut r = Response::new(Body::from("ok"));
    *r.status_mut() = StatusCode::CREATED;
    r.headers_mut().append(header::SET_COOKIE, "orbit_session_3791_abc=v1; Path=/; HttpOnly; SameSite=Lax".parse().unwrap());
    r.headers_mut().append(header::SET_COOKIE, "other=2; Path=/api".parse().unwrap());
    r
}

async fn sse() -> Response {
    let s = futures_util::stream::unfold(0u32, |i| async move {
        if i == 3 {
            return None;
        }
        if i > 0 {
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
        Some((Ok::<_, std::io::Error>(Bytes::from(format!("data: {i}\n\n"))), i + 1))
    });
    ([(header::CONTENT_TYPE, "text/event-stream")], Body::from_stream(s)).into_response()
}

async fn ws_route(State(seen): State<Arc<Seen>>, uri: Uri, headers: HeaderMap, ws: WebSocketUpgrade) -> Response {
    seen.connections.fetch_add(1, Ordering::SeqCst);
    seen.ws_uris.lock().unwrap().push(uri.to_string());
    seen.ws_headers.lock().unwrap().push(
        headers.iter().filter_map(|(k, v)| Some((k.to_string(), v.to_str().ok()?.to_string()))).collect(),
    );
    ws.max_message_size(64 << 20).max_frame_size(64 << 20).on_upgrade(move |s| ws_session(s, seen))
}

/// Echo server. Commands: `close:CODE:REASON`, `drop`, `burst:N:SIZE`.
async fn ws_session(mut sock: WebSocket, seen: Arc<Seen>) {
    while let Some(Ok(msg)) = sock.next().await {
        match msg {
            Message::Text(t) => {
                seen.texts.lock().unwrap().push(t.as_str().to_string());
                let s = t.as_str();
                if let Some(rest) = s.strip_prefix("close:") {
                    let (code, reason) = rest.split_once(':').unwrap();
                    let _ = sock.send(Message::Close(Some(CloseFrame { code: code.parse().unwrap(), reason: reason.to_string().into() }))).await;
                } else if s == "drop" {
                    return;
                } else if let Some(rest) = s.strip_prefix("burst:") {
                    let (n, size) = rest.split_once(':').unwrap();
                    for i in 0..n.parse::<usize>().unwrap() {
                        let mut m = format!("{i}:");
                        m.extend(std::iter::repeat_n('x', size.parse::<usize>().unwrap()));
                        if sock.send(Message::Text(m.into())).await.is_err() {
                            return;
                        }
                    }
                } else if sock.send(Message::Text(t)).await.is_err() {
                    return;
                }
            }
            Message::Binary(b) => {
                if sock.send(Message::Binary(b)).await.is_err() {
                    return;
                }
            }
            Message::Close(_) => return,
            _ => {}
        }
    }
}

pub struct ProxyHandle {
    pub addr: SocketAddr,
    stop: Option<oneshot::Sender<()>>,
}

impl Drop for ProxyHandle {
    fn drop(&mut self) {
        let _ = self.stop.take().map(|s| s.send(()));
    }
}

pub async fn start_proxy(upstream: SocketAddr, handlers: Handlers) -> ProxyHandle {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let (stop, rx) = oneshot::channel::<()>();
    let state = ProxyState::new(Upstream::parse_loopback(&format!("http://{upstream}")).unwrap(), handlers);
    tokio::spawn(async move {
        let _ = orbit_proxy::serve(l, state, async { let _ = rx.await; }).await;
    });
    ProxyHandle { addr, stop: Some(stop) }
}

pub type Ws = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

pub async fn ws_connect(addr: SocketAddr, path: &str, extra: &[(&str, &str)]) -> Result<Ws, tokio_tungstenite::tungstenite::Error> {
    let mut req = format!("ws://{addr}{path}").into_client_request().unwrap();
    for (k, v) in extra {
        req.headers_mut().insert(HeaderName::from_bytes(k.as_bytes()).unwrap(), v.parse().unwrap());
    }
    tokio_tungstenite::connect_async(req).await.map(|(s, _)| s)
}

/// Next data frame, with a time limit. Panics on timeout.
pub async fn next(ws: &mut Ws) -> CMessage {
    loop {
        match tokio::time::timeout(Duration::from_secs(20), ws.next()).await.expect("timeout").expect("stream ended").expect("ws error") {
            CMessage::Ping(_) | CMessage::Pong(_) => continue,
            m => return m,
        }
    }
}

pub struct HttpResp {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub body: Bytes,
}

pub async fn http(addr: SocketAddr, method: &str, path: &str, headers: &[(&str, &str)], body: Vec<u8>) -> HttpResp {
    let client: Client<_, Full<Bytes>> = Client::builder(TokioExecutor::new()).build_http();
    let mut b = hyper::Request::builder().method(method).uri(format!("http://{addr}{path}"));
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    let resp = client.request(b.body(Full::new(Bytes::from(body))).unwrap()).await.unwrap();
    let (p, body) = resp.into_parts();
    HttpResp { status: p.status, headers: p.headers, body: body.collect().await.unwrap().to_bytes() }
}

/// Like [`next`], but `None` when the stream ends or errors.
pub async fn next_opt(ws: &mut Ws) -> Option<CMessage> {
    match ws.next().await? {
        Ok(CMessage::Ping(_) | CMessage::Pong(_)) => Some(CMessage::Text("".into())),
        Ok(m) => Some(m),
        Err(_) => None,
    }
}
