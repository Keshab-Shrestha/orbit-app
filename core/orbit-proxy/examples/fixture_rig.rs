//! A second Orbit stack (proxy + sidecar) on a temp data dir, for a test that must not touch `~/.orbit`.
//! The desktop app allows one instance, so this example starts the same stack the desktop starts: it gives the sidecar a
//! launch credential, so the sidecar gets the computer hub (agents, helper socket).
//! usage: cargo run -p orbit-proxy --example fixture_rig -- DATA_DIR SIDECAR_DIR NODE
//! Prints `URL <proxy url>` and `ENTER <one-time url>`, then runs until it is killed. Never ships: it is an example.
use orbit_proxy::{
    config::{Config, SidecarMode},
    run_embedded,
    sidecar::SpawnConfig,
};
use std::{io::Read, path::PathBuf};

fn random_hex() -> anyhow::Result<String> {
    let mut bytes = [0u8; 32];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let (data, sidecar_dir, node) = match (args.next(), args.next(), args.next()) {
        (Some(d), Some(s), Some(n)) => (PathBuf::from(d), PathBuf::from(s), n),
        _ => anyhow::bail!("usage: fixture_rig DATA_DIR SIDECAR_DIR NODE"),
    };
    std::fs::create_dir_all(&data)?;
    if std::env::var("ORBIT_FIXTURE_TEAM").as_deref() == Ok("1") {
        use orbit_store::{AgentTier, NewAgentProposal, ProposedWorker, Store};
        let store = Store::open(&data, std::sync::Arc::new(|_| {}))?;
        store.propose_agent_with_worker(
            NewAgentProposal {
                name: "Smoke Manager".into(),
                role: "Plans the fixture release.".into(),
                tier: Some(AgentTier::Manager),
                department: None,
                reports_to: None,
                soul: None,
            },
            Some(ProposedWorker {
                name: "Smoke Writer".into(),
                role: "Drafts fixture release notes.".into(),
                soul: None,
            }),
        )?;
    }
    let spawn = SpawnConfig { node, sidecar_dir, entry: "src/bin.ts".into(), bootstrap_token: Some(random_hex()?), data_dir: data.clone(), log_path: data.join("sidecar.log") };
    let config = Config { listen: ([127, 0, 0, 1], 0).into(), sidecar: SidecarMode::Spawn(spawn) };
    let proxy = run_embedded(config).await?;
    println!("URL {}", proxy.url());
    println!("ENTER {}", proxy.enter_url()?.unwrap_or_default());
    tokio::signal::ctrl_c().await?;
    proxy.shutdown().await;
    Ok(())
}
