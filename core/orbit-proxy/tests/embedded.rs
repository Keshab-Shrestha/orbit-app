//! Embedded mode: start and stop on a free port, the one-time entry URL, and the sidecar stdin envelope.
mod common;
use orbit_proxy::{
    config::{Config, SidecarMode},
    enter::Enter,
    sidecar::{Sidecar, SpawnConfig},
    state::ProxyState,
    upstream::Upstream,
};
use common::{http, start_fake};
use std::{os::unix::fs::PermissionsExt, sync::Arc};
use tokio::net::TcpListener;

#[tokio::test]
async fn embedded_starts_on_a_free_port_forwards_and_stops() {
    let fake = start_fake().await;
    let config = Config { listen: "127.0.0.1:0".parse().unwrap(), sidecar: SidecarMode::Url(format!("http://{}", fake.addr)) };
    let handle = orbit_proxy::run_embedded(config).await.unwrap();
    let port = handle.port();
    assert_ne!(port, 0);
    assert!(handle.enter_url().unwrap().is_none(), "no entry URL without a bootstrap token");
    let addr = format!("127.0.0.1:{port}").parse().unwrap();
    assert_eq!(http(addr, "GET", "/teapot", &[], vec![]).await.status, 418);
    handle.shutdown().await;
    assert!(tokio::net::TcpStream::connect(addr).await.is_err(), "port {port} still open after shutdown");
}

#[tokio::test]
async fn embedded_reports_a_taken_port_as_addr_in_use() {
    let fake = start_fake().await;
    let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let config = Config { listen: taken.local_addr().unwrap(), sidecar: SidecarMode::Url(format!("http://{}", fake.addr)) };
    let err = orbit_proxy::run_embedded(config).await.err().expect("port is taken");
    assert!(err.downcast_ref::<std::io::Error>().is_some_and(|e| e.kind() == std::io::ErrorKind::AddrInUse), "{err:#}");
}

async fn proxy_with_enter(fake: std::net::SocketAddr) -> (std::net::SocketAddr, Arc<Enter>) {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let enter = Arc::new(Enter::new("launch-cred".into()));
    let state = ProxyState::new(Upstream::parse_loopback(&format!("http://{fake}")).unwrap(), Vec::new()).with_enter(enter.clone());
    tokio::spawn(async move {
        let _ = orbit_proxy::serve(l, state, std::future::pending()).await;
    });
    (addr, enter)
}

#[tokio::test]
async fn entry_url_signs_in_once_and_never_shows_the_credential() {
    let fake = start_fake().await;
    let (addr, enter) = proxy_with_enter(fake.addr).await;
    let nonce = enter.mint().unwrap();
    let path = format!("/__orbit/enter?n={nonce}");
    let r = http(addr, "GET", &path, &[("host", &addr.to_string())], vec![]).await;
    assert_eq!(r.status, 303);
    assert_eq!(r.headers["location"], "/");
    assert_eq!(r.headers["set-cookie"], "orbit_session_1_x=sess; Path=/; HttpOnly");
    assert!(!String::from_utf8_lossy(&r.body).contains("launch-cred"));
    // Second use of the same nonce, a wrong nonce and no nonce all fail.
    assert_eq!(http(addr, "GET", &path, &[], vec![]).await.status, 403);
    assert_eq!(http(addr, "GET", "/__orbit/enter?n=wrong", &[], vec![]).await.status, 403);
    assert_eq!(http(addr, "GET", "/__orbit/enter", &[], vec![]).await.status, 403);
}

#[tokio::test]
async fn sidecar_gets_its_bootstrap_on_stdin_not_in_env_or_argv() {
    // A fake "node": a script that saves its stdin, argv and env, then exits. Spawn must report the early exit.
    let dir = std::env::temp_dir().join(format!("orbit-proxy-bootstrap-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("dist")).unwrap();
    std::fs::write(dir.join("dist/bin.mjs"), "").unwrap();
    let fake_node = dir.join("fake-node.sh");
    let out = dir.join("seen.txt");
    std::fs::write(&fake_node, format!("#!/bin/sh\n{{ echo \"ARGS:$*\"; cat; env; }} > {}\n", out.display())).unwrap();
    std::fs::set_permissions(&fake_node, std::fs::Permissions::from_mode(0o755)).unwrap();
    let cfg = SpawnConfig {
        node: fake_node.display().to_string(),
        sidecar_dir: dir.clone(),
        entry: "dist/bin.mjs".into(),
        bootstrap_token: Some("s3cret-token".into()),
        data_dir: dir.join("data"),
        log_path: dir.join("sidecar.log"),
    };
    let err = Sidecar::spawn(&cfg).await.err().expect("fake node exits at once");
    assert!(format!("{err:#}").contains("exited"), "{err:#}");
    let seen = std::fs::read_to_string(&out).unwrap();
    let (before_env, env) = seen.split_once("\nORBIT_").map(|(a, b)| (a.to_owned(), format!("ORBIT_{b}"))).unwrap_or((seen.clone(), String::new()));
    assert!(before_env.contains("ARGS:dist/bin.mjs"), "{before_env}");
    assert!(before_env.contains("\"desktopBootstrapToken\":\"s3cret-token\""), "stdin line missing: {before_env}");
    assert!(before_env.contains("\"mode\":\"desktop\""));
    assert!(!env.contains("s3cret-token"), "token leaked into env");
    assert!(seen.matches("s3cret-token").count() == 1, "token appears outside the stdin line");
    assert!(env.contains("ORBIT_BOOTSTRAP_FD=0") && env.contains("ORBIT_MODE=desktop"));
    let mode = std::fs::metadata(&cfg.log_path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600, "log must be private");
}

#[tokio::test]
async fn computer_token_goes_on_the_bootstrap_line_not_in_env_or_argv() {
    let dir = std::env::temp_dir().join(format!("orbit-proxy-computer-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("dist")).unwrap();
    std::fs::write(dir.join("dist/bin.mjs"), "").unwrap();
    let fake_node = dir.join("fake-node.sh");
    let out = dir.join("seen.txt");
    std::fs::write(&fake_node, format!("#!/bin/sh\n{{ echo \"ARGS:$*\"; echo STDIN; cat; echo ENV; env; }} > {}\n", out.display())).unwrap();
    std::fs::set_permissions(&fake_node, std::fs::Permissions::from_mode(0o755)).unwrap();
    let cfg = SpawnConfig {
        node: fake_node.display().to_string(),
        sidecar_dir: dir.clone(),
        entry: "dist/bin.mjs".into(),
        bootstrap_token: Some("s3cret-token".into()),
        data_dir: dir.join("data"),
        log_path: dir.join("sidecar.log"),
    };
    let computer = orbit_proxy::sidecar::ComputerBootstrap { socket_path: "/x/c0mputer.sock".into(), token: "c0mputer-secret".into() };
    Sidecar::spawn_with_computer(&cfg, Some(&computer)).await.err().expect("fake node exits at once");
    let seen = std::fs::read_to_string(&out).unwrap();
    let (head, env) = seen.split_once("\nENV\n").unwrap();
    assert!(head.contains("\"computerToken\":\"c0mputer-secret\"") && head.contains("\"computerSocketPath\":\"/x/c0mputer.sock\""), "{head}");
    assert!(!head.split_once("\nSTDIN\n").unwrap().0.contains("c0mputer"), "argv holds the computer value");
    assert!(!env.contains("c0mputer") && !env.contains("ORBIT_COMPUTER"), "env holds the computer value");
    assert_eq!(seen.matches("c0mputer-secret").count(), 1, "token appears outside the stdin line");
    assert!(!format!("{computer:?}").contains("c0mputer-secret"), "Debug leaks the token");
}

#[tokio::test]
async fn embedded_shutdown_closes_open_websockets_promptly() {
    use common::{next_opt, ws_connect};
    use futures_util::SinkExt;
    use tokio_tungstenite::tungstenite::Message;

    let fake = start_fake().await;
    let config = Config { listen: "127.0.0.1:0".parse().unwrap(), sidecar: SidecarMode::Url(format!("http://{}", fake.addr)) };
    let handle = orbit_proxy::run_embedded(config).await.unwrap();
    let addr: std::net::SocketAddr = format!("127.0.0.1:{}", handle.port()).parse().unwrap();
    let mut ws = ws_connect(addr, "/ws", &[]).await.unwrap();
    ws.send(Message::Text("ping".into())).await.unwrap();
    assert!(matches!(next_opt(&mut ws).await, Some(Message::Text(_))));

    let started = std::time::Instant::now();
    handle.shutdown().await;
    assert!(started.elapsed() < std::time::Duration::from_secs(1), "shutdown waited too long with open ws: {:?}", started.elapsed());
    assert!(matches!(next_opt(&mut ws).await, Some(Message::Close(Some(f))) if u16::from(f.code) == 1001));
}

#[tokio::test]
async fn desktop_sidecar_retries_transient_ownership_busy_78_and_fails_fast_on_other_exits() {
    let dir = std::env::temp_dir().join(format!("orbit-proxy-retry78-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("dist")).unwrap();
    std::fs::write(dir.join("dist/bin.mjs"), "").unwrap();

    // Non-78 failure does not burn the retry budget.
    let fail_script = dir.join("fail1.sh");
    std::fs::write(&fail_script, "#!/bin/sh\nexit 1\n").unwrap();
    std::fs::set_permissions(&fail_script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let t0 = std::time::Instant::now();
    let err = Sidecar::spawn(&SpawnConfig {
        node: fail_script.display().to_string(),
        sidecar_dir: dir.clone(),
        entry: "dist/bin.mjs".into(),
        bootstrap_token: Some("tok".into()),
        data_dir: dir.join("data"),
        log_path: dir.join("fail1.log"),
    })
    .await
    .err()
    .expect("non-78 exit fails");
    assert!(format!("{err:#}").contains("exit status: 1"), "{err:#}");
    assert!(t0.elapsed() < std::time::Duration::from_secs(2), "unexpected retry delay on exit 1: {:?}", t0.elapsed());

    // Exit 78 once (releasing lock), then serve /.well-known/orbit/environment 200 on retry.
    let retry_script = dir.join("retry78.py");
    let count_file = dir.join("attempts.txt");
    std::fs::write(
        &retry_script,
        format!(
            r#"#!/usr/bin/env python3
import http.server, os, sys
sys.stdin.readline()
flag = {flag:?}
n = 1 if not os.path.exists(flag) else 2
open(flag, "w").write(str(n))
if n == 1:
    sys.exit(78)
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()
    def log_message(self, *a): pass
http.server.HTTPServer(("127.0.0.1", int(os.environ["ORBIT_PORT"])), H).serve_forever()
"#,
            flag = count_file.display().to_string(),
        ),
    )
    .unwrap();
    std::fs::set_permissions(&retry_script, std::fs::Permissions::from_mode(0o755)).unwrap();

    let mut sidecar = Sidecar::spawn(&SpawnConfig {
        node: retry_script.display().to_string(),
        sidecar_dir: dir.clone(),
        entry: "dist/bin.mjs".into(),
        bootstrap_token: Some("tok".into()),
        data_dir: dir.join("data"),
        log_path: dir.join("retry78.log"),
    })
    .await
    .expect("transient exit 78 recovers on retry");
    assert_eq!(std::fs::read_to_string(&count_file).unwrap(), "2");
    sidecar.stop().await;
    let _ = std::fs::remove_dir_all(&dir);
}
