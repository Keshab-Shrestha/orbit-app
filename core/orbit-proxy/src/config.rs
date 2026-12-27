//! Command line and environment. No flags library: the surface is small.
use crate::sidecar::SpawnConfig;
use anyhow::{Context, bail};
use std::{net::SocketAddr, path::PathBuf};

pub const DEFAULT_PORT: u16 = 3790;

pub const USAGE: &str = "orbit-proxy: loopback proxy in front of the Orbit sidecar

  orbit-proxy --sidecar-url http://127.0.0.1:3791
  orbit-proxy --spawn-sidecar --data-dir DIR [--sidecar-dir sidecar] [--node node] [--sidecar-log FILE]

  --listen ADDR   loopback address to listen on (default 127.0.0.1:$ORBIT_PROXY_PORT or 127.0.0.1:3790)";

#[derive(Debug)]
pub enum SidecarMode {
    /// A sidecar that already runs.
    Url(String),
    /// The proxy starts and stops the sidecar.
    Spawn(SpawnConfig),
}

#[derive(Debug)]
pub struct Config {
    pub listen: SocketAddr,
    pub sidecar: SidecarMode,
}

impl Config {
    /// `args` excludes the program name. `env` looks up an environment variable.
    pub fn parse(args: impl IntoIterator<Item = String>, env: impl Fn(&str) -> Option<String>) -> anyhow::Result<Self> {
        let port = match env("ORBIT_PROXY_PORT") {
            Some(p) => p.parse::<u16>().with_context(|| format!("ORBIT_PROXY_PORT is not a port: {p}"))?,
            None => DEFAULT_PORT,
        };
        let mut listen: SocketAddr = ([127, 0, 0, 1], port).into();
        let (mut url, mut spawn) = (None, false);
        let (mut node, mut dir, mut data, mut log) = ("node".to_string(), PathBuf::from("sidecar"), None, None);
        let mut it = args.into_iter();
        while let Some(flag) = it.next() {
            let mut value = || it.next().with_context(|| format!("{flag} needs a value"));
            match flag.as_str() {
                "--listen" => listen = value()?.parse().context("--listen needs ADDR:PORT")?,
                "--sidecar-url" => url = Some(value()?),
                "--spawn-sidecar" => spawn = true,
                "--node" => node = value()?,
                "--sidecar-dir" => dir = value()?.into(),
                "--data-dir" => data = Some(PathBuf::from(value()?)),
                "--sidecar-log" => log = Some(PathBuf::from(value()?)),
                other => bail!("unknown argument: {other}\n\n{USAGE}"),
            }
        }
        if !listen.ip().is_loopback() {
            bail!("refusing to listen on {listen}: loopback only");
        }
        let sidecar = match (url, spawn) {
            (Some(u), false) => SidecarMode::Url(u),
            (None, true) => {
                let data_dir = data.context("--spawn-sidecar needs --data-dir")?;
                let log_path = log.unwrap_or_else(|| data_dir.join("sidecar.log"));
                SidecarMode::Spawn(SpawnConfig { node, sidecar_dir: dir, entry: "src/bin.ts".into(), bootstrap_token: None, data_dir, log_path })
            }
            _ => bail!("give exactly one of --sidecar-url or --spawn-sidecar\n\n{USAGE}"),
        };
        Ok(Self { listen, sidecar })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str], port: Option<&str>) -> anyhow::Result<Config> {
        Config::parse(args.iter().map(|s| s.to_string()), |k| (k == "ORBIT_PROXY_PORT").then(|| port.map(String::from)).flatten())
    }

    #[test]
    fn defaults_and_env_port() {
        assert_eq!(parse(&["--sidecar-url", "http://127.0.0.1:1"], None).unwrap().listen.port(), 3790);
        assert_eq!(parse(&["--sidecar-url", "http://127.0.0.1:1"], Some("4000")).unwrap().listen.port(), 4000);
        assert!(parse(&["--sidecar-url", "x"], Some("nope")).is_err());
    }

    #[test]
    fn rejects_bad_combinations() {
        assert!(parse(&[], None).is_err());
        assert!(parse(&["--spawn-sidecar"], None).is_err());
        assert!(parse(&["--spawn-sidecar", "--sidecar-url", "http://127.0.0.1:1", "--data-dir", "d"], None).is_err());
        assert!(parse(&["--sidecar-url", "http://127.0.0.1:1", "--listen", "0.0.0.0:3790"], None).is_err());
        assert!(parse(&["--bogus"], None).is_err());
    }
}
