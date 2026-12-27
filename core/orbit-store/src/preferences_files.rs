//! The window's preferences as one file, `<data dir>/preferences.json` (ADR-164). The file wins.
//!
//! - Layout: `{"schema":1,"values":{"orbit:<name>":"<string>"}}`. The web keeps JSON text in a value.
//! - Orbit keeps the last good copy in memory. A hand edit is read by a 2 second poll (the agent poll thread).
//! - A bad file is ignored: the last good copy stays and the problem is listed.
//!
//! Lock order: the connection is never held here. Only `prefs` is locked.
use crate::{Change, ChangeKind, Collection, Error, Result, Store, agent_files::write_atomic};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, path::PathBuf};

pub const PREFERENCES_FILE: &str = "preferences.json";
pub const PREFS_KEY_MAX: usize = 100;
pub const PREFS_VALUE_MAX: usize = 65_536;
pub const PREFS_KEYS_MAX: usize = 200;
pub const PREFS_FILE_MAX: u64 = 512 * 1024;
const PROBLEMS_MAX: usize = 20;

type Values = BTreeMap<String, String>;
type Stamp = Option<(std::time::SystemTime, u64)>;

#[derive(Default)]
pub(crate) struct PrefState {
    values: Values,
    revision: u64,
    problems: Vec<String>,
    sig: Stamp,
}

#[derive(Deserialize)]
struct FileIn {
    schema: u32,
    values: Values,
}

#[derive(Serialize)]
struct FileOut<'a> {
    schema: u32,
    values: &'a Values,
}

fn stamp(path: &std::path::Path) -> Stamp {
    let m = fs::symlink_metadata(path).ok()?;
    Some((m.modified().ok()?, m.len()))
}

fn key_problem(key: &str) -> Option<String> {
    let ok = key.starts_with("orbit:") && key.len() <= PREFS_KEY_MAX && key.bytes().all(|b| b.is_ascii_alphanumeric() || b":_.-".contains(&b));
    (!ok).then(|| format!("the key \"{}\" is not valid: it starts with orbit: and has 1 to {PREFS_KEY_MAX} characters of letters, digits and : _ . -", key.chars().take(PREFS_KEY_MAX).collect::<String>()))
}

fn value_problem(key: &str) -> String {
    format!("the value of \"{key}\" is longer than {PREFS_VALUE_MAX} characters")
}

/// Check the whole map. Returns every problem found (at most [`PROBLEMS_MAX`]).
fn check(values: &Values) -> Vec<String> {
    let mut out = Vec::new();
    if values.len() > PREFS_KEYS_MAX {
        out.push(format!("the file has more than {PREFS_KEYS_MAX} keys"));
    }
    for (k, v) in values {
        if let Some(p) = key_problem(k) {
            out.push(p);
        } else if v.chars().count() > PREFS_VALUE_MAX {
            out.push(value_problem(k));
        }
        if out.len() >= PROBLEMS_MAX {
            break;
        }
    }
    out
}

fn encode(values: &Values) -> Result<Vec<u8>> {
    let mut text = serde_json::to_string_pretty(&FileOut { schema: 1, values }).map_err(|e| Error::Corrupt(e.to_string()))?;
    text.push('\n');
    Ok(text.into_bytes())
}

/// Read the file. `Ok(None)` when it is missing. `Err(problems)` when it is bad. No value is ever put in a problem text.
fn read_file(path: &std::path::Path) -> std::result::Result<Option<Values>, Vec<String>> {
    let Ok(meta) = fs::symlink_metadata(path) else { return Ok(None) };
    if !meta.is_file() {
        return Err(vec!["preferences.json is a link or not a plain file; Orbit does not follow links".into()]);
    }
    if meta.len() > PREFS_FILE_MAX {
        return Err(vec![format!("preferences.json is larger than {PREFS_FILE_MAX} bytes")]);
    }
    let bytes = fs::read(path).map_err(|e| vec![format!("preferences.json cannot be read: {}", e.kind())])?;
    let file: FileIn = serde_json::from_slice(&bytes).map_err(|e| vec![format!("preferences.json is not valid JSON of the right shape (line {}, column {})", e.line(), e.column())])?;
    if file.schema != 1 {
        return Err(vec![format!("preferences.json has schema {}; Orbit reads schema 1", file.schema)]);
    }
    let problems = check(&file.values);
    if problems.is_empty() { Ok(Some(file.values)) } else { Err(problems) }
}

impl Store {
    fn prefs_path(&self) -> PathBuf {
        self.path.parent().unwrap_or_else(|| std::path::Path::new(".")).join(PREFERENCES_FILE)
    }

    fn prefs(&self) -> std::sync::MutexGuard<'_, PrefState> {
        self.prefs.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Read the file when its time or size changed. Returns true when the values changed.
    fn refresh_prefs(&self, st: &mut PrefState) -> bool {
        let path = self.prefs_path();
        let sig = stamp(&path);
        if sig == st.sig {
            return false;
        }
        st.sig = sig;
        match read_file(&path) {
            Ok(found) => {
                st.problems.clear();
                let values = found.unwrap_or_default();
                if values == st.values {
                    return false;
                }
                st.values = values;
                st.revision += 1;
                true
            }
            Err(problems) => {
                tracing::warn!(count = problems.len(), "preferences.json is not valid; the last good copy stays");
                st.problems = problems;
                false
            }
        }
    }

    pub(crate) fn open_preferences(&self) {
        let mut st = self.prefs();
        self.refresh_prefs(&mut st);
    }

    fn emit_prefs(&self) {
        self.emit(vec![Change { collection: Collection::Preferences, id: None, kind: ChangeKind::Updated }]);
    }

    /// The values and the revision. A missing file gives no values and revision 0.
    pub fn preferences(&self) -> (Values, u64) {
        let st = self.prefs();
        (st.values.clone(), st.revision)
    }

    /// The problems of the last read of the file. Empty when all is fine.
    pub fn preference_problems(&self) -> Vec<String> {
        self.prefs().problems.clone()
    }

    /// One poll step: read the file when it changed. A change sends `preferences` `updated`.
    pub fn poll_preferences(&self) {
        let changed = self.refresh_prefs(&mut self.prefs());
        if changed {
            self.emit_prefs();
        }
    }

    /// Merge `patch`: a string sets a key, `None` removes it. Checks everything before it writes. Returns the revision.
    pub fn set_preferences(&self, patch: BTreeMap<String, Option<String>>) -> Result<u64> {
        for (k, v) in &patch {
            if let Some(p) = key_problem(k) {
                return Err(Error::invalid("values", p));
            }
            if v.as_ref().is_some_and(|v| v.chars().count() > PREFS_VALUE_MAX) {
                return Err(Error::invalid("values", value_problem(k)));
            }
        }
        let path = self.prefs_path();
        let mut st = self.prefs();
        let seen = self.refresh_prefs(&mut st); // a hand edit not yet polled is merged, not lost
        let mut next = st.values.clone();
        for (k, v) in patch {
            match v {
                Some(v) => next.insert(k, v),
                None => next.remove(&k),
            };
        }
        if next.len() > PREFS_KEYS_MAX {
            return Err(Error::invalid("values", format!("at most {PREFS_KEYS_MAX} keys")));
        }
        if next == st.values && st.problems.is_empty() {
            let revision = st.revision;
            drop(st);
            if seen {
                self.emit_prefs();
            }
            return Ok(revision);
        }
        let bytes = encode(&next)?;
        if bytes.len() as u64 > PREFS_FILE_MAX {
            return Err(Error::invalid("values", format!("the file would be larger than {PREFS_FILE_MAX} bytes")));
        }
        if fs::symlink_metadata(&path).is_ok_and(|m| !m.is_file()) {
            return Err(Error::rejected("preferences_link", "preferences.json is a link or not a plain file; Orbit does not follow links"));
        }
        #[cfg(unix)]
        if let Some(dir) = path.parent() {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        }
        write_atomic(&path, &bytes)?;
        if next != st.values {
            st.revision += 1;
        }
        st.values = next;
        st.problems.clear();
        st.sig = stamp(&path);
        let revision = st.revision;
        drop(st);
        tracing::debug!("preferences written");
        self.emit_prefs();
        Ok(revision)
    }
}
