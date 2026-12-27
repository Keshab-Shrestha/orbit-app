//! Installer tests. A fake downloader, a fake approver and a fake signature checker stand in for the network, the owner and
//! `codesign`. The archives are small test files built here. They use the system `tar` and `gzip` only. The real driver never runs.
use crate::cua_install::{
    ApprovalRequest, Approver, DOWNLOAD_SLACK, Downloader, InstallError, Manifest, SignatureChecker, SignatureInfo, install_with, installed_driver,
};
use crate::cua_manifest::{APP_BUNDLE_ID, DRIVER_VERSION, ManifestError, TEAM_ID};
use sha2::{Digest, Sha256};
use std::cell::{Cell, RefCell};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

const FOLDER: &str = "cua-driver-rs-0.0.0-test";

struct Env {
    root: PathBuf,
    data: PathBuf,
}

impl Env {
    fn new(tag: &str) -> Self {
        let root = std::env::temp_dir().join(format!("orbit-install-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let data = root.join("data");
        std::fs::create_dir_all(&data).unwrap();
        Self { root, data }
    }
    fn data_entries(&self) -> Vec<String> {
        std::fs::read_dir(&self.data).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect()
    }
}

impl Drop for Env {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

enum Kind<'a> {
    File(&'a [u8]),
    Exec(&'a [u8]),
    Symlink(&'a str),
}

/// A ustar archive with exactly the given names. This can hold a name like `../x` that `tar -c` would refuse to write.
fn raw_tar(entries: &[(&str, Kind)]) -> Vec<u8> {
    let mut out = Vec::new();
    for (name, kind) in entries {
        let (mode, flag, data, link): (&str, u8, &[u8], &str) = match kind {
            Kind::File(d) => ("0000644", b'0', d, ""),
            Kind::Exec(d) => ("0000755", b'0', d, ""),
            Kind::Symlink(t) => ("0000777", b'2', &[], t),
        };
        let mut h = [0u8; 512];
        h[..name.len()].copy_from_slice(name.as_bytes());
        h[100..107].copy_from_slice(mode.as_bytes());
        h[108..115].copy_from_slice(b"0000000");
        h[116..123].copy_from_slice(b"0000000");
        h[124..135].copy_from_slice(format!("{:011o}", data.len()).as_bytes());
        h[136..147].copy_from_slice(b"00000000000");
        h[156] = flag;
        h[157..157 + link.len()].copy_from_slice(link.as_bytes());
        h[257..263].copy_from_slice(b"ustar\0");
        h[263..265].copy_from_slice(b"00");
        h[148..156].fill(b' ');
        let sum: u32 = h.iter().map(|b| u32::from(*b)).sum();
        h[148..155].copy_from_slice(format!("{sum:06o}\0").as_bytes());
        h[155] = b' ';
        out.extend_from_slice(&h);
        out.extend_from_slice(data);
        out.resize(out.len().div_ceil(512) * 512, 0);
    }
    out.extend_from_slice(&[0u8; 1024]);
    out
}

fn gzip(tar: &[u8], dir: &Path) -> Vec<u8> {
    let plain = dir.join("plain.tar");
    std::fs::write(&plain, tar).unwrap();
    let out = Command::new("/usr/bin/gzip").arg("-c").arg(&plain).output().unwrap();
    assert!(out.status.success());
    out.stdout
}

fn good_entries() -> Vec<(String, Vec<u8>, bool)> {
    vec![
        (format!("{FOLDER}/cua-driver"), b"#!/bin/sh\n".to_vec(), true),
        (format!("{FOLDER}/LICENSE"), b"MIT".to_vec(), false),
        (format!("{FOLDER}/CuaDriver.app/Contents/Info.plist"), b"<plist/>".to_vec(), false),
    ]
}

fn archive_of(env: &Env, entries: &[(String, Vec<u8>, bool)]) -> Vec<u8> {
    let list: Vec<(&str, Kind)> =
        entries.iter().map(|(n, d, x)| (n.as_str(), if *x { Kind::Exec(d) } else { Kind::File(d) })).collect();
    gzip(&raw_tar(&list), &env.root)
}

fn manifest_for(bytes: &[u8]) -> Manifest {
    Manifest {
        version: "0.0.0-test".into(),
        url: "https://example.invalid/releases/cua-driver-rs-0.0.0-test.tar.gz".into(),
        file_name: format!("{FOLDER}.tar.gz"),
        size: bytes.len() as u64,
        sha256: Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect(),
        team_id: "TEAM123456".into(),
        bundle_id: "com.example.driver".into(),
    }
}

struct Yes(bool, RefCell<Vec<ApprovalRequest>>);
impl Approver for Yes {
    fn approve(&self, r: &ApprovalRequest) -> bool {
        self.1.borrow_mut().push(r.clone());
        self.0
    }
}

struct Fake {
    bytes: Vec<u8>,
    fail: bool,
    calls: Cell<u32>,
    max: Cell<u64>,
}
impl Fake {
    fn new(bytes: Vec<u8>) -> Self {
        Self { bytes, fail: false, calls: Cell::new(0), max: Cell::new(0) }
    }
}
impl Downloader for Fake {
    fn download(&self, _url: &str, dest: &Path, max_bytes: u64) -> Result<(), String> {
        self.calls.set(self.calls.get() + 1);
        self.max.set(max_bytes);
        std::fs::write(dest, &self.bytes[..self.bytes.len() / 2]).unwrap(); // a partial file first
        if self.fail {
            return Err("network lost".into());
        }
        std::fs::write(dest, &self.bytes).unwrap();
        Ok(())
    }
}

struct Sig(Result<SignatureInfo, String>);
impl SignatureChecker for Sig {
    fn inspect(&self, _app: &Path) -> Result<SignatureInfo, String> {
        self.0.clone()
    }
}

fn good_sig() -> Sig {
    Sig(Ok(SignatureInfo { team_id: "TEAM123456".into(), identifier: "com.example.driver".into() }))
}

fn run(env: &Env, bytes: Vec<u8>, m: &Manifest, sig: &Sig) -> (Result<PathBuf, InstallError>, Fake, Yes) {
    let dl = Fake::new(bytes);
    let yes = Yes(true, RefCell::new(vec![]));
    let r = install_with(m, &env.data, &yes, &dl, sig);
    (r, dl, yes)
}

#[test]
fn a_good_archive_installs_atomically_with_private_modes() {
    let env = Env::new("good");
    let bytes = archive_of(&env, &good_entries());
    let m = manifest_for(&bytes);
    let (r, dl, yes) = run(&env, bytes, &m, &good_sig());
    let bin = r.expect("install");
    assert_eq!(bin, env.data.join("driver/0.0.0-test/cua-driver"));
    assert!(bin.is_file() && std::fs::metadata(&bin).unwrap().permissions().mode() & 0o100 != 0);
    assert_eq!(std::fs::metadata(env.data.join("driver")).unwrap().permissions().mode() & 0o777, 0o700);
    assert_eq!(std::fs::metadata(env.data.join("driver/0.0.0-test")).unwrap().permissions().mode() & 0o777, 0o700);
    assert_eq!(env.data_entries(), ["driver"], "no temp folder stays");
    let asked = yes.1.borrow();
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].host, "example.invalid");
    assert_eq!(asked[0].file_name, m.file_name);
    assert_eq!((asked[0].size, asked[0].sha256.as_str()), (m.size, m.sha256.as_str()));
    assert_eq!(dl.calls.get(), 1);
    assert_eq!(dl.max.get(), m.size + DOWNLOAD_SLACK);
}

#[test]
fn without_approval_nothing_downloads_and_nothing_is_created() {
    let env = Env::new("decline");
    let bytes = archive_of(&env, &good_entries());
    let m = manifest_for(&bytes);
    let dl = Fake::new(bytes);
    let no = Yes(false, RefCell::new(vec![]));
    assert_eq!(install_with(&m, &env.data, &no, &dl, &good_sig()), Err(InstallError::Declined));
    assert_eq!(dl.calls.get(), 0);
    assert!(env.data_entries().is_empty());
}

#[test]
fn a_wrong_sha_or_size_is_refused_and_cleaned_up() {
    let env = Env::new("sha");
    let bytes = archive_of(&env, &good_entries());
    let mut m = manifest_for(&bytes);
    m.sha256 = "0".repeat(64);
    let (r, ..) = run(&env, bytes.clone(), &m, &good_sig());
    assert!(matches!(r, Err(InstallError::Artifact(ManifestError::HashMismatch { .. }))), "{r:?}");
    assert!(env.data_entries().is_empty(), "partial files removed");
    for delta in [1i64, -1] {
        let mut m = manifest_for(&bytes);
        m.size = (m.size as i64 + delta) as u64;
        let (r, ..) = run(&env, bytes.clone(), &m, &good_sig());
        assert!(matches!(r, Err(InstallError::Artifact(ManifestError::SizeMismatch { .. }))), "{r:?}");
        assert!(env.data_entries().is_empty());
    }
}

#[test]
fn a_failed_download_leaves_no_partial_file() {
    let env = Env::new("dlfail");
    let bytes = archive_of(&env, &good_entries());
    let m = manifest_for(&bytes);
    let mut dl = Fake::new(bytes);
    dl.fail = true;
    let r = install_with(&m, &env.data, &Yes(true, RefCell::new(vec![])), &dl, &good_sig());
    assert_eq!(r, Err(InstallError::Download("network lost".into())));
    assert!(env.data_entries().is_empty());
}

#[test]
fn a_wrong_signer_or_a_failed_check_is_refused() {
    let env = Env::new("signer");
    let bytes = archive_of(&env, &good_entries());
    let m = manifest_for(&bytes);
    for sig in [
        Sig(Ok(SignatureInfo { team_id: "OTHER00000".into(), identifier: "com.example.driver".into() })),
        Sig(Ok(SignatureInfo { team_id: "TEAM123456".into(), identifier: "com.evil.driver".into() })),
    ] {
        let (r, ..) = run(&env, bytes.clone(), &m, &sig);
        assert!(matches!(r, Err(InstallError::WrongSigner { .. })), "{r:?}");
        assert!(env.data_entries().is_empty());
    }
    let (r, ..) = run(&env, bytes, &m, &Sig(Err("the code signature is not valid".into())));
    assert!(matches!(r, Err(InstallError::Signature(_))));
    assert!(env.data_entries().is_empty());
}

#[test]
fn a_path_that_escapes_the_folder_is_refused_before_extraction() {
    let env = Env::new("escape");
    for bad in ["../escape.txt", "/tmp/orbit-escape.txt", "other-folder/x", "cua-driver-rs-0.0.0-test/../../escape.txt", "x"] {
        let mut entries = good_entries();
        entries.push((bad.to_owned(), b"evil".to_vec(), false));
        let bytes = archive_of(&env, &entries);
        let m = manifest_for(&bytes);
        let (r, ..) = run(&env, bytes, &m, &good_sig());
        assert!(matches!(r, Err(InstallError::UnsafeEntry(_))), "{bad}: {r:?}");
        assert!(env.data_entries().is_empty());
        assert!(!env.root.join("escape.txt").exists() && !Path::new("/tmp/orbit-escape.txt").exists());
    }
}

#[test]
fn a_link_that_leaves_the_folder_is_refused() {
    let env = Env::new("link");
    for target in ["../outside", "/etc/passwd", "a/../../outside"] {
        let list: Vec<(String, Kind)> = vec![
            (format!("{FOLDER}/cua-driver"), Kind::Exec(b"x")),
            (format!("{FOLDER}/CuaDriver.app/Contents/Info.plist"), Kind::File(b"x")),
            (format!("{FOLDER}/evil"), Kind::Symlink(target)),
        ];
        let refs: Vec<(&str, Kind)> = list.into_iter().map(|(n, k)| (Box::leak(n.into_boxed_str()) as &str, k)).collect();
        let bytes = gzip(&raw_tar(&refs), &env.root);
        let m = manifest_for(&bytes);
        let (r, ..) = run(&env, bytes, &m, &good_sig());
        assert!(matches!(r, Err(InstallError::UnsafeEntry(_))), "{target}: {r:?}");
        assert!(env.data_entries().is_empty());
    }
}

#[test]
fn an_archive_without_the_binary_is_refused() {
    let env = Env::new("nobin");
    let entries = vec![(format!("{FOLDER}/CuaDriver.app/Contents/Info.plist"), b"x".to_vec(), false)];
    let bytes = archive_of(&env, &entries);
    let m = manifest_for(&bytes);
    let (r, ..) = run(&env, bytes, &m, &good_sig());
    assert_eq!(r, Err(InstallError::NoBinary));
    assert!(env.data_entries().is_empty());
}

#[test]
fn an_existing_folder_is_not_replaced_and_nothing_is_asked() {
    let env = Env::new("exists");
    let bytes = archive_of(&env, &good_entries());
    let m = manifest_for(&bytes);
    std::fs::create_dir_all(env.data.join("driver/0.0.0-test")).unwrap();
    let (r, dl, yes) = run(&env, bytes, &m, &good_sig());
    assert!(matches!(r, Err(InstallError::AlreadyInstalled(_))));
    assert_eq!((dl.calls.get(), yes.1.borrow().len()), (0, 0));
}

#[test]
fn an_installed_driver_is_found_only_with_the_pinned_signer() {
    let env = Env::new("found");
    let pinned = Sig(Ok(SignatureInfo { team_id: TEAM_ID.into(), identifier: APP_BUNDLE_ID.into() }));
    assert_eq!(installed_driver(&env.data, &pinned), Ok(None));
    let dir = env.data.join("driver").join(DRIVER_VERSION);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("cua-driver"), b"x").unwrap();
    assert_eq!(installed_driver(&env.data, &pinned), Ok(Some(dir.join("cua-driver"))));
    let other = Sig(Ok(SignatureInfo { team_id: "OTHER00000".into(), identifier: APP_BUNDLE_ID.into() }));
    assert!(matches!(installed_driver(&env.data, &other), Err(InstallError::WrongSigner { .. })));
}

#[test]
fn the_pinned_manifest_names_the_expected_folder() {
    assert_eq!(Manifest::pinned().folder(), "cua-driver-rs-0.51.5-darwin-arm64");
}
