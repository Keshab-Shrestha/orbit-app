//! The sidecar address. Always loopback.
use anyhow::{Context, bail};
use axum::http::Uri;
use std::net::IpAddr;

/// Address of the Node sidecar (`host:port`). Built only from a loopback URL.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Upstream {
    authority: String,
}

impl Upstream {
    /// Accepts `http://127.0.0.1:PORT`, `http://[::1]:PORT` or `http://localhost:PORT`.
    /// Anything else is an error: the proxy never talks to a remote sidecar.
    pub fn parse_loopback(url: &str) -> anyhow::Result<Self> {
        let uri: Uri = url.parse().with_context(|| format!("bad sidecar URL: {url}"))?;
        if uri.scheme_str() != Some("http") {
            bail!("sidecar URL must use http: {url}");
        }
        if !matches!(uri.path(), "" | "/") || uri.query().is_some() {
            bail!("sidecar URL must have no path or query: {url}");
        }
        let authority = uri.authority().with_context(|| format!("sidecar URL has no host: {url}"))?;
        let Some(port) = authority.port_u16() else {
            bail!("sidecar URL needs an explicit port: {url}");
        };
        let host = authority.host().trim_start_matches('[').trim_end_matches(']');
        if !is_loopback_host(host) {
            bail!("sidecar host must be loopback (127.0.0.0/8, ::1, localhost), got: {host}");
        }
        Ok(Self { authority: format!("{}:{port}", authority.host()) })
    }

    /// Loopback address with a port, for a sidecar the proxy starts itself.
    pub fn local(port: u16) -> Self {
        Self { authority: format!("127.0.0.1:{port}") }
    }

    /// The sidecar port, as the sidecar names its session cookie after it.
    pub fn port(&self) -> Option<u16> {
        self.authority.rsplit(':').next()?.parse().ok()
    }

    pub fn authority(&self) -> &str {
        &self.authority
    }

    pub fn http_uri(&self, path_and_query: &str) -> anyhow::Result<Uri> {
        format!("http://{}{path_and_query}", self.authority).parse().context("bad upstream URI")
    }

    pub fn ws_url(&self, path_and_query: &str) -> String {
        format!("ws://{}{path_and_query}", self.authority)
    }
}

pub fn is_loopback_host(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost") || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_loopback_only() {
        for ok in ["http://127.0.0.1:3791", "http://localhost:1", "http://[::1]:9", "http://127.1.2.3:5/"] {
            assert!(Upstream::parse_loopback(ok).is_ok(), "{ok}");
        }
        for bad in [
            "http://0.0.0.0:3791",
            "http://192.168.1.2:3791",
            "http://example.com:80",
            "https://127.0.0.1:3791",
            "http://127.0.0.1",
            "http://127.0.0.1:3791/x",
            "http://127.0.0.1.evil.com:3791",
            "nonsense",
        ] {
            assert!(Upstream::parse_loopback(bad).is_err(), "{bad}");
        }
    }
}
