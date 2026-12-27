//! The web channel (ADR-037): `GET /__orbit/computer`, a WebSocket for the Orbit window. The page can observe cards and halt, but cannot approve.
//! - Auth: the session cookie (checked with the sidecar) and an `Origin` that is present and equal to the page's own origin.
//! - One page. A newer connection replaces the older one (closed with 4000). A lost or replaced page means `NoAnswer` for its open
//!   cards and a halt of the session.
//! - Limits: a frame has at most 4 KiB, 40 messages per 10 s.
//! - hub -> page: `status`, `card`, `card_closed`, `step`, `halted`, `error`. page -> hub: `halt`. See `core/API.md`.
use super::hub::ComputerHub;
use crate::{native::Limiter, state::ProxyState};
use axum::{
    extract::{
        State,
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use std::time::Instant;

pub const COMPUTER_PATH: &str = "/__orbit/computer";
pub const MAX_FRAME: usize = 4 * 1024;
const CLOSE_REPLACED: u16 = 4000;

/// A message from the page. Unknown fields are refused.
#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum PageMessage {
    Halt,
}

pub fn parse_message(text: &str) -> Result<PageMessage, &'static str> {
    if text.len() > MAX_FRAME {
        return Err("frame_too_large");
    }
    serde_json::from_str(text).map_err(|_| "bad_message")
}

/// The page's own origin, and it must be there. A page that sends no `Origin` is not a browser tab of Orbit.
fn strict_origin(headers: &HeaderMap) -> bool {
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok());
    let origin = headers.get(header::ORIGIN).and_then(|o| o.to_str().ok());
    matches!((origin, host), (Some(o), Some(h)) if o == format!("http://{h}"))
}

pub async fn handle(State(state): State<ProxyState>, headers: HeaderMap, upgrade: WebSocketUpgrade) -> Response {
    if !strict_origin(&headers) {
        return (StatusCode::FORBIDDEN, "orbit: cross-origin computer channel refused").into_response();
    }
    match crate::native::session_ok(&state, &headers).await {
        Ok(true) => {}
        Ok(false) => return (StatusCode::UNAUTHORIZED, "orbit: sign in first").into_response(),
        Err(status) => return (status, "orbit: sidecar unavailable").into_response(),
    }
    let hub = state.computer.clone();
    upgrade.max_message_size(MAX_FRAME).max_frame_size(MAX_FRAME).on_upgrade(move |socket| session(hub, socket))
}

async fn session(hub: ComputerHub, socket: WebSocket) {
    let (id, mut frames) = hub.register_client().await;
    let (mut tx, mut rx) = socket.split();
    let mut limiter = Limiter::default();
    loop {
        tokio::select! {
            out = frames.recv() => match out {
                Some(text) => {
                    if tx.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                None => {
                    let _ = tx.send(Message::Close(Some(CloseFrame { code: CLOSE_REPLACED, reason: "replaced".into() }))).await;
                    break;
                }
            },
            incoming = rx.next() => match incoming {
                Some(Ok(Message::Text(text))) => page_message(&hub, id, text.as_str(), &mut limiter).await,
                Some(Ok(Message::Binary(_))) => hub.send_error(id, "bad_message"),
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
            },
        }
    }
    hub.unregister_client(id).await;
}

/// One text frame from page `id`: check it, limit it, act on it. A refusal comes back as an `error` frame.
pub async fn page_message(hub: &ComputerHub, id: u64, text: &str, limiter: &mut Limiter) {
    let message = match parse_message(text) {
        Ok(m) => m,
        Err(code) => return hub.send_error(id, code),
    };
    if !limiter.allow(false, Instant::now()) {
        return hub.send_error(id, "rate_limited");
    }
    match message {
        PageMessage::Halt => {
            let _ = hub.halt(None, "owner").await;
        }
    }
}
