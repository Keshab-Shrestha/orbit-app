//! Apps (ADR-076): one HTML page per app that an agent writes. The window runs it in a locked-down web view:
//! no network, no files, no other app's data. The page talks to Orbit only through a small bridge, so the notes
//! of an app live here and the bridge checks every call. This module only stores and checks; it runs no page.
//! The store never takes input from a model: the host checks the page and asks the owner first (ADR-076).
use crate::{
    agents::string_enum,
    Change, ChangeKind, Collection, Error, Result, Store,
    time::now_ms,
    validate,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

pub const MAX_APPS: usize = 30;
pub const APP_NAME_MAX: usize = 40;
pub const APP_DESCRIPTION_MAX: usize = 200;
pub const APP_HTML_MAX_BYTES: usize = 200_000;
pub const APP_VERSIONS_KEPT: i64 = 20;
pub const APP_NOTES_MAX: usize = 64;
pub const APP_NOTE_KEY_MAX: usize = 100;
pub const APP_NOTE_VALUE_MAX_BYTES: usize = 16_000;
pub const APP_NOTES_MAX_BYTES: usize = 256_000;

/// Page text that reaches outside the page. The web view blocks all of it, so an app that tries would look broken: refuse it now.
/// Checked on lower-case text with white space removed, so `fetch (` and `FETCH(` both match. A best-effort rule: the web view is the wall.
const OUTSIDE_WORDS: [&str; 9] = [
    "fetch(", "xmlhttprequest", "websocket", "sendbeacon", "importscripts", "eventsource", "@import", "http-equiv=\"refresh", "http-equiv='refresh",
];
const URL_ATTRS: [&str; 3] = ["src=", "href=", "data="];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct App {
    pub id: String,
    pub name: String,
    pub description: String,
    pub kind: AppKind,
    pub can_ask: bool,
    pub version: u32,
    pub created_at: i64,
    pub updated_at: i64,
}

/// An app and its page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPage {
    #[serde(flatten)]
    pub app: App,
    pub html: String,
}

string_enum!(
    /// Who made a version: the agent tool, a restore, or the owner on the Artifacts page.
    AppSource { Agent => "agent", Restore => "restore", Owner => "owner" }
);

string_enum!(
    /// What an artifact holds (ADR-177). `html` is a page that runs in the locked box. `markdown` and `svg` are shown, never run. The kind is set at
    /// creation and does not change. The text of every kind lives in the `html` column and the `html` JSON field.
    AppKind { Html => "html", Markdown => "markdown", Svg => "svg" }
);

// The enum comes from `string_enum!`, which has no `#[default]` variant, so the impl is written by hand.
#[allow(clippy::derivable_impls)]
impl Default for AppKind {
    fn default() -> Self {
        Self::Html
    }
}

/// One kept version, without its page. `saved_at` is epoch milliseconds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppVersion {
    pub version: u32,
    pub name: String,
    pub description: String,
    pub kind: AppKind,
    pub can_ask: bool,
    pub saved_at: i64,
    pub source: AppSource,
    pub current: bool,
}

/// One kept version with its page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppVersionPage {
    pub version: u32,
    pub name: String,
    pub description: String,
    pub kind: AppKind,
    pub can_ask: bool,
    pub saved_at: i64,
    pub source: AppSource,
    pub html: String,
}

/// The body of a restore: `{ "version": n }`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppRestore {
    pub version: u32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewApp {
    pub name: String,
    pub description: String,
    pub html: String,
    /// Left out means `html`, as before.
    #[serde(default)]
    pub kind: AppKind,
    #[serde(default)]
    pub can_ask: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppUpdate {
    pub name: String,
    pub description: String,
    pub html: String,
    pub can_ask: bool,
}

/// An id is a lower-case slug of 1 to 40 characters.
pub fn valid_app_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 40
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out: String = out.trim_end_matches('-').chars().take(32).collect();
    if out.is_empty() { "app".to_owned() } else { out }
}

/// True when an attribute such as `src=` is followed (after an optional quote) by a web address or a `//` address.
fn has_attr_address(squeezed: &str, attr: &str) -> bool {
    squeezed.match_indices(attr).any(|(at, _)| {
        let rest = squeezed[at + attr.len()..].trim_start_matches(['"', '\'']);
        rest.starts_with("http:") || rest.starts_with("https:") || rest.starts_with("//")
    })
}

/// Refuses a page that is empty, too big, or reaches outside itself.
pub fn check_page(html: &str) -> Result<()> {
    if html.trim().is_empty() {
        return Err(Error::invalid("html", "must be one whole HTML page"));
    }
    if html.len() > APP_HTML_MAX_BYTES {
        return Err(Error::invalid("html", format!("must be at most {} KB", APP_HTML_MAX_BYTES / 1000)));
    }
    let squeezed: String = html.chars().filter(|c| !c.is_whitespace()).flat_map(char::to_lowercase).collect();
    let form_action = squeezed.contains("<form") && squeezed.contains("action=");
    let reaches = form_action
        || OUTSIDE_WORDS.iter().any(|w| squeezed.contains(w))
        || URL_ATTRS.iter().any(|a| has_attr_address(&squeezed, a));
    if reaches {
        return Err(Error::rejected(
            "app_reaches_outside",
            "the page reaches outside itself (an address, fetch, a form action or a redirect); put all CSS, JavaScript and images inline",
        ));
    }
    Ok(())
}

/// Text of an SVG that runs code or reaches outside the image. The window shows an SVG as a picture, where no script runs, so this is a second wall.
const SVG_BANNED: [&str; 11] = [
    "<script", "<foreignobject", "<iframe", "<embed", "<object", "javascript:", "@import", "<!entity", "<?xml-stylesheet", "url(http", "url(//",
];

/// True when the text has an event attribute such as `onload=` or ` onclick =`. Checked on lower-case text.
fn has_event_attr(lower: &str) -> bool {
    lower.match_indices("on").any(|(at, _)| {
        let before_ok = lower[..at].chars().next_back().is_none_or(|c| c.is_whitespace() || matches!(c, '"' | '\'' | '/'));
        if !before_ok {
            return false;
        }
        let rest = &lower[at + 2..];
        let letters = rest.chars().take_while(char::is_ascii_lowercase).count();
        letters >= 3 && rest[letters..].trim_start().starts_with('=')
    })
}

/// Refuses an SVG that is empty, too big, not an SVG, or runs code or reaches outside itself.
fn check_svg(svg: &str) -> Result<()> {
    if svg.trim().is_empty() || !svg.to_lowercase().contains("<svg") {
        return Err(Error::invalid("html", "must be one whole SVG image that starts with <svg"));
    }
    if svg.len() > APP_HTML_MAX_BYTES {
        return Err(Error::invalid("html", format!("must be at most {} KB", APP_HTML_MAX_BYTES / 1000)));
    }
    let lower = svg.to_lowercase();
    let squeezed: String = lower.chars().filter(|c| !c.is_whitespace()).collect();
    let bad = SVG_BANNED.iter().any(|w| squeezed.contains(w)) || has_event_attr(&lower) || URL_ATTRS.iter().any(|a| has_attr_address(&squeezed, a));
    if bad {
        return Err(Error::rejected(
            "app_reaches_outside",
            "the SVG runs code or reaches outside itself (a script, an event attribute, an address or a foreign object); draw it with plain shapes and inline styles",
        ));
    }
    Ok(())
}

/// Refuses a Markdown text that is empty or too big. The window never runs it or parses raw HTML in it, so nothing else is checked.
fn check_markdown(text: &str) -> Result<()> {
    if text.trim().is_empty() {
        return Err(Error::invalid("html", "must be Markdown text"));
    }
    if text.len() > APP_HTML_MAX_BYTES {
        return Err(Error::invalid("html", format!("must be at most {} KB", APP_HTML_MAX_BYTES / 1000)));
    }
    Ok(())
}

/// The check for the kind of an artifact (ADR-177).
pub fn check_content(kind: AppKind, text: &str) -> Result<()> {
    match kind {
        AppKind::Html => check_page(text),
        AppKind::Markdown => check_markdown(text),
        AppKind::Svg => check_svg(text),
    }
}

fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<App> {
    let kind: String = r.get(7)?;
    Ok(App {
        id: r.get(0)?,
        name: r.get(1)?,
        description: r.get(2)?,
        kind: AppKind::parse(&kind).map_err(|e| rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(e)))?,
        can_ask: r.get::<_, i64>(3)? == 1,
        version: r.get(4)?,
        created_at: r.get(5)?,
        updated_at: r.get(6)?,
    })
}

const COLUMNS: &str = "id, name, description, can_ask, version, created_at, updated_at, kind";

fn load(conn: &Connection, id: &str) -> Result<App> {
    conn.query_row(&format!("SELECT {COLUMNS} FROM apps WHERE id = ?1"), [id], from_row)
        .optional()?
        .ok_or(Error::NotFound { what: "app" })
}

pub(crate) fn known_id(id: &str) -> Result<()> {
    if valid_app_id(id) { Ok(()) } else { Err(Error::invalid("id", "must be an app id")) }
}

/// Insert an app (the fields are already checked) and return its new id. At most 30 apps.
pub(crate) fn insert_app(conn: &Connection, name: &str, description: &str, html: &str, kind: AppKind, can_ask: bool, source: AppSource) -> Result<String> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM apps", [], |r| r.get(0))?;
    if usize::try_from(count).unwrap_or(usize::MAX) >= MAX_APPS {
        return Err(Error::conflict("too_many_apps", format!("Orbit keeps at most {MAX_APPS} apps; remove one first")));
    }
    let base = slug(name);
    let mut id = base.clone();
    let mut n = 2;
    while conn.query_row("SELECT 1 FROM apps WHERE id = ?1", [&id], |_| Ok(())).optional()?.is_some() {
        id = format!("{}-{n}", base.chars().take(36).collect::<String>());
        n += 1;
    }
    let now = now_ms();
    conn.execute(
        "INSERT INTO apps (id, name, description, html, can_ask, version, created_at, updated_at, kind) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?6, ?7)",
        params![id, name, description, html, i64::from(can_ask), now, kind.as_str()],
    )?;
    save_version(conn, &id, source)?;
    Ok(id)
}

/// Keep the current state of an app as a version, then drop the versions older than the last 20. Runs in the caller's transaction.
fn save_version(conn: &Connection, id: &str, source: AppSource) -> Result<()> {
    conn.execute(
        "INSERT INTO app_versions (app_id, version, name, description, html, can_ask, saved_at, source, kind) \
         SELECT id, version, name, description, html, can_ask, updated_at, ?2, kind FROM apps WHERE id = ?1",
        params![id, source.as_str()],
    )?;
    conn.execute(
        "DELETE FROM app_versions WHERE app_id = ?1 AND version <= (SELECT version FROM apps WHERE id = ?1) - ?2",
        params![id, APP_VERSIONS_KEPT],
    )?;
    Ok(())
}

/// Replace the fields of an app (already checked). The version goes up by one and the new version is kept.
pub(crate) fn replace_app(conn: &Connection, id: &str, name: &str, description: &str, html: &str, can_ask: bool, source: AppSource) -> Result<()> {
    let changed = conn.execute(
        "UPDATE apps SET name = ?2, description = ?3, html = ?4, can_ask = ?5, version = version + 1, updated_at = ?6 WHERE id = ?1",
        params![id, name, description, html, i64::from(can_ask), now_ms()],
    )?;
    if changed == 0 {
        return Err(Error::NotFound { what: "app" });
    }
    save_version(conn, id, source)
}

/// Delete an app. Its notes and its pending proposals go with it.
pub(crate) fn remove_app(conn: &Connection, id: &str) -> Result<()> {
    if conn.execute("DELETE FROM apps WHERE id = ?1", [id])? == 0 { Err(Error::NotFound { what: "app" }) } else { Ok(()) }
}

fn load_version(conn: &Connection, id: &str, version: u32) -> Result<AppVersionPage> {
    let (name, description, can_ask, saved_at, source, html, kind): (String, String, i64, i64, String, String, String) = conn
        .query_row(
            "SELECT name, description, can_ask, saved_at, source, html, kind FROM app_versions WHERE app_id = ?1 AND version = ?2",
            params![id, version],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )
        .optional()?
        .ok_or(Error::NotFound { what: "version" })?;
    Ok(AppVersionPage { version, name, description, kind: AppKind::parse(&kind)?, can_ask: can_ask == 1, saved_at, source: AppSource::parse(&source)?, html })
}

pub(crate) fn load_app(conn: &Connection, id: &str) -> Result<App> {
    load(conn, id)
}

impl Store {
    /// Every app, newest change first. No page text.
    pub fn list_apps(&self) -> Result<Vec<App>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(&format!("SELECT {COLUMNS} FROM apps ORDER BY updated_at DESC, id"))?;
        Ok(stmt.query_map([], from_row)?.collect::<rusqlite::Result<_>>()?)
    }

    pub fn get_app(&self, id: &str) -> Result<App> {
        known_id(id)?;
        load(&self.lock(), id)
    }

    /// The app with its page.
    pub fn get_app_page(&self, id: &str) -> Result<AppPage> {
        known_id(id)?;
        let conn = self.lock();
        let app = load(&conn, id)?;
        let html = conn.query_row("SELECT html FROM apps WHERE id = ?1", [id], |r| r.get(0))?;
        Ok(AppPage { app, html })
    }

    /// Make an app. The id comes from the name (a slug, with `-2`, `-3` when taken). At most 30 apps.
    pub fn create_app(&self, new: NewApp) -> Result<App> {
        self.create_app_from(new, AppSource::Owner)
    }

    /// `create_app` for a named source. The agent tool uses `Agent`. The page check and the limits are the same.
    pub fn create_app_from(&self, new: NewApp, source: AppSource) -> Result<App> {
        let name = validate::line("name", &new.name, APP_NAME_MAX)?;
        let description = validate::line("description", &new.description, APP_DESCRIPTION_MAX)?;
        check_content(new.kind, &new.html)?;
        let app = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let id = insert_app(&tx, &name, &description, &new.html, new.kind, new.can_ask, source)?;
            tx.commit()?;
            load(&conn, &id)?
        };
        self.emit(vec![Change::new(Collection::Apps, &app.id, ChangeKind::Created)]);
        Ok(app)
    }

    /// Replace the page, name, description and permission of an app. The version goes up by one. The notes stay.
    pub fn update_app(&self, id: &str, update: AppUpdate) -> Result<App> {
        self.update_app_from(id, update, AppSource::Owner)
    }

    /// `update_app` for a named source. The agent tool uses `Agent`. The page check and the limits are the same.
    pub fn update_app_from(&self, id: &str, update: AppUpdate, source: AppSource) -> Result<App> {
        known_id(id)?;
        let name = validate::line("name", &update.name, APP_NAME_MAX)?;
        let description = validate::line("description", &update.description, APP_DESCRIPTION_MAX)?;
        let app = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            // The kind is fixed at creation: the new text is checked as that kind.
            check_content(load(&tx, id)?.kind, &update.html)?;
            replace_app(&tx, id, &name, &description, &update.html, update.can_ask, source)?;
            tx.commit()?;
            load(&conn, id)?
        };
        self.emit(vec![Change::new(Collection::Apps, id, ChangeKind::Updated)]);
        Ok(app)
    }

    /// The kept versions of an app (at most 20), newest first. No page text.
    pub fn list_app_versions(&self, id: &str) -> Result<Vec<AppVersion>> {
        known_id(id)?;
        let conn = self.lock();
        let current = load(&conn, id)?.version;
        let mut stmt = conn.prepare(
            "SELECT version, name, description, can_ask, saved_at, source, kind FROM app_versions WHERE app_id = ?1 ORDER BY version DESC",
        )?;
        let rows = stmt
            .query_map([id], |r| {
                Ok((r.get::<_, u32>(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)?, r.get(4)?, r.get::<_, String>(5)?, r.get::<_, String>(6)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows.into_iter()
            .map(|(version, name, description, can_ask, saved_at, source, kind)| {
                Ok(AppVersion {
                    version,
                    name,
                    description,
                    kind: AppKind::parse(&kind)?,
                    can_ask: can_ask == 1,
                    saved_at,
                    source: AppSource::parse(&source)?,
                    current: version == current,
                })
            })
            .collect()
    }

    /// One kept version with its page. A pruned version is not found.
    pub fn get_app_version(&self, id: &str, version: u32) -> Result<AppVersionPage> {
        known_id(id)?;
        let conn = self.lock();
        load(&conn, id)?;
        load_version(&conn, id, version)
    }

    /// Make a kept version the current app, as a new version with source `restore`. The page check runs again.
    pub fn restore_app(&self, id: &str, version: u32) -> Result<App> {
        known_id(id)?;
        let app = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            load(&tx, id)?;
            let old = load_version(&tx, id, version)?;
            check_content(old.kind, &old.html)?;
            replace_app(&tx, id, &old.name, &old.description, &old.html, old.can_ask, AppSource::Restore)?;
            tx.commit()?;
            load(&conn, id)?
        };
        self.emit(vec![Change::new(Collection::Apps, id, ChangeKind::Updated)]);
        Ok(app)
    }

    /// A real delete: the app and its notes go (the file overwrites the old bytes, ADR-024).
    pub fn delete_app(&self, id: &str) -> Result<()> {
        known_id(id)?;
        remove_app(&self.lock(), id)?;
        self.emit(vec![Change::new(Collection::Apps, id, ChangeKind::Deleted)]);
        Ok(())
    }

    /// One note of an app, or `None`.
    pub fn app_note_get(&self, id: &str, key: &str) -> Result<Option<String>> {
        known_id(id)?;
        let conn = self.lock();
        load(&conn, id)?;
        Ok(conn.query_row("SELECT value FROM app_notes WHERE app_id = ?1 AND key = ?2", params![id, key], |r| r.get(0)).optional()?)
    }

    /// The keys of the notes of an app, sorted.
    pub fn app_note_keys(&self, id: &str) -> Result<Vec<String>> {
        known_id(id)?;
        let conn = self.lock();
        load(&conn, id)?;
        let mut stmt = conn.prepare("SELECT key FROM app_notes WHERE app_id = ?1 ORDER BY key")?;
        Ok(stmt.query_map([id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Keep a note. A key is 1 to 100 characters, a value at most 16 KB, an app at most 64 notes and 256 KB.
    pub fn app_note_set(&self, id: &str, key: &str, value: &str) -> Result<()> {
        known_id(id)?;
        if key.is_empty() || key.chars().count() > APP_NOTE_KEY_MAX {
            return Err(Error::invalid("key", format!("must have 1 to {APP_NOTE_KEY_MAX} characters")));
        }
        if value.len() > APP_NOTE_VALUE_MAX_BYTES {
            return Err(Error::invalid("value", format!("must be at most {} KB", APP_NOTE_VALUE_MAX_BYTES / 1000)));
        }
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        load(&tx, id)?;
        let (count, bytes): (i64, i64) = tx.query_row(
            "SELECT COUNT(*), COALESCE(SUM(length(CAST(key AS BLOB)) + length(CAST(value AS BLOB))), 0) FROM app_notes WHERE app_id = ?1 AND key <> ?2",
            params![id, key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if usize::try_from(count).unwrap_or(usize::MAX) >= APP_NOTES_MAX {
            return Err(Error::conflict("too_many_notes", format!("an app keeps at most {APP_NOTES_MAX} notes")));
        }
        if usize::try_from(bytes).unwrap_or(usize::MAX) + key.len() + value.len() > APP_NOTES_MAX_BYTES {
            return Err(Error::conflict("notes_too_big", format!("an app keeps at most {} KB of notes", APP_NOTES_MAX_BYTES / 1000)));
        }
        tx.execute(
            "INSERT INTO app_notes (app_id, key, value) VALUES (?1, ?2, ?3) ON CONFLICT (app_id, key) DO UPDATE SET value = ?3",
            params![id, key, value],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Remove a note. A missing note is fine.
    pub fn app_note_remove(&self, id: &str, key: &str) -> Result<()> {
        known_id(id)?;
        let conn = self.lock();
        load(&conn, id)?;
        conn.execute("DELETE FROM app_notes WHERE app_id = ?1 AND key = ?2", params![id, key])?;
        Ok(())
    }
}
