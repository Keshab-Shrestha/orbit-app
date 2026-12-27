use anyhow::{Context, ensure};
use orbit_proxy::{
    config::{Config, SidecarMode},
    enter::random_hex,
    run_web,
    sidecar::SpawnConfig,
};
use std::{io::Write, path::PathBuf};

pub async fn run() -> anyhow::Result<()> {
    let data = PathBuf::from(std::env::var_os("ORBIT_WEB_HOME").context("Use pnpm start:local")?);
    ensure!(data.is_absolute(), "Expected an absolute profile path");
    let sidecar_dir = std::env::current_dir()?.join("sidecar");
    let entry = PathBuf::from("dist/bin.mjs");
    ensure!(sidecar_dir.join(&entry).is_file() && sidecar_dir.join("../web/dist/index.html").is_file(),
            "Run pnpm build:local first");
    let handle = run_web(Config {
        listen: ([127, 0, 0, 1], 0).into(),
        sidecar: SidecarMode::Spawn(SpawnConfig {
            node: std::env::var("ORBIT_WEB_NODE").context("Use pnpm start:local")?,
            sidecar_dir,
            entry,
            bootstrap_token: Some(random_hex()?),
            log_path: data.join("sidecar.log"),
            data_dir: data,
        }),
    }).await?;
    let (stop, mut stopped) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let _ = std::io::stdin().read_line(&mut String::new());
        let _ = stop.send(());
    });
    let result = async {
        let url = handle.enter_url()?.context("No sign-in available")?;
        writeln!(std::io::stdout().lock(), "{url}")?;
        tokio::select! {
            _ = &mut stopped => Ok(()),
            _ = tokio::signal::ctrl_c() => Ok(()),
            message = handle.sidecar_exit() => Err(anyhow::anyhow!("{message}")),
        }
    }.await;
    handle.shutdown().await;
    result
}
