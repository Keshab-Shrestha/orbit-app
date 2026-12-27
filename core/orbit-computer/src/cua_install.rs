//! Stage 5a (ADR-053): install the pinned driver into `<data dir>/driver/<version>/`. This is pure logic with injected parts.
//!
//! Order: show the owner what comes (host, file, size, sha256) and ask, and only after a yes download into a private temp
//! folder inside the data dir (mode 0700). Then check size and sha256, list the archive and refuse a bad path, extract with
//! the system `tar` (no script runs), check the folder layout and the links, check the code signature (team id and bundle id),
//! and rename the folder into place. Every failure removes the temp folder, so no partial file stays.
use crate::cua_install_sys::{tar_extract, tar_list};
use crate::cua_manifest::{
    APP_BUNDLE_ID, ARTIFACT_NAME, ARTIFACT_SHA256, ARTIFACT_SIZE, ARTIFACT_URL, DRIVER_VERSION, ManifestError, TEAM_ID,
    verify_artifact,
};
use std::fmt;
use std::fs::{self, DirBuilder};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

/// Extra bytes that the download cap allows above the pinned size. `verify_artifact` still demands the exact size.
pub const DOWNLOAD_SLACK: u64 = 1024 * 1024;
const APP_NAME: &str = "CuaDriver.app";
const BIN_NAME: &str = "cua-driver";
static COUNTER: AtomicU32 = AtomicU32::new(0);

/// The release that Orbit accepts. Tests build their own value for a test archive.
#[derive(Debug, Clone)]
pub struct Manifest {
    pub version: String,
    pub url: String,
    pub file_name: String,
    pub size: u64,
    pub sha256: String,
    pub team_id: String,
    pub bundle_id: String,
}

impl Manifest {
    pub fn pinned() -> Self {
        Self {
            version: DRIVER_VERSION.into(),
            url: ARTIFACT_URL.into(),
            file_name: ARTIFACT_NAME.into(),
            size: ARTIFACT_SIZE,
            sha256: ARTIFACT_SHA256.into(),
            team_id: TEAM_ID.into(),
            bundle_id: APP_BUNDLE_ID.into(),
        }
    }

    /// The only top-level folder that the archive may hold, like `cua-driver-rs-0.51.5-darwin-arm64`.
    pub fn folder(&self) -> String {
        self.file_name.strip_suffix(".tar.gz").unwrap_or(&self.file_name).to_owned()
    }
}

/// What the owner sees before any byte comes down.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApprovalRequest {
    pub host: String,
    pub file_name: String,
    pub size: u64,
    pub sha256: String,
    pub url: String,
}

pub trait Approver {
    /// Show the request in the native dialog. `true` only for a clear yes.
    fn approve(&self, request: &ApprovalRequest) -> bool;
}

pub trait Downloader {
    /// Write the file at `url` to `dest`. Refuse more than `max_bytes`. Leave no partial file on failure.
    fn download(&self, url: &str, dest: &Path, max_bytes: u64) -> Result<(), String>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignatureInfo {
    pub team_id: String,
    pub identifier: String,
}

pub trait SignatureChecker {
    /// Verify the signature of the app (deep, strict) and return its team id and identifier.
    fn inspect(&self, app: &Path) -> Result<SignatureInfo, String>;
}

#[derive(Debug, PartialEq, Eq)]
pub enum InstallError {
    /// The folder exists. Orbit does not replace it. Delete it first.
    AlreadyInstalled(PathBuf),
    Declined,
    Io(String),
    Download(String),
    Artifact(ManifestError),
    /// The archive holds a path outside the one expected folder.
    UnsafeEntry(String),
    Extract(String),
    BadLayout(String),
    Signature(String),
    WrongSigner { team_id: String, identifier: String },
    NoBinary,
}

impl fmt::Display for InstallError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::AlreadyInstalled(p) => write!(f, "the driver folder {} exists: delete it to install again", p.display()),
            Self::Declined => write!(f, "the owner did not approve the download: nothing was downloaded"),
            Self::Io(e) => write!(f, "install file error: {e}"),
            Self::Download(e) => write!(f, "download failed: {e}"),
            Self::Artifact(e) => write!(f, "{e}"),
            Self::UnsafeEntry(e) => write!(f, "the archive has an unsafe path: {e}"),
            Self::Extract(e) => write!(f, "{e}"),
            Self::BadLayout(e) => write!(f, "the archive layout is not as expected: {e}"),
            Self::Signature(e) => write!(f, "{e}"),
            Self::WrongSigner { team_id, identifier } => {
                write!(f, "the app is signed by team `{team_id}` with identifier `{identifier}`: not the pinned signer")
            }
            Self::NoBinary => write!(f, "the archive has no executable `cua-driver`"),
        }
    }
}

impl std::error::Error for InstallError {}

fn io(e: std::io::Error) -> InstallError {
    InstallError::Io(e.to_string())
}

/// A temp folder inside the data dir (mode 0700). Dropping it removes everything in it.
struct TempDir(PathBuf);

impl TempDir {
    fn new(data_dir: &Path) -> Result<Self, InstallError> {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let path = data_dir.join(format!(".driver-install-{}-{n}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&path).map_err(io)?;
        Ok(Self(path))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn driver_dir(data_dir: &Path, version: &str) -> PathBuf {
    data_dir.join("driver").join(version)
}

fn host_of(url: &str) -> String {
    url.strip_prefix("https://").unwrap_or(url).split('/').next().unwrap_or("").to_owned()
}

/// A member name must stay inside the expected folder: relative, no `..`, first part is the folder.
fn check_entry(name: &str, folder: &str) -> Result<(), InstallError> {
    let bad = || InstallError::UnsafeEntry(name.chars().take(80).collect());
    if name.is_empty() || name.contains('\0') {
        return Err(bad());
    }
    let mut parts = Path::new(name).components();
    match parts.next() {
        Some(Component::Normal(first)) if first == folder => {}
        Some(Component::CurDir) if parts.next().is_some_and(|c| c.as_os_str() == folder) => {}
        _ => return Err(bad()),
    }
    if Path::new(name).components().any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_))) {
        return Err(bad());
    }
    Ok(())
}

/// Every symlink must point inside the tree, by a relative path. Nothing else may sit next to the folder.
fn check_tree(dir: &Path, root: &Path) -> Result<(), InstallError> {
    for entry in fs::read_dir(dir).map_err(io)? {
        let path = entry.map_err(io)?.path();
        let meta = fs::symlink_metadata(&path).map_err(io)?;
        if meta.file_type().is_symlink() {
            let target = fs::read_link(&path).map_err(io)?;
            let mut depth = path.parent().unwrap_or(root).strip_prefix(root).map_or(0, |p| p.components().count()) as i64;
            if target.is_absolute() {
                return Err(InstallError::UnsafeEntry(format!("absolute link {}", path.display())));
            }
            for c in target.components() {
                match c {
                    Component::ParentDir => depth -= 1,
                    Component::Normal(_) => depth += 1,
                    _ => {}
                }
                if depth < 0 {
                    return Err(InstallError::UnsafeEntry(format!("link leaves the folder {}", path.display())));
                }
            }
        } else if meta.is_dir() {
            check_tree(&path, root)?;
        }
    }
    Ok(())
}

/// The install with the pinned release.
pub fn install_driver(
    data_dir: &Path,
    approver: &dyn Approver,
    downloader: &dyn Downloader,
    checker: &dyn SignatureChecker,
) -> Result<PathBuf, InstallError> {
    install_with(&Manifest::pinned(), data_dir, approver, downloader, checker)
}

pub fn install_with(
    m: &Manifest,
    data_dir: &Path,
    approver: &dyn Approver,
    downloader: &dyn Downloader,
    checker: &dyn SignatureChecker,
) -> Result<PathBuf, InstallError> {
    let dest = driver_dir(data_dir, &m.version);
    if dest.exists() {
        return Err(InstallError::AlreadyInstalled(dest));
    }
    let request = ApprovalRequest {
        host: host_of(&m.url),
        file_name: m.file_name.clone(),
        size: m.size,
        sha256: m.sha256.clone(),
        url: m.url.clone(),
    };
    if !approver.approve(&request) {
        return Err(InstallError::Declined);
    }
    let tmp = TempDir::new(data_dir)?;
    let archive = tmp.0.join(&m.file_name);
    downloader.download(&m.url, &archive, m.size + DOWNLOAD_SLACK).map_err(InstallError::Download)?;
    let file = fs::File::open(&archive).map_err(io)?;
    verify_artifact(file, &m.sha256, m.size).map_err(InstallError::Artifact)?;

    let folder = m.folder();
    let names = tar_list(&archive).map_err(InstallError::Extract)?;
    if names.is_empty() {
        return Err(InstallError::BadLayout("the archive is empty".into()));
    }
    names.iter().try_for_each(|n| check_entry(n, &folder))?;
    let out = tmp.0.join("x");
    DirBuilder::new().mode(0o700).create(&out).map_err(io)?;
    tar_extract(&archive, &out).map_err(InstallError::Extract)?;
    let top: Vec<_> = fs::read_dir(&out).map_err(io)?.filter_map(Result::ok).map(|e| e.file_name()).collect();
    if top.len() != 1 || top[0] != *folder {
        return Err(InstallError::BadLayout(format!("expected only the folder {folder}")));
    }
    let root = out.join(&folder);
    check_tree(&root, &root)?;

    let info = checker.inspect(&root.join(APP_NAME)).map_err(InstallError::Signature)?;
    if info.team_id != m.team_id || info.identifier != m.bundle_id {
        return Err(InstallError::WrongSigner { team_id: info.team_id, identifier: info.identifier });
    }
    let bin = fs::symlink_metadata(root.join(BIN_NAME)).map_err(|_| InstallError::NoBinary)?;
    if !bin.is_file() || bin.permissions().mode() & 0o111 == 0 {
        return Err(InstallError::NoBinary);
    }

    fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).map_err(io)?;
    let parent = dest.parent().unwrap_or(data_dir);
    DirBuilder::new().recursive(true).mode(0o700).create(parent).map_err(io)?;
    fs::rename(&root, &dest).map_err(io)?;
    Ok(dest.join(BIN_NAME))
}

/// The installed driver binary, if the folder exists and its signature still checks out. `None` if nothing is installed.
pub fn installed_driver(data_dir: &Path, checker: &dyn SignatureChecker) -> Result<Option<PathBuf>, InstallError> {
    let dir = driver_dir(data_dir, DRIVER_VERSION);
    let bin = dir.join(BIN_NAME);
    if !bin.is_file() {
        return Ok(None);
    }
    let info = checker.inspect(&dir.join(APP_NAME)).map_err(InstallError::Signature)?;
    if info.team_id != TEAM_ID || info.identifier != APP_BUNDLE_ID {
        return Err(InstallError::WrongSigner { team_id: info.team_id, identifier: info.identifier });
    }
    Ok(Some(bin))
}
