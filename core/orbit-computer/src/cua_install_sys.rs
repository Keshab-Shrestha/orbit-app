//! Stage 5a (ADR-053): the real system parts of the driver install. They run only three system tools, each by its full
//! path and with a cleared environment: `/usr/bin/curl`, `/usr/bin/tar` and `/usr/bin/codesign`. No script of the
//! download runs. The pure flow and the traits are in `cua_install.rs`.
use crate::cua_install::{Downloader, SignatureChecker, SignatureInfo};
use std::path::Path;
use std::process::{Command, Stdio};

pub const CURL: &str = "/usr/bin/curl";
pub const TAR: &str = "/usr/bin/tar";
pub const CODESIGN: &str = "/usr/bin/codesign";
const CONNECT_TIMEOUT_S: &str = "20";
const MAX_TIME_S: &str = "900";

fn clean(bin: &str) -> Command {
    let mut c = Command::new(bin);
    c.env_clear().env("PATH", "/usr/bin:/bin").stdin(Stdio::null());
    c
}

fn first_line(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).lines().next().unwrap_or("").chars().take(160).collect()
}

/// `curl` over https only (also for redirects), TLS 1.2 or newer, with a size cap. A partial file is removed on failure.
pub struct CurlDownloader;

impl Downloader for CurlDownloader {
    fn download(&self, url: &str, dest: &Path, max_bytes: u64) -> Result<(), String> {
        if !url.starts_with("https://") {
            return Err("the download URL is not https".into());
        }
        let out = clean(CURL)
            .args(["-fsSL", "--proto", "=https", "--proto-redir", "=https", "--tlsv1.2", "--max-redirs", "5"])
            .args(["--connect-timeout", CONNECT_TIMEOUT_S, "--max-time", MAX_TIME_S])
            .arg("--max-filesize")
            .arg(max_bytes.to_string())
            .arg("-o")
            .arg(dest)
            .arg("--")
            .arg(url)
            .output()
            .map_err(|e| format!("cannot start curl: {e}"));
        let result = match out {
            Ok(o) if o.status.success() => Ok(()),
            Ok(o) => Err(format!("curl failed ({}): {}", o.status, first_line(&o.stderr))),
            Err(e) => Err(e),
        };
        if result.is_err() {
            let _ = std::fs::remove_file(dest);
        }
        result
    }
}

/// The member names of a gzip tar, one per entry.
pub fn tar_list(archive: &Path) -> Result<Vec<String>, String> {
    let out = clean(TAR).arg("-tzf").arg(archive).output().map_err(|e| format!("cannot start tar: {e}"))?;
    if !out.status.success() {
        return Err(format!("tar could not list the archive: {}", first_line(&out.stderr)));
    }
    Ok(String::from_utf8_lossy(&out.stdout).lines().map(str::to_owned).collect())
}

/// Extract into `dest`. `tar` runs without `-P`, so it refuses `..` and absolute names. No script runs.
pub fn tar_extract(archive: &Path, dest: &Path) -> Result<(), String> {
    let out = clean(TAR)
        .arg("-xzf")
        .arg(archive)
        .arg("-C")
        .arg(dest)
        .arg("--no-same-owner")
        .output()
        .map_err(|e| format!("cannot start tar: {e}"))?;
    if out.status.success() { Ok(()) } else { Err(format!("tar could not extract the archive: {}", first_line(&out.stderr))) }
}

/// Reads `Identifier=` and `TeamIdentifier=` from the text of `codesign -dv --verbose=4`.
pub fn parse_codesign(text: &str) -> Option<SignatureInfo> {
    let field = |key: &str| text.lines().find_map(|l| l.trim().strip_prefix(key)).map(|v| v.trim().to_owned());
    Some(SignatureInfo { identifier: field("Identifier=")?, team_id: field("TeamIdentifier=")? })
}

/// `codesign --verify --deep --strict`, then `codesign -dv --verbose=4`.
pub struct SystemSignatureChecker;

impl SignatureChecker for SystemSignatureChecker {
    fn inspect(&self, app: &Path) -> Result<SignatureInfo, String> {
        let verify = clean(CODESIGN).args(["--verify", "--deep", "--strict"]).arg(app).output().map_err(|e| format!("cannot start codesign: {e}"))?;
        if !verify.status.success() {
            return Err(format!("the code signature is not valid: {}", first_line(&verify.stderr)));
        }
        let show = clean(CODESIGN).args(["-dv", "--verbose=4"]).arg(app).output().map_err(|e| format!("cannot start codesign: {e}"))?;
        // codesign prints the details on stderr.
        let text = format!("{}\n{}", String::from_utf8_lossy(&show.stderr), String::from_utf8_lossy(&show.stdout));
        parse_codesign(&text).ok_or_else(|| "the signature has no identifier or team id".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codesign_text_is_parsed() {
        let text = "Executable=/x/CuaDriver\nIdentifier=com.trycua.driver\nFormat=app bundle\nTeamIdentifier=YCK386LBJ7\nSealed Resources version=2\n";
        assert_eq!(parse_codesign(text), Some(SignatureInfo { identifier: "com.trycua.driver".into(), team_id: "YCK386LBJ7".into() }));
        assert_eq!(parse_codesign("Identifier=a\nTeamIdentifier=not set"), Some(SignatureInfo { identifier: "a".into(), team_id: "not set".into() }));
        assert_eq!(parse_codesign("nothing here"), None);
    }

    #[test]
    fn curl_refuses_a_non_https_url_without_running() {
        let r = CurlDownloader.download("http://example.invalid/x", Path::new("/nonexistent/x"), 10);
        assert!(r.unwrap_err().contains("not https"));
    }
}
