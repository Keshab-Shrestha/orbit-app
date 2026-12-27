//! WebSocket passthrough. Every data frame is relayed unchanged, in order, in both directions.
//!
//! The proxy first connects to the sidecar with the client's own headers (Host, Origin, Cookie,
//! Authorization, query). If the sidecar refuses the upgrade (401, 426 ...), the client gets that
//! status. Only then does the proxy accept the client socket.
//!
//! WebSocket-level Ping/Pong are answered by each hop and are not relayed. The Effect RPC keep-alive
//! (`{"_tag":"Ping"}`) is a text frame and is relayed like any other frame.
use crate::{handler, headers::{strip_foreign_session_cookies, strip_hop_by_hop}, state::ProxyState, usage::ConnObserver};
use axum::{
    body::Body,
    extract::{
        FromRequestParts, Request,
        ws::{CloseFrame, Message, Utf8Bytes, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use futures_util::{SinkExt, StreamExt};
use std::time::Duration;
use tokio::{net::TcpStream, sync::mpsc, time::timeout};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream,
    tungstenite::{
        self, Message as UMessage,
        protocol::{CloseFrame as UCloseFrame, WebSocketConfig, frame::coding::CloseCode},
    },
};

/// Largest message the proxy relays. The Effect RPC protocol splits at about 48 KB; this is a safety cap.
pub const MAX_WS_MESSAGE: usize = 64 * 1024 * 1024;
/// After one side closes, how long the other side may take to finish its close handshake.
const CLOSE_GRACE: Duration = Duration::from_secs(2);
/// Frames waiting for the client socket (replies from upstream and from Rust handlers).
const CLIENT_QUEUE: usize = 32;

type Upstream = WebSocketStream<MaybeTlsStream<TcpStream>>;

pub fn is_upgrade(headers: &HeaderMap) -> bool {
    headers.get(header::UPGRADE).and_then(|v| v.to_str().ok()).is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
}

pub async fn handle(state: ProxyState, req: Request) -> Response {
    let (mut parts, _body) = req.into_parts();
    let path = parts.uri.path().to_owned();
    let path_and_query = parts.uri.path_and_query().map_or("/", |p| p.as_str()).to_owned();
    let client_headers = parts.headers.clone();
    let upgrade = match WebSocketUpgrade::from_request_parts(&mut parts, &()).await {
        Ok(u) => u.max_message_size(MAX_WS_MESSAGE).max_frame_size(MAX_WS_MESSAGE),
        Err(rejection) => return rejection.into_response(),
    };
    let upstream_req = match upstream_request(&state, &path_and_query, &client_headers) {
        Ok(r) => r,
        Err(err) => {
            tracing::warn!(%path, error = %err, "bad ws request");
            return (StatusCode::BAD_REQUEST, "bad websocket request").into_response();
        }
    };
    let config = WebSocketConfig::default().max_message_size(Some(MAX_WS_MESSAGE)).max_frame_size(Some(MAX_WS_MESSAGE));
    match tokio_tungstenite::connect_async_with_config(upstream_req, Some(config), true).await {
        Ok((upstream, _)) => {
            tracing::info!(%path, "ws open");
            let handlers = state.handlers.clone();
            let observer = state.usage.as_ref().map(|u| u.connection());
            let shutdown = state.shutdown.clone();
            upgrade.on_upgrade(move |client| async move {
                bridge(client, upstream, handlers, observer, shutdown).await;
                tracing::info!(%path, "ws closed");
            })
        }
        Err(tungstenite::Error::Http(resp)) => {
            tracing::info!(%path, status = resp.status().as_u16(), "sidecar refused ws upgrade");
            let (mut p, body) = resp.into_parts();
            strip_hop_by_hop(&mut p.headers);
            let mut out = Response::new(Body::from(body.unwrap_or_default()));
            *out.status_mut() = StatusCode::from_u16(p.status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
            for (k, v) in &p.headers {
                if k != header::CONTENT_LENGTH {
                    out.headers_mut().append(k.clone(), v.clone());
                }
            }
            out
        }
        Err(err) => {
            tracing::warn!(%path, error = %err, "sidecar ws connect failed");
            (StatusCode::BAD_GATEWAY, "orbit-proxy: sidecar unavailable").into_response()
        }
    }
}

/// The upgrade request to the sidecar: the client's headers, a fresh handshake key.
/// tungstenite writes the handshake headers itself, so they must not appear twice.
fn upstream_request(state: &ProxyState, path_and_query: &str, client: &HeaderMap) -> anyhow::Result<tungstenite::http::Request<()>> {
    let mut b = tungstenite::http::Request::builder().uri(state.upstream.ws_url(path_and_query)).method("GET");
    let mut client = client.clone();
    if let Some(port) = state.upstream.port() {
        strip_foreign_session_cookies(&mut client, port);
    }
    for (name, value) in &client {
        let n = name.as_str();
        let own = n.starts_with("sec-websocket-") && n != "sec-websocket-protocol";
        if own || matches!(n, "host" | "connection" | "upgrade" | "content-length" | "keep-alive" | "te" | "trailer" | "transfer-encoding") {
            continue;
        }
        b = b.header(name.as_str(), value.as_bytes());
    }
    // Host stays what the client sent (the proxy address). The sidecar compares it to Origin.
    let host = client.get(header::HOST).map_or_else(|| state.upstream.authority().as_bytes(), |h| h.as_bytes());
    Ok(b.header("Host", host)
        .header("Connection", "Upgrade")
        .header("Upgrade", "websocket")
        .header("Sec-WebSocket-Version", "13")
        .header("Sec-WebSocket-Key", tungstenite::handshake::client::generate_key())
        .body(())?)
}

async fn bridge(
    client: WebSocket,
    upstream: Upstream,
    handlers: std::sync::Arc<handler::Handlers>,
    observer: Option<ConnObserver>,
    shutdown: Option<tokio::sync::watch::Receiver<bool>>,
) {
    let (mut client_tx, mut client_rx) = client.split();
    let (mut up_tx, mut up_rx) = upstream.split();
    let (out, mut out_rx) = mpsc::channel::<Message>(CLIENT_QUEUE);
    let down_out = out.clone();
    let shutdown_out = out.clone();

    // The only writer of the client socket: upstream frames and local replies share it, so order holds.
    let writer = async move {
        while let Some(msg) = out_rx.recv().await {
            let is_close = matches!(msg, Message::Close(_));
            if client_tx.send(msg).await.is_err() || is_close {
                break;
            }
        }
        let _ = client_tx.close().await;
    };

    // upstream -> client
    let down = async move {
        loop {
            let msg = match up_rx.next().await {
                Some(Ok(m)) => m,
                Some(Err(err)) => {
                    tracing::debug!(error = %err, "upstream ws error");
                    let _ = down_out.send(close_msg(1011, "upstream error")).await;
                    return;
                }
                None => {
                    let _ = down_out.send(close_msg(1011, "upstream closed")).await;
                    return;
                }
            };
            // Usage counting looks at the frame and never holds it: a reference clone and a `try_send` (ADR-030).
            if let (Some(observer), UMessage::Text(text)) = (&observer, &msg) {
                observer.offer(text);
            }
            let Some(msg) = to_client(msg) else { continue };
            let is_close = matches!(msg, Message::Close(_));
            if down_out.send(msg).await.is_err() || is_close {
                return;
            }
        }
    };

    // client -> upstream
    let up = async move {
        loop {
            let msg = match client_rx.next().await {
                Some(Ok(m)) => m,
                Some(Err(err)) => {
                    tracing::debug!(error = %err, "client ws error");
                    let _ = up_tx.send(UMessage::Close(Some(UCloseFrame { code: CloseCode::Away, reason: "client error".into() }))).await;
                    return;
                }
                None => {
                    let _ = up_tx.send(UMessage::Close(Some(UCloseFrame { code: CloseCode::Away, reason: "client gone".into() }))).await;
                    return;
                }
            };
            if let Message::Text(text) = &msg
                && let Some(reply) = handler::try_claim(&handlers, text.as_str())
            {
                if out.send(Message::Text(reply.into())).await.is_err() {
                    return;
                }
                continue;
            }
            let is_close = matches!(msg, Message::Close(_));
            let Some(msg) = to_upstream(msg) else { continue };
            if up_tx.send(msg).await.is_err() || is_close {
                return;
            }
        }
    };

    let both = async move {
        let mut shutdown_rx = shutdown;
        let mut on_shutdown = std::pin::pin!(async move {
            let Some(ref mut rx) = shutdown_rx else {
                return std::future::pending::<()>().await;
            };
            while !*rx.borrow_and_update() {
                if rx.changed().await.is_err() {
                    return std::future::pending::<()>().await;
                }
            }
        });
        tokio::pin!(up, down);
        tokio::select! {
            () = &mut up => { let _ = timeout(CLOSE_GRACE, &mut down).await; }
            () = &mut down => { let _ = timeout(CLOSE_GRACE, &mut up).await; }
            () = &mut on_shutdown => {
                let _ = shutdown_out.send(close_msg(1001, "server shutting down")).await;
            }
        }
    };
    tokio::join!(writer, both);
}

fn close_msg(code: u16, reason: &'static str) -> Message {
    Message::Close(Some(CloseFrame { code, reason: Utf8Bytes::from_static(reason) }))
}

fn to_client(msg: UMessage) -> Option<Message> {
    Some(match msg {
        UMessage::Text(t) => Message::Text(Utf8Bytes::from(t.as_str())),
        UMessage::Binary(b) => Message::Binary(b),
        UMessage::Close(c) => Message::Close(c.map(|f| CloseFrame { code: u16::from(f.code), reason: Utf8Bytes::from(f.reason.as_str()) })),
        UMessage::Ping(_) | UMessage::Pong(_) | UMessage::Frame(_) => return None,
    })
}

fn to_upstream(msg: Message) -> Option<UMessage> {
    Some(match msg {
        Message::Text(t) => UMessage::Text(t.as_str().into()),
        Message::Binary(b) => UMessage::Binary(b),
        Message::Close(c) => UMessage::Close(c.map(|f| UCloseFrame { code: CloseCode::from(f.code), reason: f.reason.as_str().into() })),
        Message::Ping(_) | Message::Pong(_) => return None,
    })
}
