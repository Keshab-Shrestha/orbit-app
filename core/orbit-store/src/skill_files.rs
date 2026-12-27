//! Own skills (ADR-083). Orbit owns the folder `<data dir>/skills`. It writes there and nowhere else: never into
//! `~/.claude/skills` and never into a project. One skill is `<folder>/SKILL.md` (front matter with `name` and `description`, then
//! the body). Before a save that changes the body, Orbit keeps the old body in `<folder>/SKILL.backup.md`.
//! The id of an own skill is `own:<folder>`. The folder stays when the name changes, so the id stays.
//! A link is never followed. Files are private (0600), folders too (0700). A write goes to a temp file first, then a rename.
use crate::{
    Error, Result, SuggestionSource,
    readers::{SKILL_FILE_MAX, folder_name_ok, front_matter, front_value, read_text},
    validate,
};
use serde::Deserialize;
use std::{
    fs,
    io::Write,
    path::Path,
};

pub(crate) mod history;
pub use history::{SkillVersion, SkillVersionComparison};

pub const OWN_SKILL_PREFIX: &str = "own:";
pub(crate) const FILE: &str = "SKILL.md";
pub(crate) const BACKUP: &str = "SKILL.backup.md";
const SOURCE: &str = "ORBIT-SOURCE.json";
const NAME_MAX: usize = 80;
const DESCRIPTION_MAX: usize = 500;
const FOLDER_MAX: usize = 64;
const SKILLS_MAX: usize = 200;
/// ADR-181 (S5b). A skill that the CEO made has this file in its folder, like `HUB.json` for a hub skill. The owner deletes the skill like any other.
pub(crate) const CEO_MARKER: &str = "CEO.json";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnSkill {
    pub id: String,
    pub name: String,
    pub description: String,
    pub body: String,
    /// The body before the last save that changed it.
    pub backup: Option<String>,
    /// The skill came from the community hub (ADR-090): its folder holds a `HUB.json`.
    pub hub: bool,
    /// The CEO agent made the skill at once (ADR-181, S5b): its folder holds a `CEO.json`.
    pub ceo: bool,
    pub source_ref: Option<SuggestionSource>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewOwnSkill {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub body: String,
    pub source_ref: Option<SuggestionSource>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OwnSkillPatch {
    pub name: Option<String>,
    pub description: Option<String>,
    pub body: Option<String>,
}

fn id_of(folder: &str) -> String {
    format!("{OWN_SKILL_PREFIX}{folder}")
}

/// The folder in an own id. `None` when the id is not an own id or the folder breaks the rule (no `..`, no `/`).
fn folder_of(id: &str) -> Option<&str> {
    id.strip_prefix(OWN_SKILL_PREFIX).filter(|folder| folder_name_ok(folder))
}

fn not_found() -> Error {
    Error::NotFound { what: "skill" }
}

/// A real folder (not a link).
pub(crate) fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

/// Text after the front matter block. Text without front matter is returned whole.
pub(crate) fn strip_front_matter(text: &str) -> &str {
    let Some(block) = front_matter(text) else { return text };
    let after = text.split_at(text.find(block).map_or(0, |at| at + block.len())).1;
    let rest = after.strip_prefix("\n---").unwrap_or(after);
    rest.trim_start_matches(['\r', '\n'])
}

/// A name must survive the front matter reader: one line, no quote at either end (the reader removes those).
fn clean_name(value: &str) -> Result<String> {
    let name = validate::line("name", value, NAME_MAX)?;
    if name.starts_with(['"', '\'']) || name.ends_with(['"', '\'']) {
        return Err(Error::invalid("name", "must not start or end with a quote"));
    }
    Ok(name)
}

fn clean_description(value: &str) -> Result<String> {
    let description = validate::line_or_empty("description", value, DESCRIPTION_MAX)?;
    if description.starts_with(['"', '\'', '>', '|']) || description.ends_with(['"', '\'']) {
        return Err(Error::invalid("description", "must not start with a quote, > or |, or end with a quote"));
    }
    Ok(description)
}

fn clean_body(value: &str) -> Result<String> {
    validate::text("body", value.trim(), SKILL_FILE_MAX as usize)
}

fn compose(name: &str, description: &str, body: &str) -> Result<String> {
    let file = format!("---\nname: {name}\ndescription: {description}\n---\n\n{body}\n");
    if file.len() as u64 > SKILL_FILE_MAX {
        return Err(Error::invalid("body", "the skill file is larger than 64 KiB"));
    }
    Ok(file)
}

fn slug(name: &str) -> String {
    slug_of(name, "skill")
}

/// A folder name from `name`: lower-case letters and digits, single hyphens, at most 64 characters. `fallback` when nothing is left.
pub(crate) fn slug_of(name: &str, fallback: &str) -> String {
    let mut out = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    let cut: String = out.chars().take(FOLDER_MAX).collect();
    let cut = cut.trim_end_matches('-');
    if cut.is_empty() { fallback.to_owned() } else { cut.to_owned() }
}

fn read_one(root: &Path, folder: &str) -> Option<OwnSkill> {
    let dir = root.join(folder);
    if !is_real_dir(&dir) {
        return None;
    }
    let text = read_text(&dir.join(FILE))?;
    let history::SkillText { name, description, body } = history::SkillText::parse(folder, &text);
    let backup = read_text(&dir.join(BACKUP));
    let hub = crate::hub_files::is_hub_folder(root, folder);
    let ceo = fs::symlink_metadata(dir.join(CEO_MARKER)).is_ok_and(|meta| meta.is_file());
    let source_ref = SuggestionSource::decode(read_text(&dir.join(SOURCE))).ok().flatten();
    Some(OwnSkill { id: id_of(folder), name, description, body, backup, hub, ceo, source_ref })
}

/// Write `text` to `path` through a temp file in the same folder, private, then rename.
pub(crate) fn write_atomic(path: &Path, text: &str) -> Result<()> {
    let temp = path.with_file_name(format!(".skill-{}.tmp", crate::new_id()));
    let mut file = crate::private_fs::file().write(true).create_new(true).open(&temp)?;
    let result = file.write_all(text.as_bytes()).and_then(|()| file.sync_all()).and_then(|()| fs::rename(&temp, path));
    if result.is_err() { let _ = fs::remove_file(&temp); }
    Ok(result?)
}

/// Own skills, sorted by folder. A missing root gives an empty list.
pub fn list_own_skills(root: &Path) -> Vec<OwnSkill> {
    let Ok(entries) = fs::read_dir(root) else { return Vec::new() };
    let mut folders: Vec<String> = entries
        .filter_map(std::result::Result::ok)
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| folder_name_ok(name))
        .collect();
    folders.sort();
    folders.into_iter().take(SKILLS_MAX).filter_map(|folder| read_one(root, &folder)).collect()
}

pub fn get_own_skill(root: &Path, id: &str) -> Result<OwnSkill> {
    let folder = folder_of(id).ok_or_else(not_found)?;
    read_one(root, folder).ok_or_else(not_found)
}

pub fn create_own_skill(root: &Path, input: NewOwnSkill) -> Result<OwnSkill> {
    let name = clean_name(&input.name)?;
    let description = clean_description(&input.description)?;
    let body = clean_body(&input.body)?;
    let file = compose(&name, &description, &body)?;
    let source = input.source_ref.as_ref().map(|source| {
        if source.environment_id.is_none() || source.task_id.is_none() || source.task_run_id.is_none() {
            return Err(Error::invalid("sourceRef", "must identify the environment, task, and run"));
        }
        source.encode()
    }).transpose()?;
    if list_own_skills(root).len() >= SKILLS_MAX {
        return Err(Error::conflict("too_many_skills", format!("Orbit keeps at most {SKILLS_MAX} own skills")));
    }
    let folder = slug(&name);
    let dir = root.join(&folder);
    crate::private_fs::directory().recursive(true).create(root)?;
    // `create` fails when the folder exists, also when it is a link: no overwrite, no follow.
    match crate::private_fs::directory().create(&dir) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(Error::conflict("skill_exists", "a skill with this name exists; change the name"));
        }
        Err(err) => return Err(err.into()),
    }
    // Publish SKILL.md last, after its provenance has been written.
    let written = (|| {
        if let Some(source) = source {
            write_atomic(&dir.join(SOURCE), &source)?;
        }
        write_atomic(&dir.join(FILE), &file)
    })();
    if let Err(err) = written {
        let _ = fs::remove_dir_all(&dir);
        return Err(err);
    }
    read_one(root, &folder).ok_or_else(not_found)
}

pub fn update_own_skill(root: &Path, id: &str, patch: OwnSkillPatch) -> Result<OwnSkill> {
    let folder = folder_of(id).ok_or_else(not_found)?;
    let current = read_one(root, folder).ok_or_else(not_found)?;
    let name = match &patch.name {
        Some(value) => clean_name(value)?,
        None => current.name.clone(),
    };
    let description = match &patch.description {
        Some(value) => clean_description(value)?,
        None => current.description.clone(),
    };
    let body = match &patch.body {
        Some(value) => clean_body(value)?,
        None => current.body.clone(),
    };
    let file = compose(&name, &description, &body)?;
    if name == current.name && description == current.description && body == current.body {
        return Ok(current);
    }
    history::save(&root.join(folder), folder, &file, current.hub)?;
    read_one(root, folder).ok_or_else(not_found)
}

/// Mark an own skill as made by the CEO. It runs right after `create_own_skill`. `at` is epoch milliseconds.
pub(crate) fn mark_ceo_skill(root: &Path, id: &str, at: i64) -> Result<()> {
    let folder = folder_of(id).ok_or_else(not_found)?;
    write_atomic(&root.join(folder).join(CEO_MARKER), &format!("{{\"createdBy\":\"ceo\",\"createdAt\":{at}}}\n"))
}

/// How many own skills the CEO made.
pub(crate) fn count_ceo_skills(root: &Path) -> usize {
    list_own_skills(root).iter().filter(|skill| skill.ceo).count()
}

pub fn delete_own_skill(root: &Path, id: &str) -> Result<()> {
    let folder = folder_of(id).ok_or_else(not_found)?;
    let dir = root.join(folder);
    if !is_real_dir(&dir) {
        return Err(not_found());
    }
    fs::remove_dir_all(&dir)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn new(name: &str, body: &str) -> NewOwnSkill {
        NewOwnSkill { name: name.to_owned(), description: "d".to_owned(), body: body.to_owned(), source_ref: None }
    }

    #[test]
    fn create_reads_back_and_lists() {
        let root = tempfile::tempdir().unwrap();
        let skill = create_own_skill(root.path(), new("Code Review!", "# Steps\n1. read")).unwrap();
        assert_eq!(skill.id, "own:code-review");
        assert_eq!((skill.name.as_str(), skill.description.as_str(), skill.body.as_str()), ("Code Review!", "d", "# Steps\n1. read"));
        assert_eq!(skill.backup, None);
        assert_eq!(get_own_skill(root.path(), &skill.id).unwrap(), skill);
        assert_eq!(list_own_skills(root.path()), vec![skill]);
        let file = root.path().join("code-review/SKILL.md");
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::metadata(root.path().join("code-review")).unwrap().permissions().mode() & 0o777, 0o700);
    }

    #[test]
    fn run_provenance_round_trips_and_survives_editing() {
        let root = tempfile::tempdir().unwrap();
        let mut input = new("From Run", "Check the result.");
        let source = SuggestionSource {
            environment_id: Some("orbit-machine".into()), thread_id: "chat:worker".into(),
            task_id: Some("00000000-0000-4000-8000-000000000001".into()),
            task_run_id: Some("run:revision".into()), title: Some("Review notes".into()),
        };
        input.source_ref = Some(source.clone());
        let created = create_own_skill(root.path(), input).unwrap();
        assert_eq!(created.source_ref.as_ref(), Some(&source));
        assert_eq!(list_own_skills(root.path())[0].source_ref.as_ref(), Some(&source));
        let edited = update_own_skill(root.path(), &created.id, OwnSkillPatch {
            body: Some("Check the result twice.".into()), ..Default::default()
        }).unwrap();
        assert_eq!(edited.source_ref.as_ref(), Some(&source));
        assert!(!fs::read_to_string(root.path().join("from-run/SKILL.md")).unwrap().contains("chat:worker"));

        let mut invalid = new("Missing run", "Check.");
        invalid.source_ref = Some(SuggestionSource { task_run_id: None, ..source });
        assert!(matches!(create_own_skill(root.path(), invalid), Err(Error::Invalid { field: "sourceRef", .. })));
        assert!(!root.path().join("missing-run").exists());
    }

    #[test]
    fn a_second_skill_with_the_same_folder_is_refused() {
        let root = tempfile::tempdir().unwrap();
        create_own_skill(root.path(), new("Alpha", "a")).unwrap();
        let err = create_own_skill(root.path(), new("alpha", "b")).unwrap_err();
        assert!(matches!(err, Error::Conflict { code: "skill_exists", .. }));
        assert_eq!(get_own_skill(root.path(), "own:alpha").unwrap().body, "a");
    }

    #[test]
    fn update_keeps_the_old_body_as_backup_and_the_id() {
        let root = tempfile::tempdir().unwrap();
        let skill = create_own_skill(root.path(), new("Alpha", "one")).unwrap();
        let renamed = update_own_skill(root.path(), &skill.id, OwnSkillPatch { name: Some("Beta".into()), ..Default::default() }).unwrap();
        assert_eq!((renamed.id.as_str(), renamed.name.as_str(), renamed.body.as_str()), ("own:alpha", "Beta", "one"));
        assert_eq!(renamed.backup, None);
        let changed = update_own_skill(root.path(), &skill.id, OwnSkillPatch { body: Some("two".into()), ..Default::default() }).unwrap();
        assert_eq!((changed.body.as_str(), changed.backup.as_deref()), ("two", Some("one")));
    }

    #[test]
    fn delete_removes_the_folder_and_a_second_delete_is_not_found() {
        let root = tempfile::tempdir().unwrap();
        let skill = create_own_skill(root.path(), new("Alpha", "x")).unwrap();
        delete_own_skill(root.path(), &skill.id).unwrap();
        assert!(!root.path().join("alpha").exists());
        assert!(matches!(delete_own_skill(root.path(), &skill.id), Err(Error::NotFound { .. })));
    }

    #[test]
    fn ids_that_try_to_leave_the_root_are_not_found_and_links_are_not_skills() {
        let outside = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        for id in ["own:..", "own:../x", "own:a/b", "user:x", "own:", ".."] {
            assert!(matches!(get_own_skill(root.path(), id), Err(Error::NotFound { .. })), "{id}");
            assert!(matches!(delete_own_skill(root.path(), id), Err(Error::NotFound { .. })), "{id}");
        }
        fs::create_dir(outside.path().join("target")).unwrap();
        fs::write(outside.path().join("target/SKILL.md"), "secret").unwrap();
        std::os::unix::fs::symlink(outside.path().join("target"), root.path().join("linked")).unwrap();
        assert!(list_own_skills(root.path()).is_empty());
        assert!(matches!(delete_own_skill(root.path(), "own:linked"), Err(Error::NotFound { .. })));
        assert!(outside.path().join("target/SKILL.md").exists());
    }

    #[test]
    fn bad_input_is_refused_before_a_file_exists() {
        let root = tempfile::tempdir().unwrap();
        for (name, body) in [("", "b"), ("\"q\"", "b"), ("a\nb", "b"), ("ok", "bad\u{0}")] {
            assert!(matches!(create_own_skill(root.path(), new(name, body)), Err(Error::Invalid { .. })), "{name:?}");
        }
        let big = "x".repeat(SKILL_FILE_MAX as usize);
        assert!(matches!(create_own_skill(root.path(), new("big", &big)), Err(Error::Invalid { .. })));
        assert!(list_own_skills(root.path()).is_empty());
    }
}
