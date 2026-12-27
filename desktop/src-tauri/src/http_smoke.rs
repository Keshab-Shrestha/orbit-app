use anyhow::{Context, bail, ensure};
use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http_body_util::{BodyExt, Full};
use hyper_util::{client::legacy::Client, rt::TokioExecutor};
use std::time::Duration;
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest, http::HeaderValue};

struct Reply {
    status: u16,
    headers: hyper::HeaderMap,
    body: Bytes,
}

async fn request(
    method: &str,
    url: &str,
    cookie: Option<&str>,
    origin: Option<&str>,
) -> anyhow::Result<Reply> {
    let client: Client<_, Full<Bytes>> = Client::builder(TokioExecutor::new()).build_http();
    let mut req = hyper::Request::builder().method(method).uri(url);
    if let Some(c) = cookie {
        req = req.header("cookie", c);
    }
    if let Some(o) = origin {
        req = req.header("origin", o);
    }
    let resp = tokio::time::timeout(
        Duration::from_secs(20),
        client.request(req.body(Full::new(Bytes::new()))?),
    )
    .await
    .context("request timed out")??;
    let (parts, body) = resp.into_parts();
    Ok(Reply {
        status: parts.status.as_u16(),
        headers: parts.headers,
        body: body.collect().await?.to_bytes(),
    })
}

pub async fn check(proxy: &orbit_proxy::Handle) -> anyhow::Result<String> {
    let base = proxy.url();
    let root = request("GET", &format!("{base}/"), None, None).await?;
    ensure!(
        root.status == 200 && String::from_utf8_lossy(&root.body).contains("<div id=\"root\""),
        "GET / is not the web app (status {})",
        root.status
    );

    let desc = request(
        "GET",
        &format!("{base}/.well-known/orbit/environment"),
        None,
        None,
    )
    .await?;
    let desc: serde_json::Value =
        serde_json::from_slice(&desc.body).context("descriptor is not JSON")?;
    ensure!(
        desc["environmentId"].is_string() && desc["orchestrationProtocolVersion"] == 2,
        "descriptor: {desc}"
    );

    // Entry URL: one use. The reply is a redirect to / with the session cookie.
    let entry = proxy.enter_url()?.context("missing launch credential")?;
    let enter = request("GET", &entry, None, None).await?;
    ensure!(
        enter.status == 303 && enter.headers.get("location").is_some_and(|l| l == "/"),
        "entry URL answered {}",
        enter.status
    );
    let cookie = enter
        .headers
        .get_all("set-cookie")
        .iter()
        .filter_map(|c| c.to_str().ok()?.split(';').next().map(str::to_owned))
        .collect::<Vec<_>>()
        .join("; ");
    ensure!(!cookie.is_empty(), "entry URL set no cookie");
    let again = request("GET", &entry, None, None).await?;
    ensure!(
        again.status == 403,
        "entry URL worked twice ({})",
        again.status
    );

    let session = request(
        "GET",
        &format!("{base}/api/auth/session"),
        Some(&cookie),
        None,
    )
    .await?;
    let session: serde_json::Value =
        serde_json::from_slice(&session.body).context("session is not JSON")?;
    ensure!(
        session["authenticated"] == true,
        "not signed in after the entry URL: {session}"
    );
    let anon = request("GET", &format!("{base}/api/auth/session"), None, None).await?;
    let anon: serde_json::Value =
        serde_json::from_slice(&anon.body).context("session is not JSON")?;
    ensure!(
        anon["authenticated"] == false,
        "a request without the cookie is signed in"
    );

    let ticket = request(
        "POST",
        &format!("{base}/api/auth/websocket-ticket"),
        Some(&cookie),
        Some(&base),
    )
    .await?;
    ensure!(ticket.status == 200, "websocket ticket: {}", ticket.status);
    let ticket: serde_json::Value = serde_json::from_slice(&ticket.body)?;
    let value = ticket["ticket"]
        .as_str()
        .or_else(|| ticket["value"].as_str())
        .context("no ticket value")?;
    let ws_url = format!(
        "ws://127.0.0.1:{}/ws?orchestrationProtocol=2&wsTicket={}",
        proxy.port(),
        value
    );
    let mut ws_req = ws_url.into_client_request()?;
    ws_req
        .headers_mut()
        .insert("cookie", HeaderValue::from_str(&cookie)?);
    ws_req
        .headers_mut()
        .insert("origin", HeaderValue::from_str(&base)?);
    let (mut ws, _) = tokio::time::timeout(
        Duration::from_secs(10),
        tokio_tungstenite::connect_async(ws_req),
    )
    .await
    .context("ws connect timed out")??;
    ws.send(Message::text(
        r#"{"_tag":"Request","id":"1","tag":"server.getConfig","payload":{},"headers":[]}"#,
    ))
    .await?;
    let exit = tokio::time::timeout(Duration::from_secs(20), async {
        while let Some(msg) = ws.next().await {
            let Message::Text(text) = msg? else { continue };
            let v: serde_json::Value = serde_json::from_str(&text)?;
            for frame in v.as_array().cloned().unwrap_or_else(|| vec![v]) {
                if frame["_tag"] == "Exit" && frame["requestId"] == "1" {
                    return Ok::<_, anyhow::Error>(
                        frame["exit"]["_tag"].as_str().map(str::to_owned),
                    );
                }
            }
        }
        bail!("websocket closed before server.getConfig answered")
    })
    .await
    .context("server.getConfig timed out")??;
    ensure!(
        exit.as_deref() == Some("Success"),
        "server.getConfig exit: {exit:?}"
    );
    let _ = ws.close(None).await;
    Ok(cookie)
}

pub async fn check_agents(proxy: &orbit_proxy::Handle, cookie: &str) -> anyhow::Result<()> {
    let url = format!("{}/orbit/api/agents", proxy.url());
    ensure!(
        request("GET", &url, None, None).await?.status == 401,
        "unprotected agent list"
    );
    let agents = request("GET", &url, Some(cookie), None).await?;
    ensure!(
        agents.status == 200
            && serde_json::from_slice::<serde_json::Value>(&agents.body)?["items"].is_array(),
        "agent store is unavailable"
    );
    Ok(())
}
