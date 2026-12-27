//! End to end through the real Node sidecar. Needs Node and `pnpm install` done, so it is ignored by default.
//! Run: `cd core && cargo test --locked --test e2e -- --ignored --nocapture`
use orbit_proxy::{sidecar::{Sidecar, SpawnConfig}, state::ProxyState};
use std::{path::PathBuf, process::Command, time::Duration};
use tokio::net::TcpListener;

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap()
}

fn pid_alive(pid: u32) -> bool {
    Command::new("kill").args(["-0", &pid.to_string()]).stderr(std::process::Stdio::null()).status().is_ok_and(|s| s.success())
}

#[tokio::test]
async fn spawn_fails_clearly_when_sidecar_dir_is_wrong() {
    let dir = std::env::temp_dir().join("orbit-proxy-test-nosidecar");
    let cfg = SpawnConfig { node: "node".into(), sidecar_dir: dir.clone(), entry: "src/bin.ts".into(), bootstrap_token: None, data_dir: dir.join("data"), log_path: dir.join("log") };
    let err = Sidecar::spawn(&cfg).await.err().expect("must fail");
    assert!(format!("{err:#}").contains("src/bin.ts"), "{err:#}");
}

#[tokio::test]
#[ignore = "needs Node and the sidecar dependencies"]
async fn contract_test_passes_through_the_proxy_and_sidecar_dies_with_it() {
    let root = repo_root();
    let data = PathBuf::from(format!("/private/tmp/orbit-m0-e2e-{}", std::process::id()));
    let cfg = SpawnConfig { node: "node".into(), sidecar_dir: root.join("sidecar"), entry: "src/bin.ts".into(), bootstrap_token: None, data_dir: data.clone(), log_path: data.join("sidecar.log") };
    let mut sidecar = Sidecar::spawn(&cfg).await.expect("sidecar starts");
    let pid = sidecar.pid();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (stop, rx) = tokio::sync::oneshot::channel::<()>();
    let state = ProxyState::new(sidecar.upstream.clone(), Vec::new());
    tokio::spawn(async move { let _ = orbit_proxy::serve(listener, state, async { let _ = rx.await; }).await; });

    // The one-time pairing token is in the sidecar log (the proxy never prints it).
    let token = pairing_token(&cfg.log_path).await;
    let out = tokio::task::spawn_blocking(move || {
        Command::new("node").arg(root.join("scripts/contract-test.mjs")).arg(format!("http://127.0.0.1:{port}")).arg(token).output().unwrap()
    })
    .await
    .unwrap();
    println!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    let _ = stop.send(());
    sidecar.stop().await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(out.status.success(), "contract-test.mjs failed");
    assert!(!pid_alive(pid), "sidecar process {pid} is still alive");
}

async fn pairing_token(log: &std::path::Path) -> String {
    for _ in 0..80 {
        let text = std::fs::read_to_string(log).unwrap_or_default();
        if let Some(t) = text.split("#token=").nth(1).and_then(|t| t.split_whitespace().next()) {
            return t.to_string();
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    panic!("no pairing token in {}", log.display());
}
