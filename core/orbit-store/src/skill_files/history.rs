//! Previous revisions live beside their skill and leave the assignment ID and provenance intact.
use super::*;
use serde::Serialize;
use std::{hash::{DefaultHasher, Hash, Hasher}, io::ErrorKind, path::PathBuf, time::UNIX_EPOCH};

const HISTORY: &str = ".orbit-history";
const LEGACY: &str = "legacy";
const LEGACY_FILE: &str = "legacy.md";

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct SkillText {
    pub name: String,
    pub description: String,
    pub body: String,
}

impl SkillText {
    pub(super) fn parse(folder: &str, text: &str) -> Self {
        let block = front_matter(text);
        Self {
            name: block.and_then(|b| front_value(b, "name", NAME_MAX)).unwrap_or_else(|| folder.to_owned()),
            description: block.and_then(|b| front_value(b, "description", DESCRIPTION_MAX)).unwrap_or_default(),
            body: strip_front_matter(text).trim_end().to_owned(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillVersion {
    pub id: String,
    /// Time Orbit saved the next revision, making this revision historical.
    pub superseded_at: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillVersionComparison {
    pub current: SkillText,
    pub previous: SkillText,
    pub current_token: String,
}

struct History<'a> {
    dir: &'a Path,
    folder: &'a str,
    current: String,
    /// A failed or interrupted save can leave a snapshot identical to the current file.
    staged: Option<u64>,
    versions: Vec<(u64, Option<u64>)>,
}

fn snapshot_path(dir: &Path, version: u64) -> PathBuf {
    dir.join(HISTORY).join(format!("{version}.md"))
}

impl<'a> History<'a> {
    fn open(dir: &'a Path, folder: &'a str) -> Result<Self> {
        let current = read_text(&dir.join(FILE)).ok_or_else(not_found)?;
        let history = dir.join(HISTORY);
        let entries = match fs::symlink_metadata(&history) {
            Ok(meta) if meta.is_dir() => Some(fs::read_dir(&history)?),
            Ok(_) => return Err(Error::conflict("skill_history_unavailable", "The skill history folder is invalid.")),
            Err(err) if err.kind() == ErrorKind::NotFound => None,
            Err(err) => return Err(err.into()),
        };
        let mut versions = Vec::new();
        for entry in entries.into_iter().flatten() {
            let entry = entry?;
            let name = entry.file_name();
            let Some(stem) = name.to_str().and_then(|name| name.strip_suffix(".md")) else { continue };
            let Ok(version) = stem.parse::<u64>() else { continue };
            if version == 0 || version.to_string() != stem || !entry.file_type()?.is_file() { continue; }
            let at = entry.metadata()?.modified().ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|elapsed| elapsed.as_millis() as u64);
            versions.push((version, at));
        }
        versions.sort_unstable_by_key(|(version, _)| std::cmp::Reverse(*version));
        let staged = versions.first().map(|(version, _)| *version)
            .filter(|version| read_text(&snapshot_path(dir, *version)).as_deref() == Some(current.as_str()));
        if staged.is_some() { versions.remove(0); }
        Ok(Self { dir, folder, current, staged, versions })
    }

    fn legacy(&self) -> Option<String> {
        let dir = self.dir.join(HISTORY);
        read_text(&dir.join(LEGACY_FILE)).or_else(|| {
            (self.versions.is_empty() && self.staged.is_none()).then(|| read_text(&self.dir.join(BACKUP))).flatten()
        })
    }

    fn token(&self) -> String {
        let mut hash = DefaultHasher::new();
        self.current.hash(&mut hash);
        self.versions.first().map(|(version, _)| *version).hash(&mut hash);
        format!("{:016x}", hash.finish())
    }

    fn revision(&self, id: &str) -> Result<String> {
        if id == LEGACY {
            let body = self.legacy().ok_or_else(version_not_found)?;
            let current = SkillText::parse(self.folder, &self.current);
            return compose(&current.name, &current.description, &body);
        }
        let version = id.parse::<u64>().ok().filter(|version| version.to_string() == id)
            .filter(|version| self.versions.iter().any(|(stored, _)| stored == version))
            .ok_or_else(version_not_found)?;
        read_text(&snapshot_path(self.dir, version)).ok_or_else(version_not_found)
    }

    fn save(&self, file: &str) -> Result<()> {
        if file == self.current { return Ok(()); }
        let history = self.dir.join(HISTORY);
        if !is_real_dir(&history) {
            crate::private_fs::directory().create(&history)?;
        }
        let legacy_path = history.join(LEGACY_FILE);
        if read_text(&legacy_path).is_none() && let Some(body) = self.legacy() {
            write_atomic(&legacy_path, &body)?;
        }
        let version = self.staged.or_else(|| self.versions.first().map_or(Some(1), |(version, _)| version.checked_add(1)))
            .ok_or_else(|| Error::conflict("skill_history_full", "The skill has reached its version limit."))?;
        write_atomic(&snapshot_path(self.dir, version), &self.current)?;
        write_current(self.dir, self.folder, &self.current, file)
    }
}

fn version_not_found() -> Error {
    Error::NotFound { what: "skill version" }
}

fn write_current(dir: &Path, folder: &str, old: &str, file: &str) -> Result<()> {
    let previous = SkillText::parse(folder, old);
    if previous.body != SkillText::parse(folder, file).body {
        write_atomic(&dir.join(BACKUP), &previous.body)?;
    }
    write_atomic(&dir.join(FILE), file)
}

pub(super) fn save(dir: &Path, folder: &str, file: &str, hub: bool) -> Result<()> {
    if hub {
        let old = read_text(&dir.join(FILE)).ok_or_else(not_found)?;
        return write_current(dir, folder, &old, file);
    }
    History::open(dir, folder)?.save(file)
}

fn personal_folder(root: &Path, id: &str) -> Result<(PathBuf, String)> {
    let folder = folder_of(id).ok_or_else(not_found)?;
    let dir = root.join(folder);
    if !is_real_dir(&dir) || crate::hub_files::is_hub_folder(root, folder) {
        return Err(not_found());
    }
    Ok((dir, folder.to_owned()))
}

pub(crate) fn list(root: &Path, id: &str) -> Result<Vec<SkillVersion>> {
    let (dir, folder) = personal_folder(root, id)?;
    let history = History::open(&dir, &folder)?;
    let legacy = history.legacy().is_some();
    let mut versions: Vec<_> = history.versions.into_iter().map(|(version, at)| SkillVersion {
        id: version.to_string(), superseded_at: at,
    }).collect();
    if legacy { versions.push(SkillVersion { id: LEGACY.into(), superseded_at: None }); }
    Ok(versions)
}

pub(crate) fn compare(root: &Path, id: &str, version: &str) -> Result<SkillVersionComparison> {
    let (dir, folder) = personal_folder(root, id)?;
    let history = History::open(&dir, &folder)?;
    let previous = history.revision(version)?;
    Ok(SkillVersionComparison {
        current: SkillText::parse(&folder, &history.current),
        previous: SkillText::parse(&folder, &previous),
        current_token: history.token(),
    })
}

pub(crate) fn restore(root: &Path, id: &str, version: &str, token: &str, validate: impl FnOnce(&SkillText) -> Result<()>) -> Result<OwnSkill> {
    let (dir, folder) = personal_folder(root, id)?;
    let history = History::open(&dir, &folder)?;
    if history.token() != token {
        return Err(Error::conflict("skill_version_changed", "This skill changed while you were reviewing it. Compare the versions again."));
    }
    let file = history.revision(version)?;
    let text = SkillText::parse(&folder, &file);
    validate(&text)?;
    if text != SkillText::parse(&folder, &history.current) {
        history.save(&file)?;
    }
    read_one(root, &folder).ok_or_else(not_found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_backup_is_retained_and_restores_only_instructions() {
        let root = tempfile::tempdir().unwrap();
        let skill = create_own_skill(root.path(), NewOwnSkill {
            name: "Checklist".into(), description: "Current description".into(), body: "Current instructions".into(), source_ref: None,
        }).unwrap();
        write_atomic(&root.path().join("checklist").join(BACKUP), "---\nLegacy instructions").unwrap();
        assert_eq!(list(root.path(), &skill.id).unwrap()[0].id, LEGACY);
        update_own_skill(root.path(), &skill.id, OwnSkillPatch { body: Some("Third instructions".into()), ..Default::default() }).unwrap();
        let comparison = compare(root.path(), &skill.id, LEGACY).unwrap();
        assert_eq!(comparison.previous.body, "---\nLegacy instructions");
        assert_eq!(comparison.previous.description, skill.description);
        let restored = restore(root.path(), &skill.id, LEGACY, &comparison.current_token, |_| Ok(())).unwrap();
        assert_eq!(restored.body, "---\nLegacy instructions");
        assert_eq!(restored.description, skill.description);
    }

    #[test]
    fn an_interrupted_snapshot_is_not_listed_and_the_next_save_reuses_its_slot() {
        let root = tempfile::tempdir().unwrap();
        let skill = create_own_skill(root.path(), NewOwnSkill {
            name: "Checklist".into(), description: "".into(), body: "Current instructions".into(), source_ref: None,
        }).unwrap();
        let dir = root.path().join("checklist");
        fs::create_dir(dir.join(HISTORY)).unwrap();
        write_atomic(&snapshot_path(&dir, 1), &read_text(&dir.join(FILE)).unwrap()).unwrap();
        assert!(list(root.path(), &skill.id).unwrap().is_empty());
        assert!(compare(root.path(), &skill.id, "../SKILL").is_err());
        update_own_skill(root.path(), &skill.id, OwnSkillPatch { body: Some("New instructions".into()), ..Default::default() }).unwrap();
        assert_eq!(list(root.path(), &skill.id).unwrap().iter().map(|v| v.id.as_str()).collect::<Vec<_>>(), ["1"]);
        assert_eq!(compare(root.path(), &skill.id, "1").unwrap().previous.body, skill.body);
    }
}
