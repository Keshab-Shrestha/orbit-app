//! Hop-by-hop header removal (RFC 9110 section 7.6.1). Everything else passes unchanged.
use axum::http::{HeaderMap, HeaderName, header};

const HOP_BY_HOP: [HeaderName; 7] = [
    header::CONNECTION,
    HeaderName::from_static("keep-alive"),
    header::PROXY_AUTHENTICATE,
    header::PROXY_AUTHORIZATION,
    header::TE,
    header::TRAILER,
    header::TRANSFER_ENCODING,
];

/// Remove hop-by-hop headers, and headers named by `Connection`.
/// `Upgrade` is kept off this list on purpose: the WebSocket path builds its own handshake.
pub fn strip_hop_by_hop(headers: &mut HeaderMap) {
    let named: Vec<HeaderName> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .filter_map(|t| HeaderName::from_bytes(t.trim().as_bytes()).ok())
        .collect();
    for name in HOP_BY_HOP.iter().chain(named.iter()) {
        headers.remove(name);
    }
    headers.remove(header::UPGRADE);
}

/// Cookies belong to the host, not the port, and the sidecar names its session cookie
/// `orbit_session_<sidecar port>` (desktop) or `orbit_session_<sidecar port>_<hash>` (web). The window keeps one per launch, so after many launches
/// the `Cookie` header passes the sidecar header limit (16 KB) and every page request fails with 431.
/// Keep the cookies of this sidecar port and every other cookie. Drop the session cookies of old ports.
pub fn strip_foreign_session_cookies(headers: &mut HeaderMap, port: u16) {
    let exact = format!("orbit_session_{port}");
    let hashed = format!("orbit_session_{port}_");
    let kept: Vec<String> = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .map(str::trim)
        .filter(|c| {
            let name = c.split('=').next().unwrap_or(c);
            !c.is_empty() && (!name.starts_with("orbit_session_") || name == exact || name.starts_with(&hashed))
        })
        .map(str::to_owned)
        .collect();
    headers.remove(header::COOKIE);
    if !kept.is_empty()
        && let Ok(v) = kept.join("; ").parse()
    {
        headers.insert(header::COOKIE, v);
    }
}

/// The `Cookie` header for a call from the proxy to the sidecar: the client cookies without the session cookies of old ports.
/// Every proxy call to the sidecar must use this, never the raw header (see `strip_foreign_session_cookies`).
pub fn cookie_for_sidecar(headers: &HeaderMap, port: Option<u16>) -> Option<axum::http::HeaderValue> {
    let mut only_cookies = HeaderMap::new();
    for v in headers.get_all(header::COOKIE) {
        only_cookies.append(header::COOKIE, v.clone());
    }
    if let Some(port) = port {
        strip_foreign_session_cookies(&mut only_cookies, port);
    }
    only_cookies.get(header::COOKIE).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_named_and_fixed_hop_headers_but_keeps_the_rest() {
        let mut h = HeaderMap::new();
        h.insert(header::CONNECTION, "keep-alive, x-private".parse().unwrap());
        h.insert("x-private", "1".parse().unwrap());
        h.insert("keep-alive", "timeout=5".parse().unwrap());
        h.insert(header::TRANSFER_ENCODING, "chunked".parse().unwrap());
        h.insert(header::HOST, "127.0.0.1:3790".parse().unwrap());
        h.append(header::COOKIE, "a=1".parse().unwrap());
        h.insert(header::AUTHORIZATION, "Bearer x".parse().unwrap());
        strip_hop_by_hop(&mut h);
        let kept: Vec<_> = h.keys().map(|k| k.as_str().to_string()).collect();
        assert_eq!(kept.len(), 3, "{kept:?}");
        assert!(h.contains_key(header::HOST) && h.contains_key(header::COOKIE) && h.contains_key(header::AUTHORIZATION));
    }

    #[test]
    fn drops_session_cookies_of_other_ports_only() {
        let mut h = HeaderMap::new();
        h.append(header::COOKIE, "orbit_session_100=1; theme=dark".parse().unwrap());
        h.append(header::COOKIE, "orbit_session_200=2; orbit_session_2001=3; orbit_session_200_h=4".parse().unwrap());
        strip_foreign_session_cookies(&mut h, 200);
        assert_eq!(h.get(header::COOKIE).unwrap(), "theme=dark; orbit_session_200=2; orbit_session_200_h=4");
        let mut only_old = HeaderMap::new();
        only_old.append(header::COOKIE, "orbit_session_100_a=1".parse().unwrap());
        strip_foreign_session_cookies(&mut only_old, 200);
        assert!(!only_old.contains_key(header::COOKIE));
    }
}
