//! `ORBIT_HEADLESS_SMOKE=1`: run the launch sequence and check it over HTTP, with no window.
//! Checks (through the proxy): GET /, the environment descriptor, the one-time entry URL (cookie, no pairing screen),
//! the session, and `server.getConfig` over the WebSocket. Prints `SMOKE OK <proxy url>` and returns Ok.
use crate::launch::Stack;
use anyhow::{Context, ensure};
use futures_util::{SinkExt, StreamExt};
use std::time::Duration;
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest, http::HeaderValue};

pub async fn run(stack: &Stack) -> anyhow::Result<()> {
    let base = stack.url();

    let cookie = crate::http_smoke::check(&stack.proxy).await?;
    crate::http_smoke::check_agents(&stack.proxy, &cookie).await?;
    let snapshot=crate::plugin_scan::send(stack.plugin_channel.clone(),"activity","all").await
        .map_err(|_|anyhow::anyhow!("Mac plugin service unavailable"))?;
    let activity:serde_json::Value=serde_json::from_str(&snapshot)?;
    ensure!(activity["calls"].is_array() && activity["paused"].is_boolean() && activity["blocks"].is_array(),"Missing plugin controls");

    let list = crate::plugin_scan::send(
        stack.plugin_channel.clone(), "chat", r#"["fixture","thread","list",""]"#,
    ).await.map_err(|_| anyhow::anyhow!("Chat plugin service unavailable"))?;
    let plugins: serde_json::Value = serde_json::from_str(&list)?;
    ensure!(plugins.as_array().is_some_and(|rows| rows.iter().all(|p|
        p["selected"] == false && p.get("source").is_none())), "Unexpected chat plugin access");

    native_bridge(stack, &cookie, &base).await
}

/// `/__orbit/native`: 401 without the session; with it, a `status` frame. When `ORBIT_KEYS_BIN` names a fake helper,
/// the status becomes `native:true` and an insert makes a round trip.
async fn native_bridge(stack: &Stack, cookie: &str, base: &str) -> anyhow::Result<()> {
    let url = format!("ws://127.0.0.1:{}/__orbit/native", stack.proxy.port());
    let anon = tokio_tungstenite::connect_async(url.clone().into_client_request()?).await;
    ensure!(matches!(&anon, Err(tokio_tungstenite::tungstenite::Error::Http(r)) if r.status() == 401), "native bridge without a session was not refused with 401");
    let mut req = url.into_client_request()?;
    req.headers_mut().insert("cookie", HeaderValue::from_str(cookie)?);
    req.headers_mut().insert("origin", HeaderValue::from_str(base)?);
    let (mut ws, _) = tokio::time::timeout(Duration::from_secs(10), tokio_tungstenite::connect_async(req)).await.context("native connect timed out")??;
    let want_native = std::env::var_os("ORBIT_KEYS_BIN").is_some_and(|v| !v.is_empty());
    let next_frame = async |ws: &mut tokio_tungstenite::WebSocketStream<_>| -> anyhow::Result<serde_json::Value> {
        loop {
            let msg = tokio::time::timeout(Duration::from_secs(10), ws.next()).await.context("native frame timed out")?.context("native socket closed")??;
            if let Message::Text(t) = msg {
                return Ok(serde_json::from_str(&t)?);
            }
        }
    };
    let first = next_frame(&mut ws).await?;
    ensure!(first["type"] == "status", "first native frame is not a status: {first}");
    if !want_native {
        ensure!(first["native"] == false, "native is true with no helper: {first}");
        return Ok(());
    }
    let mut status = first;
    while status["native"] != true {
        status = next_frame(&mut ws).await?;
        ensure!(status["type"] == "status", "unexpected native frame {status}");
    }
    ws.send(Message::text(r#"{"type":"insert","id":"smoke-1","text":"smoke"}"#)).await?;
    loop {
        let f = next_frame(&mut ws).await?;
        if f["type"] == "inserted" {
            ensure!(f["id"] == "smoke-1" && f["ok"] == true, "insert round trip: {f}");
            break;
        }
    }
    let _ = ws.close(None).await;
    Ok(())
}
