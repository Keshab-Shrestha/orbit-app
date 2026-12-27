//! The one driver release that Orbit accepts (ADR-052). Orbit never downloads or runs any other file.
//! The owner approved these exact values. A new version needs a new owner approval and a new ADR.
use sha2::{Digest, Sha256};
use std::fmt;
use std::io::Read;
use std::path::Path;

pub const DRIVER_NAME: &str = "cua-driver-rs";
pub const DRIVER_VERSION: &str = "0.51.5";
pub const ARTIFACT_URL: &str =
    "https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.51.5/cua-driver-rs-0.51.5-darwin-arm64.tar.gz";
pub const ARTIFACT_NAME: &str = "cua-driver-rs-0.51.5-darwin-arm64.tar.gz";
pub const ARTIFACT_SIZE: u64 = 69_414_991;
pub const ARTIFACT_SHA256: &str = "1a6f26ffb8b0851c10369b03da0c79dbab6b3eeb0bcd912ad45e05119852b105";
pub const LICENSE: &str = "MIT";
pub const SIGNER: &str = "Developer ID Application: Cua AI, Inc. (YCK386LBJ7)";
pub const TEAM_ID: &str = "YCK386LBJ7";
pub const APP_BUNDLE_ID: &str = "com.trycua.driver";

#[derive(Debug, PartialEq, Eq)]
pub enum ManifestError {
    BadExpectedHash,
    Io(String),
    SizeMismatch { expected: u64, actual: u64 },
    HashMismatch { expected: String, actual: String },
}

impl fmt::Display for ManifestError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BadExpectedHash => write!(f, "the expected sha256 is not 64 lowercase hex characters"),
            Self::Io(e) => write!(f, "cannot read the driver file: {e}"),
            Self::SizeMismatch { expected, actual } => {
                write!(f, "driver file size is {actual} bytes, expected {expected}: file refused")
            }
            Self::HashMismatch { expected, actual } => {
                write!(f, "driver file sha256 is {actual}, expected {expected}: file refused")
            }
        }
    }
}

impl std::error::Error for ManifestError {}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Streams the reader through sha256. Reads at most `expected_size + 1` bytes, so a huge file is refused early.
pub fn verify_artifact<R: Read>(mut reader: R, expected_sha256: &str, expected_size: u64) -> Result<(), ManifestError> {
    if expected_sha256.len() != 64 || !expected_sha256.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err(ManifestError::BadExpectedHash);
    }
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total: u64 = 0;
    loop {
        let n = reader.read(&mut buf).map_err(|e| ManifestError::Io(e.to_string()))?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > expected_size {
            return Err(ManifestError::SizeMismatch { expected: expected_size, actual: total });
        }
        hasher.update(&buf[..n]);
    }
    if total != expected_size {
        return Err(ManifestError::SizeMismatch { expected: expected_size, actual: total });
    }
    let actual = hex(&hasher.finalize());
    if actual != expected_sha256 {
        return Err(ManifestError::HashMismatch { expected: expected_sha256.to_string(), actual });
    }
    Ok(())
}

/// Checks a file against the pinned release values.
pub fn verify_pinned_file(path: &Path) -> Result<(), ManifestError> {
    let file = std::fs::File::open(path).map_err(|e| ManifestError::Io(e.to_string()))?;
    verify_artifact(file, ARTIFACT_SHA256, ARTIFACT_SIZE)
}

#[cfg(test)]
mod tests {
    use super::*;

    // sha256("abc")
    const ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    #[test]
    fn accepts_a_matching_stream() {
        assert_eq!(verify_artifact(&b"abc"[..], ABC, 3), Ok(()));
    }

    #[test]
    fn refuses_a_wrong_hash() {
        let bad = "0".repeat(64);
        assert!(matches!(verify_artifact(&b"abc"[..], &bad, 3), Err(ManifestError::HashMismatch { .. })));
    }

    #[test]
    fn refuses_a_wrong_size_short_or_long() {
        assert!(matches!(verify_artifact(&b"abc"[..], ABC, 4), Err(ManifestError::SizeMismatch { .. })));
        assert!(matches!(verify_artifact(&b"abc"[..], ABC, 2), Err(ManifestError::SizeMismatch { .. })));
    }

    #[test]
    fn refuses_a_malformed_expected_hash() {
        assert_eq!(verify_artifact(&b"abc"[..], "ABC", 3), Err(ManifestError::BadExpectedHash));
    }

    #[test]
    fn the_pinned_values_are_well_formed() {
        assert_eq!(ARTIFACT_SHA256.len(), 64);
        assert!(ARTIFACT_URL.ends_with(ARTIFACT_NAME));
        assert!(ARTIFACT_URL.starts_with("https://github.com/trycua/cua/releases/download/"));
        assert!(ARTIFACT_NAME.contains(DRIVER_VERSION));
    }

    #[test]
    fn a_missing_file_is_an_explicit_error() {
        let r = verify_pinned_file(Path::new("/nonexistent/orbit-no-such-file"));
        assert!(matches!(r, Err(ManifestError::Io(_))));
    }
}
