//! Community skill files (ADR-090). A hub skill is an own skill (ADR-083) in `<data dir>/skills/hub-<folder>`.
//! Next to `SKILL.md` it has `HUB.json`: `{"repo","folder","version","hash"}`. `hash` is the FNV-1a hash of the text that Orbit stored.
//! If the file text no longer matches `hash`, the owner changed it by hand. The source setting is `<data dir>/hub.json`: `{"repo":"owner/repo"}`.
//! Orbit writes only text that the caller gives. It never runs, reads or follows anything in a downloaded folder.
use crate::{
    Error, Result,
    readers::{SKILL_FILE_MAX, folder_name_ok, read_text},
    skill_files::{BACKUP, FILE, is_real_dir, write_atomic},
};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

pub const HUB_SKILLS_MAX: usize = 30;
/// A hub folder name is at most 60 characters, so that `hub-<folder>` is a valid own folder (64).
pub const HUB_FOLDER_MAX: usize = 60;
const PREFIX: &str = "hub-";
const META: &str = "HUB.json";
const REPO_PART_MAX: usize = 100;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
const VERSION_LEN: usize = 7;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HubInstall {
    pub repo: String,
    pub folder: String,
    pub version: String,
    pub hash: String,
    /// The text of `SKILL.md` as it is on disk now.
    pub text: String,
    pub hand_edited: bool,
}

#[derive(Serialize, Deserialize)]
struct Meta {
    repo: String,
    folder: String,
    version: String,
    hash: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Source {
    repo: String,
}

/// FNV-1a, 64 bit, as 16 hex digits.
pub fn fnv_hex(text: &str) -> String {
    let hash = text.bytes().fold(FNV_OFFSET, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(FNV_PRIME));
    format!("{hash:016x}")
}

/// The first 7 hex digits of the hash: the version that the page shows.
pub fn version_of(text: &str) -> String {
    fnv_hex(text)[..VERSION_LEN].to_owned()
}

fn repo_part_ok(part: &str) -> bool {
    !part.is_empty() && part.len() <= REPO_PART_MAX && part != "." && part != ".." && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

/// `owner/repo`: two parts of letters, digits, `_`, `.` and `-`. Orbit builds a web address from this text, so nothing else passes.
pub fn repo_ok(repo: &str) -> bool {
    repo.split_once('/').is_some_and(|(owner, name)| repo_part_ok(owner) && repo_part_ok(name))
}

fn own_folder(folder: &str) -> String {
    format!("{PREFIX}{folder}")
}

fn hub_folder_ok(folder: &str) -> bool {
    folder.len() <= HUB_FOLDER_MAX && folder_name_ok(folder)
}

fn not_found() -> Error {
    Error::NotFound { what: "skill" }
}

/// Does `<root>/<folder>` hold a `HUB.json` that is a real file?
pub(crate) fn is_hub_folder(root: &Path, folder: &str) -> bool {
    folder.starts_with(PREFIX) && fs::symlink_metadata(root.join(folder).join(META)).is_ok_and(|meta| meta.is_file())
}

fn read_install(root: &Path, folder: &str) -> Option<HubInstall> {
    if !hub_folder_ok(folder) {
        return None;
    }
    let dir = root.join(own_folder(folder));
    if !is_real_dir(&dir) {
        return None;
    }
    let meta: Meta = serde_json::from_str(&read_text(&dir.join(META))?).ok()?;
    let text = read_text(&dir.join(FILE))?;
    if meta.folder != folder || !repo_ok(&meta.repo) {
        return None;
    }
    let hand_edited = fnv_hex(&text) != meta.hash;
    Some(HubInstall { repo: meta.repo, folder: meta.folder, version: meta.version, hash: meta.hash, text, hand_edited })
}

/// Installed hub skills, sorted by folder. A missing root gives an empty list.
pub fn list_hub_installs(root: &Path) -> Vec<HubInstall> {
    let Ok(entries) = fs::read_dir(root) else { return Vec::new() };
    let mut folders: Vec<String> =
        entries.filter_map(std::result::Result::ok).filter_map(|e| e.file_name().into_string().ok()).filter_map(|n| n.strip_prefix(PREFIX).map(str::to_owned)).collect();
    folders.sort();
    folders.iter().filter_map(|folder| read_install(root, folder)).collect()
}

fn check_text(text: &str) -> Result<()> {
    if text.len() as u64 > SKILL_FILE_MAX || text.contains('\0') {
        return Err(Error::invalid("body", "the skill file is larger than 64 KiB or holds a null byte"));
    }
    Ok(())
}

fn write_meta(dir: &Path, repo: &str, folder: &str, text: &str) -> Result<()> {
    let meta = Meta { repo: repo.to_owned(), folder: folder.to_owned(), version: version_of(text), hash: fnv_hex(text) };
    let json = serde_json::to_string(&meta).map_err(|_| Error::invalid("body", "the hub note did not encode"))?;
    write_atomic(&dir.join(META), &json)
}

/// Write `text` exactly as `SKILL.md` of the new own skill `hub-<folder>`. Refuses when 30 hub skills exist or the folder exists.
pub fn install_hub_skill(root: &Path, folder: &str, repo: &str, text: &str) -> Result<HubInstall> {
    if !hub_folder_ok(folder) || !repo_ok(repo) {
        return Err(Error::invalid("id", "not a hub skill name"));
    }
    check_text(text)?;
    if list_hub_installs(root).len() >= HUB_SKILLS_MAX {
        return Err(Error::conflict("limit_reached", format!("Orbit installs at most {HUB_SKILLS_MAX} hub skills. Uninstall one first.")));
    }
    let dir = root.join(own_folder(folder));
    crate::private_fs::directory().recursive(true).create(root)?;
    // `create` fails when the folder exists, also when it is a link: no overwrite, no follow.
    match crate::private_fs::directory().create(&dir) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(Error::conflict("skill_exists", "a skill with this folder exists already"));
        }
        Err(err) => return Err(err.into()),
    }
    let written = write_atomic(&dir.join(FILE), text).and_then(|()| write_meta(&dir, repo, folder, text));
    if let Err(err) = written {
        let _ = fs::remove_dir_all(&dir);
        return Err(err);
    }
    read_install(root, folder).ok_or_else(not_found)
}

fn hand_edit_check(install: &HubInstall, force: bool) -> Result<()> {
    if install.hand_edited && !force {
        return Err(Error::conflict("hand_edited", "you changed this skill by hand; use force to drop your changes"));
    }
    Ok(())
}

/// Replace the text of an installed hub skill. Refuses a hand-edited skill unless `force`. The old text goes to `SKILL.backup.md`.
pub fn update_hub_skill(root: &Path, folder: &str, repo: &str, text: &str, force: bool) -> Result<HubInstall> {
    let current = read_install(root, folder).ok_or_else(not_found)?;
    hand_edit_check(&current, force)?;
    check_text(text)?;
    let dir = root.join(own_folder(folder));
    if current.text != text {
        write_atomic(&dir.join(BACKUP), &current.text)?;
    }
    write_atomic(&dir.join(FILE), text)?;
    write_meta(&dir, repo, folder, text)?;
    read_install(root, folder).ok_or_else(not_found)
}

/// Remove an installed hub skill. Refuses a hand-edited skill unless `force`. Gives the skill as it was.
pub fn uninstall_hub_skill(root: &Path, folder: &str, force: bool) -> Result<HubInstall> {
    let current = read_install(root, folder).ok_or_else(not_found)?;
    hand_edit_check(&current, force)?;
    fs::remove_dir_all(root.join(own_folder(folder)))?;
    Ok(current)
}

/// The repo in `<data dir>/hub.json`. A missing, broken or invalid file gives `None`.
pub fn read_hub_source(path: &Path) -> Option<String> {
    let source: Source = serde_json::from_str(&read_text(path)?).ok()?;
    repo_ok(&source.repo).then_some(source.repo)
}

pub fn write_hub_source(path: &Path, repo: &str) -> Result<()> {
    if !repo_ok(repo) {
        return Err(Error::invalid("repo", "use the form owner/repo"));
    }
    let json = serde_json::to_string(&Source { repo: repo.to_owned() }).map_err(|_| Error::invalid("repo", "did not encode"))?;
    write_atomic(path, &json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    const TEXT: &str = "---\nname: Alpha\ndescription: d\n---\n\nbody\n";

    #[test]
    fn fnv_matches_known_values() {
        assert_eq!(fnv_hex(""), "cbf29ce484222325");
        assert_eq!(fnv_hex("a"), "af63dc4c8601ec8c");
        assert_eq!(version_of("a"), "af63dc4");
    }

    #[test]
    fn repo_names_are_checked() {
        for ok in ["a/b", "Open-Source/skills_1.x", &format!("{0}/{0}", "a".repeat(100))] {
            assert!(repo_ok(ok), "{ok}");
        }
        let long = format!("a/{}", "b".repeat(101));
        for bad in ["", "a", "a/", "/b", "a/b/c", "a b/c", "a/../b", "../b", "a/..", "a/b?x=1", "a/b#", "a\\b/c", &long, "é/b"] {
            assert!(!repo_ok(bad), "{bad}");
        }
    }

    #[test]
    fn source_round_trips_privately_and_bad_values_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("hub.json");
        assert_eq!(read_hub_source(&path), None);
        write_hub_source(&path, "me/skills").unwrap();
        assert_eq!(read_hub_source(&path).as_deref(), Some("me/skills"));
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(matches!(write_hub_source(&path, "bad"), Err(Error::Invalid { .. })));
        fs::write(&path, r#"{"repo":"x/y","more":1}"#).unwrap();
        assert_eq!(read_hub_source(&path), None, "unknown field");
        fs::write(&path, "not json").unwrap();
        assert_eq!(read_hub_source(&path), None);
    }

    #[test]
    fn install_update_uninstall_keep_the_hand_edit_rule() {
        let root = tempfile::tempdir().unwrap();
        let installed = install_hub_skill(root.path(), "alpha", "me/skills", TEXT).unwrap();
        assert_eq!((installed.version.as_str(), installed.hand_edited, installed.text.as_str()), (version_of(TEXT).as_str(), false, TEXT));
        assert!(is_hub_folder(root.path(), "hub-alpha"));
        let own = crate::list_own_skills(root.path());
        assert_eq!((own.len(), own[0].id.as_str(), own[0].hub), (1, "own:hub-alpha", true));
        assert_eq!(fs::metadata(root.path().join("hub-alpha/HUB.json")).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(matches!(install_hub_skill(root.path(), "alpha", "me/skills", TEXT), Err(Error::Conflict { code: "skill_exists", .. })));

        fs::write(root.path().join("hub-alpha/SKILL.md"), "mine").unwrap();
        assert!(list_hub_installs(root.path())[0].hand_edited);
        assert!(matches!(uninstall_hub_skill(root.path(), "alpha", false), Err(Error::Conflict { code: "hand_edited", .. })));
        assert!(matches!(update_hub_skill(root.path(), "alpha", "me/skills", "new", false), Err(Error::Conflict { code: "hand_edited", .. })));
        let updated = update_hub_skill(root.path(), "alpha", "me/skills", "new text", true).unwrap();
        assert_eq!((updated.text.as_str(), updated.hand_edited), ("new text", false));
        assert_eq!(fs::read_to_string(root.path().join("hub-alpha/SKILL.backup.md")).unwrap(), "mine");
        uninstall_hub_skill(root.path(), "alpha", false).unwrap();
        assert!(!root.path().join("hub-alpha").exists());
        assert!(matches!(uninstall_hub_skill(root.path(), "alpha", true), Err(Error::NotFound { .. })));
    }

    #[test]
    fn limit_bad_names_and_big_text_are_refused() {
        let root = tempfile::tempdir().unwrap();
        for n in 0..HUB_SKILLS_MAX {
            install_hub_skill(root.path(), &format!("s{n}"), "me/skills", TEXT).unwrap();
        }
        assert!(matches!(install_hub_skill(root.path(), "extra", "me/skills", TEXT), Err(Error::Conflict { code: "limit_reached", .. })));
        let other = tempfile::tempdir().unwrap();
        for folder in ["", "..", "a/b", ".x", &"a".repeat(61)] {
            assert!(matches!(install_hub_skill(other.path(), folder, "me/skills", TEXT), Err(Error::Invalid { .. })), "{folder}");
        }
        assert!(matches!(install_hub_skill(other.path(), "a", "bad", TEXT), Err(Error::Invalid { .. })));
        let big = "x".repeat(SKILL_FILE_MAX as usize + 1);
        assert!(matches!(install_hub_skill(other.path(), "a", "me/skills", &big), Err(Error::Invalid { .. })));
        assert!(!other.path().join("hub-a").exists());
    }
}

#[cfg(target_os = "macos")]
pub fn review_hub_change(root:&Path, folder:&str, remote:Option<(&str,&str)>, expected:Option<(&str,&str,&str)>) -> Result<(String,String,String)> {
    static LOCK:std::sync::Mutex<()>=std::sync::Mutex::new(());
    let _guard=LOCK.lock().map_err(|_|Error::conflict("busy","reopen skill review"))?;
    let current=read_install(root,folder).ok_or_else(not_found)?;
    hand_edit_check(&current,false)?;
    let stale=||Error::conflict("skill_changed","Skill or source changed. Review again.");
    let next=match remote {
        Some((repo,text)) if repo==current.repo=>text.to_owned(),
        Some(_)=>return Err(stale()),
        None=>read_text(&root.join(own_folder(folder)).join(BACKUP)).ok_or_else(not_found)?,
    };
    check_text(&next)?;
    if let Some((repo,before,after))=expected {
        if current.repo!=repo || current.text!=before || next!=after || next==current.text {return Err(stale());}
        update_hub_skill(root,folder,repo,&next,false)?;
    }
    Ok((current.repo,current.text,next))
}

#[cfg(all(test,target_os="macos"))]
#[test]
fn reviewed_upgrade_refuses_drift_and_restores_without_network(){
    let dir=tempfile::tempdir().unwrap();
    let root=dir.path();
    let repo="owner/skills";
    install_hub_skill(root,"docs",repo,"first").unwrap();
    let review=Some((repo,"first","next"));
    assert!(review_hub_change(root,"docs",Some((repo,"changed")),review).is_err());
    assert!(review_hub_change(root,"docs",Some(("other/skills","next")),review).is_err());
    review_hub_change(root,"docs",Some((repo,"next")),review).unwrap();
    review_hub_change(root,"docs",None,Some((repo,"next","first"))).unwrap();
    assert_eq!(read_install(root,"docs").unwrap().text,"first");
    fs::write(root.join("hub-docs/SKILL.md"),"local edits").unwrap();
    assert!(review_hub_change(root,"docs",None,review).is_err());
}
