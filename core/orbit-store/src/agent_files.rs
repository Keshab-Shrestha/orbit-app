//! Agent files (ADR-154). Orbit keeps every agent as plain files in `<data dir>/agents/<slug>/`:
//! `agent.json` (settings, schema 1) and `soul.md` (the soul, exactly the text). The files win over the database.
//! This module is the file layer only: names, reads, atomic private writes. It knows nothing of SQLite.
//! A link is never followed: the `agents` folder, an agent folder and the two files must be real. Folders are 0700, files 0600.
//! A write goes to a temp file in the same folder, is synced, then renamed over the target.
//! ponytail: a read checks `symlink_metadata` and then opens the path. A race between the two can only follow a link that
//! someone with write access to the data folder plants at that moment. Use `O_NOFOLLOW` if that ever counts.
use crate::{
    Error, Result,
    agents::{AgentTier, DEFAULT_MAX_RUNS, MAX_RUNS_LIMIT},
    is_valid_id,
    readers::folder_name_ok,
    skill_files::slug_of,
    validate,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};

/// The folder inside the data dir.
pub const AGENTS_DIR: &str = "agents";
/// The marker that says the one-time export ran.
pub const EXPORT_MARKER: &str = ".exported";
pub(crate) const JSON_FILE: &str = "agent.json";
pub(crate) const SOUL_FILE: &str = "soul.md";
pub const AGENT_FOLDERS_MAX: usize = 200;
pub const AGENT_JSON_MAX: u64 = 64 * 1024;
/// 20 000 characters of at most 4 bytes each. The character limit is checked after the read.
const SOUL_BYTES_MAX: u64 = 4 * validate::SOUL_MAX as u64;
const SLUG_MAX: usize = 64;
const SCHEMA: u32 = 1;
const DEPARTMENT_MAX: usize = 40;

/// `agent.json`. Unknown keys are ignored when reading and are not written back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentFile {
    #[serde(default = "schema")]
    pub schema: u32,
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default = "agent_tier")]
    pub tier: String,
    #[serde(default)]
    pub department: Option<String>,
    #[serde(default)]
    pub reports_to: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub browser: bool,
    #[serde(default)]
    pub folder_grants: Vec<String>,
    #[serde(default)]
    pub skill_ids: Vec<String>,
    #[serde(default)]
    pub created_at: Option<i64>,
    /// Optional capacity. Any JSON value is read; `validate` accepts a whole number from 1 to 10 and writes the number back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_runs: Option<serde_json::Value>,
}

fn schema() -> u32 {
    SCHEMA
}

fn agent_tier() -> String {
    AgentTier::Agent.as_str().to_owned()
}

impl AgentFile {
    /// Check and clean every field. Returns the tier. The text is the problem line for the owner.
    pub(crate) fn validate(&mut self) -> std::result::Result<AgentTier, String> {
        let say = |e: Error| e.to_string();
        if self.schema != SCHEMA {
            return Err(format!("schema must be {SCHEMA}"));
        }
        // A bad id is not a problem: the caller gives the agent a new id and writes it back.
        self.id = self.id.take().filter(|id| is_valid_id(id));
        let tier = AgentTier::parse(&self.tier).map_err(|_| "tier must be ceo, manager or agent".to_owned())?;
        self.name = validate::line("name", &self.name, validate::NAME_MAX).map_err(say)?;
        self.role = validate::line_or_empty("role", &self.role, validate::ROLE_MAX).map_err(say)?;
        if let Some(d) = self.department.take().filter(|d| !d.trim().is_empty()) {
            self.department = Some(validate::line("department", &d, DEPARTMENT_MAX).map_err(say)?);
        }
        if let Some(m) = self.model.take().filter(|m| !m.trim().is_empty()) {
            self.model = Some(validate::line("model", &m, validate::MODEL_MAX).map_err(say)?);
        }
        if let Some(r) = self.reports_to.take().filter(|r| !r.trim().is_empty()) {
            let r = r.trim().to_owned();
            if !slug_ok(&r) {
                return Err("reportsTo is not a valid folder name".into());
            }
            self.reports_to = Some(r);
        }
        self.max_runs = Some(self.max_runs_checked()?.into());
        self.folder_grants = validate::grants(&self.folder_grants).map_err(say)?;
        self.skill_ids = validate::skill_ids(&self.skill_ids).map_err(say)?;
        Ok(tier)
    }
}

impl AgentFile {
    /// The capacity of the file: 3 when the key is absent, else a whole number from 1 to 10.
    pub(crate) fn max_runs_checked(&self) -> std::result::Result<u32, String> {
        let Some(v) = &self.max_runs else { return Ok(DEFAULT_MAX_RUNS) };
        v.as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .filter(|n| (1..=MAX_RUNS_LIMIT).contains(n))
            .ok_or_else(|| format!("maxRuns must be a whole number from 1 to {MAX_RUNS_LIMIT}"))
    }
}

/// A folder name Orbit accepts: lower-case letters, digits and hyphens, 1 to 64 characters, starts with a letter or digit.
pub(crate) fn slug_ok(name: &str) -> bool {
    name.len() <= SLUG_MAX
        && folder_name_ok(name)
        && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// A new slug for `name`. `taken` says whether a candidate is used. A clash gets `-2`, `-3`, and so on.
pub(crate) fn pick_slug(name: &str, taken: impl Fn(&str) -> bool) -> String {
    let base = slug_of(name, "agent");
    if !taken(&base) {
        return base;
    }
    let short: String = base.chars().take(SLUG_MAX - 6).collect();
    let short = short.trim_end_matches('-');
    (2..)
        .map(|n| format!("{short}-{n}"))
        .find(|candidate| !taken(candidate))
        .unwrap_or(base)
}

fn link_error(what: &str) -> Error {
    Error::rejected("agent_files_link", format!("{what} is a link or not a plain file; Orbit does not follow links"))
}

fn is_link_or_odd(path: &Path, want_dir: bool) -> Option<bool> {
    // None: missing. Some(true): a link, or the wrong kind. Some(false): right kind.
    match fs::symlink_metadata(path) {
        Ok(m) => Some(!(if want_dir { m.is_dir() } else { m.is_file() })),
        Err(_) => None,
    }
}

pub(crate) fn real_dir(path: &Path) -> bool {
    is_link_or_odd(path, true) == Some(false)
}

/// Make `<data dir>/agents` (0700). Refuses a link or a file there.
pub(crate) fn ensure_root(root: &Path) -> Result<()> {
    match is_link_or_odd(root, true) {
        Some(false) => Ok(()),
        Some(true) => Err(link_error("the agents folder")),
        None => Ok(crate::private_fs::directory().create(root)?),
    }
}

/// Make a new agent folder (0700). `Ok(false)` when the name is used.
pub(crate) fn claim_folder(root: &Path, slug: &str) -> Result<bool> {
    ensure_root(root)?;
    match crate::private_fs::directory().create(root.join(slug)) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e.into()),
    }
}

/// Write `bytes` to `path` through a temp file in the same folder: private, synced, then renamed.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    if is_link_or_odd(path, false) == Some(true) {
        return Err(link_error("the target file"));
    }
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let temp = path.with_file_name(format!(".{name}.tmp"));
    let _ = fs::remove_file(&temp); // removes a leftover, or a link, never what a link points to
    let mut file = crate::private_fs::file().write(true).create_new(true).open(&temp)?;
    let done = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    if let Err(e) = done.and_then(|()| fs::rename(&temp, path)) {
        let _ = fs::remove_file(&temp);
        return Err(e.into());
    }
    if let Some(dir) = path.parent() {
        let _ = fs::File::open(dir).and_then(|d| d.sync_all());
    }
    Ok(())
}

pub(crate) fn json_bytes(file: &AgentFile) -> Result<Vec<u8>> {
    let mut text = serde_json::to_string_pretty(file).map_err(|e| Error::Corrupt(e.to_string()))?;
    text.push('\n');
    Ok(text.into_bytes())
}

pub(crate) fn write_json(root: &Path, slug: &str, file: &AgentFile) -> Result<()> {
    write_atomic(&root.join(slug).join(JSON_FILE), &json_bytes(file)?)
}

pub(crate) fn write_soul(root: &Path, slug: &str, text: &str) -> Result<()> {
    write_atomic(&root.join(slug).join(SOUL_FILE), text.as_bytes())
}

/// The old bytes of a file, for an undo. `None` when it is missing.
pub(crate) fn read_bytes_opt(path: &Path) -> Option<Vec<u8>> {
    if is_link_or_odd(path, false) != Some(false) {
        return None;
    }
    fs::read(path).ok()
}

fn read_capped(path: &Path, max: u64, label: &str) -> std::result::Result<Vec<u8>, String> {
    match is_link_or_odd(path, false) {
        None => return Err(format!("{label} is missing")),
        Some(true) => return Err(format!("{label} is a link or not a plain file")),
        Some(false) => {}
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|f| f.take(max + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("{label} cannot be read: {}", e.kind()))?;
    if bytes.len() as u64 > max {
        return Err(format!("{label} is too large"));
    }
    Ok(bytes)
}

/// What one folder holds after the reads. Only the shape is checked here: `validate` checks the fields.
pub(crate) struct Raw {
    pub file: AgentFile,
    pub soul: String,
}

/// Read one agent folder. The first value is the id from `agent.json` when the JSON parsed and the id is valid, also when
/// the rest is bad: the caller uses it to know which row this folder belongs to.
pub(crate) fn read_folder(root: &Path, slug: &str) -> (Option<String>, std::result::Result<Raw, String>) {
    let dir = root.join(slug);
    let bytes = match read_capped(&dir.join(JSON_FILE), AGENT_JSON_MAX, JSON_FILE) {
        Ok(b) => b,
        Err(e) => return (None, Err(e)),
    };
    let file: AgentFile = match std::str::from_utf8(&bytes).map_err(|_| format!("{JSON_FILE} is not UTF-8")).and_then(|t| {
        serde_json::from_str(t).map_err(|e| format!("{JSON_FILE} is not valid: {e}"))
    }) {
        Ok(f) => f,
        Err(e) => return (None, Err(e)),
    };
    let known = file.id.clone().filter(|id| is_valid_id(id));
    let soul = read_capped(&dir.join(SOUL_FILE), SOUL_BYTES_MAX, SOUL_FILE)
        .and_then(|b| String::from_utf8(b).map_err(|_| format!("{SOUL_FILE} is not UTF-8")))
        .and_then(|t| validate::soul(SOUL_FILE, &t).map_err(|e| e.to_string()));
    (known, soul.map(|soul| Raw { file, soul }))
}

/// One entry of `agents/`.
pub(crate) enum Entry {
    /// A real folder with a good name.
    Folder(String),
    /// Something Orbit refuses (link, bad name). The text is the problem.
    Refused(String, String),
}

/// The folders of `agents/`, sorted, at most [`AGENT_FOLDERS_MAX`]. The second value is true when there were more.
/// `Err` when the folder cannot be read: the caller changes nothing then.
pub(crate) fn scan(root: &Path) -> std::io::Result<(Vec<Entry>, bool)> {
    let mut entries = Vec::new();
    for item in fs::read_dir(root)? {
        let item = item?;
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(item.path()) else { continue };
        if meta.file_type().is_symlink() {
            entries.push(Entry::Refused(name, "a link is refused; Orbit does not follow links".into()));
        } else if meta.is_dir() {
            entries.push(if slug_ok(&name) {
                Entry::Folder(name)
            } else {
                Entry::Refused(name, "the folder name must use lower-case letters, digits and hyphens, at most 64 characters".into())
            });
        }
    }
    let key = |e: &Entry| match e {
        Entry::Folder(n) | Entry::Refused(n, _) => n.clone(),
    };
    entries.sort_by_key(key);
    let more = entries.len() > AGENT_FOLDERS_MAX;
    entries.truncate(AGENT_FOLDERS_MAX);
    Ok((entries, more))
}

type Stamp = Option<(std::time::SystemTime, u64)>;
/// See [`signature`].
pub(crate) type Signature = Vec<(String, Stamp, Stamp)>;

fn stamp(path: &Path) -> Stamp {
    let m = fs::symlink_metadata(path).ok()?;
    Some((m.modified().ok()?, m.len()))
}

/// A cheap fingerprint of `agents/`: folder names with the time and size of the two files. `None` when it cannot be read.
pub(crate) fn signature(root: &Path) -> Option<Signature> {
    let mut out: Vec<_> = fs::read_dir(root)
        .ok()?
        .filter_map(std::result::Result::ok)
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .map(|e| (e.file_name().to_string_lossy().into_owned(), stamp(&e.path().join(JSON_FILE)), stamp(&e.path().join(SOUL_FILE))))
        .collect();
    out.sort();
    Some(out)
}

/// Remove the folder of an agent. Refuses when it holds anything but our two files (and their temp files).
pub(crate) fn check_removable(root: &Path, slug: &str) -> Result<()> {
    let dir = root.join(slug);
    if !real_dir(&dir) {
        return Ok(());
    }
    for item in fs::read_dir(&dir)? {
        let name = item?.file_name().to_string_lossy().into_owned();
        if ![JSON_FILE, SOUL_FILE, ".agent.json.tmp", ".soul.md.tmp"].contains(&name.as_str()) {
            return Err(Error::conflict(
                "agent_folder_not_empty",
                format!("the folder agents/{slug} holds files that Orbit did not make; move them out, then delete the agent again"),
            ));
        }
    }
    Ok(())
}

pub(crate) fn remove_folder(root: &Path, slug: &str) -> Result<()> {
    check_removable(root, slug)?;
    let dir = root.join(slug);
    if !real_dir(&dir) {
        return Ok(());
    }
    for name in [JSON_FILE, SOUL_FILE, ".agent.json.tmp", ".soul.md.tmp"] {
        match fs::remove_file(dir.join(name)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    fs::remove_dir(&dir)?;
    Ok(())
}
