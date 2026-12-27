mod web_host;
use orbit_proxy::config::Config;
use std::process::ExitCode;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_env("ORBIT_LOG").unwrap_or_else(|_| EnvFilter::new("info")))
        .with_writer(std::io::stderr)
        .init();
    if std::env::args().skip(1).eq(["--local-web"]) {
        return match web_host::run().await {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("Orbit web host: {error:#}");
                ExitCode::FAILURE
            }
        };
    }
    let config = match Config::parse(std::env::args().skip(1), |k| std::env::var(k).ok()) {
        Ok(c) => c,
        Err(err) => {
            eprintln!("orbit-proxy: {err:#}");
            return ExitCode::from(2);
        }
    };
    match orbit_proxy::run(config).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            tracing::error!("{err:#}");
            ExitCode::FAILURE
        }
    }
}
