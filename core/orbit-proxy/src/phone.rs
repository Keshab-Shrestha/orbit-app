//! Opt-in, independent Safari and companion access. The desktop listener stays on loopback.
//! A separate foreground Serve process owns only this route. Never use Funnel.
use crate::{enter, state::ProxyState};
use axum::{
    body::{Body, to_bytes},
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    path::PathBuf,
    process::Stdio,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{
    net::TcpListener,
    process::Command,
    sync::{Mutex, watch},
};

const TS: &str = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const PORT: u16 = 8443;
const COOKIE: &str = "__Host-orbit-phone";
const TTL: Duration = Duration::from_secs(180);
const BOARD: &str = "/__orbit/supervise";
const TASKS: &str = "/api/rag/companion";
#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Role {
    #[default]
    View,
    Supervise,
    Execute,
}
const PAIR: &str = "/__orbit/iphone";
#[derive(Clone)]
pub(crate) struct Phone(Arc<Manager>, Arc<Manager>);
struct Manager {
    port: u16,
    file: PathBuf,
    local: String,
    proxy: ProxyState,
    active: Mutex<Option<Active>>,
    closing: watch::Sender<bool>,
    awake: Mutex<Option<(tokio::process::Child, Instant)>>,
}
struct Active {
    gate: Gate,
    stop: watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Active {
    fn drop(&mut self) {
        self.stop.send_replace(true);
        self.task.abort();
    }
}
#[derive(Clone, Serialize, Deserialize)]
struct Device {
    node: String,
    digest: String,
    #[serde(default = "legacy_access")]
    role: Role,
}
fn legacy_access() -> Role {
    Role::Execute
}
struct Access {
    invite: Option<(String, Instant, Role)>,
    device: Option<Device>,
    session: Option<HeaderValue>,
    seen: Option<Instant>,
}
#[derive(Clone)]
struct Gate {
    host: String,
    local: String,
    file: PathBuf,
    peers: Vec<(String, String)>,
    access: Arc<Mutex<Access>>,
    proxy: ProxyState,
    stopped: watch::Receiver<bool>,
}
fn digest(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
fn ts() -> Command {
    let mut c = Command::new(TS);
    c.kill_on_drop(true).stdin(Stdio::null());
    c
}
async fn inspect(args: &[&str]) -> anyhow::Result<Value> {
    let out = tokio::time::timeout(Duration::from_secs(6), ts().args(args).output()).await??;
    anyhow::ensure!(out.status.success(), "Tailscale unavailable");
    Ok(serde_json::from_slice(&out.stdout)?)
}
fn peers(status: &Value) -> Vec<(String, String)> {
    let Some(user) = status["Self"]["UserID"].as_u64() else {
        return vec![];
    };
    let mut peers = Vec::new();
    for p in status["Peer"].as_object().into_iter().flat_map(|m| m.values()) {
        if p["OS"] != "iOS" || p["UserID"].as_u64() != Some(user) {
            continue;
        }
        if let (Some(id), Some(ips)) = (p["ID"].as_str(), p["TailscaleIPs"].as_array()) {
            for ip in ips.iter().filter_map(Value::as_str) {
                peers.push((ip.to_owned(), id.to_owned()));
            }
        }
    }
    peers
}
impl Phone {
    // Tauri can exit while websocket handlers still hold the router. Release
    // the foreground Serve route explicitly, leaving the paired device intact.
    pub(crate) async fn shutdown(&self) {
        for manager in [&self.0, &self.1] {
            manager.closing.send_replace(true);
            manager.awake.lock().await.take();
            if let Some(mut active) = manager.active.lock().await.take() {
                active.stop.send_replace(true);
                let _ = (&mut active.task).await;
            }
        }
    }

    pub fn new(dir: PathBuf, port: u16, proxy: ProxyState) -> Self {
        let make = |file: &str, service| {
            Arc::new(Manager {
                port: service,
                file: dir.join(file),
                local: format!("127.0.0.1:{port}"),
                proxy: proxy.clone(),
                active: Mutex::new(None),
                awake: Mutex::new(None),
                closing: watch::channel(false).0,
            })
        };
        let phone = Self(make("iphone-device.json", PORT), make("iphone-companion.json", 10000));
        for manager in [&phone.0, &phone.1] {
            let weak = Arc::downgrade(manager);
            let mut close = manager.closing.subscribe();
            tokio::spawn(async move {
                let mut delay = 10;
                loop {
                    let Some(owner) = weak.upgrade() else { break };
                    if *close.borrow() {
                        break;
                    }
                    if owner.file.exists() {
                        let mut active = owner.active.lock().await;
                        if active.as_ref().is_some_and(|a| a.task.is_finished()) {
                            *active = None;
                        }
                        if active.is_none() && owner.file.exists() {
                            *active = owner.start().await.ok();
                            delay = if active.is_some() { 10 } else { (delay * 2).min(120) };
                        }
                    }
                    drop(owner);
                    tokio::select! {
                        _ = close.changed() => break,
                        _ = tokio::time::sleep(Duration::from_secs(delay)) => {}
                    }
                }
            });
        }
        phone
    }
}
fn configs(serve: &Value) -> impl Iterator<Item = &Value> {
    std::iter::once(serve).chain(serve["Foreground"].as_object().into_iter().flat_map(|m| m.values()))
}
fn route_free(serve: &Value, host: &str) -> bool {
    configs(serve).all(|c| {
        c["TCP"][host.rsplit_once(':').map_or("", |(_, port)| port)].is_null() && c["AllowFunnel"][host] != true
    })
}
fn owns_route(serve: &Value, host: &str, target: &str) -> bool {
    configs(serve).any(|c| {
        c["Web"][host]["Handlers"]["/"]["Proxy"] == target
            && c["TCP"][host.rsplit_once(':').map_or("", |(_, port)| port)]["HTTPS"] == true
    }) && configs(serve).all(|c| c["AllowFunnel"][host] != true)
}
fn restore(file: &std::path::Path) -> anyhow::Result<Option<Device>> {
    match std::fs::read(file) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}
impl Manager {
    async fn start(&self) -> anyhow::Result<Active> {
        let mut closing = self.closing.subscribe();
        tokio::select! {
            biased;
            _ = closing.wait_for(|closed| *closed) => anyhow::bail!("proxy shutting down"),
            result = self.start_route() => result,
        }
    }

    async fn start_route(&self) -> anyhow::Result<Active> {
        let status = inspect(&["status", "--json"]).await?;
        anyhow::ensure!(status["BackendState"] == "Running", "offline");
        let dns = status["Self"]["DNSName"].as_str().unwrap_or("").trim_end_matches('.');
        anyhow::ensure!(
            dns.ends_with(".ts.net") && dns.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-'),
            "no DNS"
        );
        let host = format!("{dns}:{}", self.port);
        let peers = peers(&status);
        anyhow::ensure!(!peers.is_empty(), "no iOS peer");
        let existing = inspect(&["serve", "status", "--json"]).await?;
        anyhow::ensure!(route_free(&existing, &host), "occupied");
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let target = format!("http://{}", listener.local_addr()?);
        let (stop, stopped) = watch::channel(false);
        let device = restore(&self.file)?;
        let gate = Gate {
            host,
            local: self.local.clone(),
            file: self.file.clone(),
            peers,
            access: Arc::new(Mutex::new(Access {
                invite: None,
                device,
                session: None,
                seen: None,
            })),
            proxy: self.proxy.clone(),
            stopped: stopped.clone(),
        };
        let mut remote = self.proxy.clone();
        remote.enter = None;
        remote.shutdown = Some(stopped);
        let app = crate::router(remote).layer(middleware::from_fn_with_state(gate.clone(), authorize));
        let mut child = ts()
            .args(["serve", &format!("--https={}", self.port), "--yes", &target])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        let mut ready = false;
        for _ in 0..15 {
            tokio::time::sleep(Duration::from_millis(200)).await;
            anyhow::ensure!(child.try_wait()?.is_none(), "Serve failed");
            let serve = inspect(&["serve", "status", "--json"]).await?;
            if owns_route(&serve, &gate.host, &target) {
                ready = true;
                break;
            }
        }
        anyhow::ensure!(ready, "Serve not ready");
        let monitor = gate.access.clone();
        let network = gate.host.clone();
        let closed = stop.clone();
        let mut shutdown = stop.subscribe();
        let task = tokio::spawn(async move {
            tokio::select! {
                _=child.wait()=>{},
                _=shutdown.changed()=>{},
                _=async {
                    loop {
                        tokio::time::sleep(Duration::from_secs(5)).await;
                        let access=monitor.lock().await;
                        if let Some(device)=access.device.as_ref(){
                            let node=device.node.clone();
                            drop(access);
                            tokio::time::sleep(Duration::from_secs(40)).await;
                            let Ok(status)=inspect(&["status","--json"]).await else {break};
                            if status["BackendState"]!="Running" || !self::peers(&status).iter().any(|(_,id)|id==&node){break}
                            let Ok(serve)=inspect(&["serve","status","--json"]).await else {break};
                            if !owns_route(&serve,&network,&target){break}
                            continue
                        }
                        if access.invite.as_ref().is_none_or(|(_,at,_)|at.elapsed()>=TTL){break}
                    }
                }=>{},
                _=axum::serve(listener,app)=>{},
            }
            closed.send_replace(true);
            let _ = child.kill().await;
        });
        Ok(Active { gate, stop, task })
    }
}

fn local(state: &ProxyState, headers: &HeaderMap) -> Option<Arc<Manager>> {
    let p = state.phone.as_ref()?;
    if headers.get(header::HOST)?.to_str().ok()? != p.0.local {
        return None;
    }
    match headers.get("x-orbit-client") {
        None => Some(p.0.clone()),
        Some(value) if value == "companion" => Some(p.1.clone()),
        _ => None,
    }
}
pub async fn status(State(state): State<ProxyState>, headers: HeaderMap) -> Response {
    let Some(phone) = local(&state, &headers) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let awake = {
        let mut hold = phone.awake.lock().await;
        hold.as_mut()
            .and_then(|(child, start)| {
                (child.try_wait().ok()?.is_none()).then(|| 1800u64.saturating_sub(start.elapsed().as_secs()))
            })
            .unwrap_or_default()
    };
    let mut active = phone.active.lock().await;
    if let Some(a) = active.as_ref() {
        let access = a.gate.access.lock().await;
        let pending = access.invite.as_ref().is_some_and(|(_, t, _)| t.elapsed() < TTL);
        if !a.task.is_finished() && (pending || access.device.is_some()) {
            return crate::api::json(StatusCode::OK, &json!({"awake":awake,"role":access.device.as_ref().map(|d|d.role).or_else(||access.invite.as_ref().map(|v|v.2)),"paired":access.device.is_some(),"pending":pending,"online":true,"url":format!("https://{}/",a.gate.host),"recent":access.seen.is_some_and(|t|t.elapsed()<Duration::from_secs(60))})).into_response();
        }
        drop(access);
        *active = None;
    }
    crate::api::json(
        StatusCode::OK,
        &json!({"paired":phone.file.exists(),"online":false,"awake":awake,"role":restore(&phone.file).ok().flatten().map(|d|d.role)}),
    )
    .into_response()
}
#[derive(Deserialize)]
struct Action {
    action: String,
    #[serde(default)]
    role: Role,
}
pub async fn manage(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Response {
    let Some(phone) = local(&state, &headers) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(Action { action, role }) = crate::api::read_json(&headers, body).await else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let mut active = phone.active.lock().await;
    if action == "awake" || action == "release" {
        let mut hold = phone.awake.lock().await;
        if action == "release" {
            hold.take();
        } else if phone.file.exists() {
            let Ok(child) = Command::new("/usr/bin/caffeinate")
                .args(["-i", "-t", "1800"])
                .kill_on_drop(true)
                .spawn()
            else {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            };
            *hold = Some((child, Instant::now()));
        } else {
            return StatusCode::CONFLICT.into_response();
        }
        return crate::api::json(StatusCode::OK, &json!({"held":hold.is_some()})).into_response();
    }
    if action == "disconnect" {
        phone.awake.lock().await.take();
        if let Some(a) = active.take() {
            let mut access = a.gate.access.lock().await;
            access.device = None;
            access.invite = None;
        }
        if let Err(e) = std::fs::remove_file(&phone.file)
            && e.kind() != std::io::ErrorKind::NotFound
        {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
        return crate::api::json(StatusCode::OK, &json!({"paired":false})).into_response();
    }
    if !matches!(action.as_str(), "pair" | "retry") {
        return StatusCode::BAD_REQUEST.into_response();
    }
    if active.as_ref().is_some_and(|a| a.task.is_finished()) {
        *active = None
    }
    if active.is_none() {
        let Ok(a) = phone.start().await else {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        };
        *active = Some(a);
    }
    let Some(a) = active.as_ref() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let mut access = a.gate.access.lock().await;
    if action == "retry" && access.device.is_none() {
        return StatusCode::CONFLICT.into_response();
    }
    if access.device.is_some() {
        return crate::api::json(StatusCode::OK, &json!({"paired":true})).into_response();
    }
    let Ok(token) = enter::random_hex() else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    access.invite = Some((digest(&token), Instant::now(), role));
    crate::api::json(
        StatusCode::OK,
        &json!({"invite":format!("https://{}{PAIR}#{token}",a.gate.host)}),
    )
    .into_response()
}

fn allowed_source<'a>(gate: &'a Gate, req: &Request) -> Option<&'a str> {
    let h = req.headers();
    if h.get(header::HOST)?.to_str().ok()? != gate.host
        || h.get("x-forwarded-proto")? != "https"
        || h.get("tailscale-user-login")?.is_empty()
    {
        return None;
    }
    let ip = h.get("x-forwarded-for")?.to_str().ok()?;
    let (_, node) = gate.peers.iter().find(|(addr, _)| addr == ip)?;
    match h.get(header::ORIGIN) {
        Some(origin) if origin.to_str().ok()? == format!("https://{}", gate.host) => {}
        None if req.method() == Method::GET && !crate::ws::is_upgrade(h) => {}
        _ => return None,
    }
    if h.get("sec-fetch-site")
        .is_some_and(|s| s != "same-origin" && s != "none")
    {
        return None;
    }
    Some(node)
}

fn persist(file: &std::path::Path, device: &Device) -> anyhow::Result<()> {
    use std::io::Write;
    let tmp = file.with_extension(enter::random_hex_n::<8>()?);
    let mut f = orbit_store::private_fs::file()
        .write(true)
        .create_new(true)
        .open(&tmp)?;
    f.write_all(&serde_json::to_vec(device)?)?;
    f.sync_all()?;
    std::fs::rename(tmp, file)?;
    Ok(())
}

async fn exchange(gate: &Gate, node: &str, req: Request) -> Response {
    if req.method() == Method::GET {
        return ([(header::CACHE_CONTROL,"no-store"),(header::REFERRER_POLICY,"no-referrer"),(header::CONTENT_SECURITY_POLICY,"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'")],Html(include_str!("iphone.html"))).into_response();
    }
    if req.method() != Method::POST
        || req
            .headers()
            .get(header::CONTENT_TYPE)
            .is_none_or(|v| v != "text/plain")
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(body) = to_bytes(req.into_body(), 64).await else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let Ok(value) = std::str::from_utf8(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let mut access = gate.access.lock().await;
    if *gate.stopped.borrow()
        || !access.invite.as_ref().is_some_and(|(d, t, _)| {
            t.elapsed() < TTL && enter::constant_time_eq(d.as_bytes(), digest(value).as_bytes())
        })
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(secret) = enter::random_hex() else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let device = Device {
        node: node.into(),
        digest: digest(&secret),
        role: access.invite.as_ref().unwrap().2,
    };
    if persist(&gate.file, &device).is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    access.invite = None;
    access.device = Some(device);
    (
        [(
            header::SET_COOKIE,
            format!("{COOKIE}={secret}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000"),
        )],
        StatusCode::NO_CONTENT,
    )
        .into_response()
}

// The sidecar cookie never goes to Safari. Renew it for this gateway after
// a Mac restart, using the same internal exchange as the desktop window.
async fn sign_in(gate: &Gate) -> Option<HeaderValue> {
    let nonce = gate.proxy.enter.as_ref()?.mint().ok()?;
    let url: Uri = format!("{}?n={nonce}", enter::ENTER_PATH).parse().ok()?;
    let mut h = HeaderMap::new();
    h.insert(header::HOST, gate.local.parse().ok()?);
    let resp = enter::handle(State(gate.proxy.clone()), url, h).await;
    let cookie = resp
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|h| h.to_str().ok()?.split(';').next())
        .find(|s| s.starts_with("orbit_session_"))?;
    cookie.parse().ok()
}
async fn authorize(State(gate): State<Gate>, mut req: Request, next: Next) -> Response {
    let Some(node) = allowed_source(&gate, &req) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    if *gate.stopped.borrow() {
        return StatusCode::FORBIDDEN.into_response();
    }
    // Safari can request icons without cookies, including on the pairing page.
    // Serve only embedded branding here. Never forward these requests upstream.
    if req.method() == Method::GET {
        let asset: Option<(&str, &'static [u8])> = match req.uri().path() {
            "/favicon.ico" => Some(("image/x-icon", include_bytes!("../../../web/public/favicon.ico"))),
            "/orbit-64.png" => Some(("image/png", include_bytes!("../../../web/public/orbit-64.png"))),
            "/apple-touch-icon.png" => {
                Some(("image/png", include_bytes!("../../../web/public/apple-touch-icon.png")))
            }
            "/orbit-192.png" => Some(("image/png", include_bytes!("../../../web/public/orbit-192.png"))),
            "/orbit-512.png" => Some(("image/png", include_bytes!("../../../web/public/orbit-512.png"))),
            "/orbit.webmanifest" => Some((
                "application/manifest+json",
                include_bytes!("../../../web/public/orbit.webmanifest"),
            )),
            _ => None,
        };
        if let Some((mime, data)) = asset {
            return (
                [
                    (header::CONTENT_TYPE, mime),
                    (header::CACHE_CONTROL, "private, max-age=86400"),
                ],
                data,
            )
                .into_response();
        }
    }
    if req.uri().path() == PAIR {
        return exchange(&gate, node, req).await;
    }
    if (req.uri().path().starts_with("/__orbit/") && req.uri().path() != BOARD)
        || req.uri().path().starts_with("/orbit/api/iphone")
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut access = gate.access.lock().await;
    let secret = req
        .headers()
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').find_map(|s| s.trim().strip_prefix("__Host-orbit-phone=")));
    if *gate.stopped.borrow()
        || !access.device.as_ref().is_some_and(|d| {
            d.node == node
                && secret.is_some_and(|s| enter::constant_time_eq(d.digest.as_bytes(), digest(s).as_bytes()))
        })
    {
        return (
            StatusCode::UNAUTHORIZED,
            "Open Connect iPhone in Orbit on your Mac and scan a new QR code.",
        )
            .into_response();
    }
    let device = access.device.as_ref().unwrap();
    let role = device.role;
    let pairing = digest(&device.digest)[..24].to_owned();
    let path = req.uri().path();
    access.seen = Some(Instant::now());
    if req.method() == Method::GET && (path == BOARD || (path == "/" && role != Role::Execute)) {
        return ([(header::CACHE_CONTROL,"private, no-store"),(header::REFERRER_POLICY,"no-referrer"),(header::CONTENT_SECURITY_POLICY,"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")],Html(include_str!("supervise.html"))).into_response();
    }
    let board_api = path == TASKS;
    if !board_api && role != Role::Execute {
        return StatusCode::FORBIDDEN.into_response();
    }
    if access.session.is_none() {
        access.session = sign_in(&gate).await
    }
    let Some(session) = access.session.clone() else {
        return StatusCode::BAD_GATEWAY.into_response();
    };
    drop(access);
    if board_api {
        if req.method() != Method::POST
            || req.uri().query().is_some()
            || crate::ws::is_upgrade(req.headers())
            || req
                .headers()
                .get(header::CONTENT_TYPE)
                .is_none_or(|s| s != "application/json")
        {
            return StatusCode::FORBIDDEN.into_response();
        }
        let Ok(raw) = to_bytes(std::mem::take(req.body_mut()), 16384).await else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        let Ok(mut input) = serde_json::from_slice::<Value>(&raw) else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        let allowed = match input["action"].as_str() {
            Some("snapshot") => true,
            Some("detail" | "pause" | "resume" | "stop") => role != Role::View,
            Some("expand" | "draft" | "briefing") => role == Role::Execute,
            _ => false,
        };
        if !allowed || *gate.stopped.borrow() {
            return StatusCode::FORBIDDEN.into_response();
        }
        if input["action"] != "snapshot" && input["pairing"].as_str() != Some(pairing.as_str()) {
            return StatusCode::FORBIDDEN.into_response();
        }
        input["role"] = json!(role);
        input["pairing"] = json!(pairing);
        input["machine"] = json!(gate.host.split('.').next().unwrap_or("Mac"));
        input["client"] = json!(if gate.host.ends_with(":10000") {
            "Companion"
        } else {
            "Safari"
        });
        let body = input.to_string();
        req.headers_mut().clear();
        req.headers_mut()
            .insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
        req.headers_mut().insert(header::CONTENT_LENGTH, body.len().into());
        req.headers_mut()
            .insert(header::ORIGIN, format!("http://{}", gate.local).parse().unwrap());
        *req.body_mut() = Body::from(body);
    }
    let h = req.headers_mut();
    h.insert(header::COOKIE, session);
    h.insert(header::HOST, gate.local.parse().unwrap());
    if h.contains_key(header::ORIGIN) {
        h.insert(header::ORIGIN, format!("http://{}", gate.local).parse().unwrap());
    }
    for name in [
        "forwarded",
        "x-forwarded-host",
        "x-forwarded-proto",
        "x-forwarded-for",
        "tailscale-user-login",
        "tailscale-user-name",
        "tailscale-user-profile-pic",
    ] {
        h.remove(name);
    }
    let mut response = next.run(req).await;
    if response.status() == StatusCode::UNAUTHORIZED {
        gate.access.lock().await.session = None;
    }
    response.headers_mut().remove(header::SET_COOKIE);
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    response
        .headers_mut()
        .insert("x-frame-options", HeaderValue::from_static("DENY"));
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(file: PathBuf) -> Gate {
        let (_, stopped) = watch::channel(false);
        Gate {
            host: "mac.example.ts.net:8443".into(),
            local: "127.0.0.1:3210".into(),
            file,
            peers: vec![("100.64.0.2".into(), "iphone".into())],
            access: Arc::new(Mutex::new(Access {
                device: None,
                seen: None,
                session: None,
                invite: Some((digest("test"), Instant::now(), Role::Execute)),
            })),
            proxy: ProxyState::new(crate::upstream::Upstream::local(1), vec![]),
            stopped,
        }
    }
    fn post(token: &'static str) -> Request {
        Request::post(PAIR)
            .header("host", "mac.example.ts.net:8443")
            .header("origin", "https://mac.example.ts.net:8443")
            .header("x-forwarded-proto", "https")
            .header("tailscale-user-login", "owner")
            .header("x-forwarded-for", "100.64.0.2")
            .header("content-type", "text/plain")
            .body(Body::from(token))
            .unwrap()
    }
    #[test]
    fn accepts_only_own_ios_peers() {
        let s = json!({"Self":{"UserID":3},"Peer":{
     "a":{"UserID":3,"OS":"iOS","ID":"a","TailscaleIPs":["100.64.0.1"]},
     "b":{"UserID":4,"OS":"iOS","ID":"b","TailscaleIPs":["100.64.0.2"]},
     "c":{"UserID":3,"OS":"macOS","ID":"c","TailscaleIPs":["100.64.0.3"]}}});
        assert_eq!(peers(&s), vec![("100.64.0.1".into(), "a".into())]);
    }
    #[test]
    fn refuses_foreign_origins_hosts_and_other_nodes() {
        let g = fixture(PathBuf::new());
        assert_eq!(allowed_source(&g, &post("test")), Some("iphone"));
        for (k, v) in [
            ("origin", "https://other.example"),
            ("host", "other.example"),
            ("x-forwarded-proto", "http"),
            ("x-forwarded-for", "100.64.0.3"),
            ("sec-fetch-site", "cross-site"),
        ] {
            let mut req = post("test");
            req.headers_mut().insert(k, v.parse().unwrap());
            assert!(allowed_source(&g, &req).is_none());
        }
    }
    #[test]
    fn does_not_replace_other_routes_or_allow_funnel() {
        let host = "mac.example.ts.net:8443";
        let target = "http://127.0.0.1:3131";
        let mut config = json!({"TCP":{"443":{"HTTPS":true}}});
        assert!(route_free(&config, host));
        config["Foreground"] =
            json!({"other":{"TCP":{"8443":{"HTTPS":true}},"Web":{host:{"Handlers":{"/":{"Proxy":target}}}}}});
        assert!(!route_free(&config, host));
        assert!(owns_route(&config, host, target));
        config["AllowFunnel"] = json!({host:true});
        assert!(!owns_route(&config, host, target));
    }
    #[tokio::test]
    async fn invite_expires_is_single_use_and_only_a_digest_survives_restart() {
        let dir = tempfile::tempdir().unwrap();
        let g = fixture(dir.path().join("device"));
        assert_eq!(exchange(&g, "iphone", post("wrong")).await.status(), 403);
        g.access.lock().await.invite = Some((digest("test"), Instant::now() - TTL, Role::Execute));
        assert_eq!(exchange(&g, "iphone", post("test")).await.status(), 403);
        g.access.lock().await.invite = Some((digest("test"), Instant::now(), Role::Execute));
        let r = exchange(&g, "iphone", post("test")).await;
        assert_eq!(r.status(), 204);
        let cookie = r.headers()[header::SET_COOKIE].to_str().unwrap();
        assert!(cookie.contains("Secure; HttpOnly; SameSite=Strict"));
        let value = cookie.split(';').next().unwrap().split_once('=').unwrap().1;
        assert_eq!(exchange(&g, "iphone", post("test")).await.status(), 403);
        let d = restore(&g.file).unwrap().unwrap();
        assert_eq!(d.digest, digest(value));
        assert_eq!(d.node, "iphone");
        assert!(!std::fs::read_to_string(&g.file).unwrap().contains(value));
    }
}
