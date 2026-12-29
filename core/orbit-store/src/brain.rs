//! Brain: the notes the person writes, the links between them, and the source folders the person adds (ADR-024).
//! The graph also shows kept facts as nodes, and the documents of enabled source folders (ADR-025, `index`).
//! Note and document text is private. No error and no log line in this file holds it.
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store,
    agents::{ser_iso, string_enum},
    index::{self, DocLink, LinkKind},
    new_id,
    time::now_ms,
    validate::{self, NOTE_BODY_MAX, NOTE_TITLE_MAX, PATH_MAX, SEARCH_MAX},
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

/// `Source` is a document of a source folder (made by the reader, M1c). The person writes notes. Facts come from memory.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BrainNodeKind {
    Note,
    Fact,
    Source,
}
string_enum!(SourceStatus { Idle => "idle", Synced => "synced", Syncing => "syncing", Failed => "failed", Missing => "missing" });

const FACT_TITLE_CHARS: usize = 60;
const SEARCH_LIMIT: i64 = 50;
const SEARCH_WORDS_MAX: usize = 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrainNode {
    pub id: String,
    pub kind: BrainNodeKind,
    pub title: String,
    pub body: String,
    #[serde(serialize_with = "ser_iso")]
    pub updated_at: i64,
    /// For a document: the source folder it comes from.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_id: Option<String>,
    /// For a document: its path inside the source folder, with `/`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// For a document in a search answer: the text around the match.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snippet: Option<String>,
}

/// A `[[link]]` from one node to another. `to` is null when no node has that title (a ghost).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrainEdge {
    pub from: String,
    pub to: Option<String>,
    pub target_title: String,
    pub resolved: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrainSource {
    pub id: String,
    pub path: String,
    /// The consent to read this folder. It starts off. The reader reads a source only while this is true.
    pub enabled: bool,
    /// Stored and returned. The reader does not use it: its meaning is not defined yet.
    pub include_documents: bool,
    pub status: SourceStatus,
    /// Documents that Orbit keeps from this folder.
    pub note_count: u64,
    pub last_sync_at: Option<String>,
    /// Files of the last sync that Orbit did not read (unreadable, too large, not UTF-8).
    pub skipped_count: u64,
    /// Why the last sync did not run or stopped: a code, never a path.
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BrainGraph {
    pub nodes: Vec<BrainNode>,
    pub edges: Vec<BrainEdge>,
    pub sources: Vec<BrainSource>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewNote {
    pub title: String,
    pub body: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourcePatch {
    pub enabled: Option<bool>,
    pub include_documents: Option<bool>,
}

// ---- links ----

/// The titles inside `[[...]]`, in order. A title is one or more characters that are not `]`.
fn link_titles(text: &str) -> Vec<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i + 1 < bytes.len() {
        if bytes[i] == b'[' && bytes[i + 1] == b'[' {
            let start = i + 2;
            let mut end = start;
            while end < bytes.len() && bytes[end] != b']' {
                end += 1;
            }
            if end > start && bytes[end..].starts_with(b"]]") {
                out.push(text[start..end].trim().to_owned());
                i = end + 2;
                continue;
            }
        }
        i += 1;
    }
    out
}

/// Edges from the links in every note and fact body, and from the stored links of documents.
/// A `[[title]]` goes to the first node with that title (case-insensitive), or to a document with that file name.
/// A Markdown link to a `.md` file goes to the document at that path in the same source.
pub(crate) fn edges_of(nodes: &[BrainNode], doc_links: &[DocLink]) -> Vec<BrainEdge> {
    let mut by_title = std::collections::HashMap::new();
    for node in nodes {
        by_title.entry(node.title.to_lowercase()).or_insert(node.id.as_str());
    }
    // ponytail: a file name matches in any source. Prefer the same source if two sources hold the same name.
    for node in nodes.iter().filter(|n| n.path.is_some()) {
        by_title.entry(index::file_stem(node.path.as_deref().unwrap_or_default()).to_lowercase()).or_insert(node.id.as_str());
    }
    let by_path: std::collections::HashMap<(&str, &str), &str> =
        nodes.iter().filter_map(|n| Some(((n.source_id.as_deref()?, n.path.as_deref()?), n.id.as_str()))).collect();
    let mut edges: Vec<BrainEdge> = nodes
        .iter()
        .filter(|node| node.kind != BrainNodeKind::Source)
        .flat_map(|node| {
            link_titles(&node.body).into_iter().map(|target_title| {
                let to = by_title.get(&target_title.to_lowercase()).map(|id| (*id).to_owned());
                BrainEdge { from: node.id.clone(), resolved: to.is_some(), to, target_title }
            })
        })
        .collect();
    edges.extend(doc_links.iter().map(|link| {
        let (to, target_title) = match link.kind {
            LinkKind::Wiki => (by_title.get(&link.target.to_lowercase()), link.target.clone()),
            LinkKind::Path => (by_path.get(&(link.source_id.as_str(), link.target.as_str())), index::file_stem(&link.target)),
        };
        let to = to.map(|id| (*id).to_owned());
        BrainEdge { from: link.from.clone(), resolved: to.is_some(), to, target_title }
    }));
    edges
}

fn fact_title(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= FACT_TITLE_CHARS {
        return flat;
    }
    format!("{}…", flat.chars().take(FACT_TITLE_CHARS).collect::<String>())
}

// ---- rows ----

fn note_node(row: &Row<'_>) -> rusqlite::Result<BrainNode> {
    Ok(BrainNode { id: row.get(0)?, kind: BrainNodeKind::Note, title: row.get(1)?, body: row.get(2)?, updated_at: row.get(3)?, source_id: None, path: None, snippet: None })
}

fn read_source(row: &Row<'_>) -> rusqlite::Result<Result<BrainSource>> {
    let status: String = row.get(4)?;
    let (note_count, last, skipped): (i64, Option<i64>, i64) = (row.get(5)?, row.get(6)?, row.get(7)?);
    let error_code: Option<String> = row.get(8)?;
    let (id, path, enabled, include_documents) = (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?);
    Ok(SourceStatus::parse(&status).map(|status| BrainSource {
        id,
        path,
        enabled,
        include_documents,
        status,
        note_count: u64::try_from(note_count).unwrap_or(0),
        last_sync_at: last.map(crate::time::iso),
        skipped_count: u64::try_from(skipped).unwrap_or(0),
        error_code,
    }))
}

const SOURCE_COLS: &str = "id, path, enabled, include_documents, status, note_count, last_sync_at, skipped_count, error_code";

pub(crate) fn load_source(conn: &Connection, id: &str) -> Result<BrainSource> {
    conn.query_row(&format!("SELECT {SOURCE_COLS} FROM brain_sources WHERE id = ?1"), [id], read_source)
        .optional()?
        .ok_or(Error::NotFound { what: "source" })?
}

fn load_note(conn: &Connection, id: &str) -> Result<BrainNode> {
    conn.query_row("SELECT id, title, body, updated_at FROM brain_notes WHERE id = ?1", [id], note_node)
        .optional()?
        .ok_or(Error::NotFound { what: "note" })
}

fn notes(conn: &Connection) -> Result<Vec<BrainNode>> {
    let mut stmt = conn.prepare("SELECT id, title, body, updated_at FROM brain_notes ORDER BY created_at, seq")?;
    Ok(stmt.query_map([], note_node)?.collect::<rusqlite::Result<_>>()?)
}

fn facts(conn: &Connection) -> Result<Vec<BrainNode>> {
    let mut stmt = conn.prepare("SELECT id, text, updated_at FROM memory_items WHERE kind = 'fact' ORDER BY created_at, rowid")?;
    let rows = stmt.query_map([], |r| {
        let text: String = r.get(1)?;
        Ok(BrainNode { id: r.get(0)?, kind: BrainNodeKind::Fact, title: fact_title(&text), body: text, updated_at: r.get(2)?, source_id: None, path: None, snippet: None })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The words of a search text as an FTS5 query: each word is quoted and matches as a prefix. Only letters and
/// digits survive, so the text cannot change the query syntax. `None` when no word is left.
fn fts_query(text: &str) -> Option<String> {
    let words: Vec<String> =
        text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).take(SEARCH_WORDS_MAX).map(|w| format!("\"{w}\"*")).collect();
    (!words.is_empty()).then(|| words.join(" "))
}

/// A folder path as the person typed it, made absolute and checked. It reads no file: only the folder entry itself.
/// `~` and `~/...` start at the home folder. The stored path is the real path (links and `..` resolved).
fn source_path(raw: &str) -> Result<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err(Error::invalid("path", "must not be empty"));
    }
    if raw.chars().count() > PATH_MAX || raw.chars().any(char::is_control) {
        return Err(Error::invalid("path", "is too long or holds control characters"));
    }
    let not_absolute = || Error::rejected("path_not_absolute", "the folder path must start with / or ~/");
    let path: PathBuf = if raw == "~" || raw.starts_with("~/") {
        let home = std::env::var_os("HOME").filter(|h| !h.is_empty()).ok_or_else(not_absolute)?;
        Path::new(&home).join(raw.trim_start_matches('~').trim_start_matches('/'))
    } else {
        PathBuf::from(raw)
    };
    if !path.is_absolute() {
        return Err(not_absolute());
    }
    let real = std::fs::canonicalize(&path).map_err(|e| match e.kind() {
        std::io::ErrorKind::PermissionDenied => Error::rejected("path_not_accessible", "Orbit may not open this folder"),
        _ => Error::rejected("path_not_found", "no folder exists at this path"),
    })?;
    if !real.is_dir() {
        return Err(Error::rejected("path_not_a_folder", "the path is a file, not a folder"));
    }
    if index::too_broad(&real, std::env::var_os("HOME").and_then(|h| std::fs::canonicalize(h).ok()).as_deref()) {
        return Err(Error::rejected("path_too_broad", "this folder is too broad: choose a folder of notes"));
    }
    real.into_os_string().into_string().map_err(|_| Error::rejected("path_not_found", "the path is not valid text"))
}

/// Check a folder path the way a source folder is checked: absolute or `~/`, exists, a folder, not too broad.
/// Returns the real path. Reads no file. A project folder uses the same rule (M1d-2).
pub fn folder_path(raw: &str) -> Result<String> {
    source_path(raw)
}

fn brain_change(id: &str, kind: ChangeKind) -> Vec<Change> {
    vec![Change::new(Collection::Brain, id, kind)]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SourceChunk {
    title: String,
    body: String,
    origin: String,
}

impl Store {
    pub fn import_chunks(&self, chunks: Vec<SourceChunk>) -> Result<usize> {
        if chunks.is_empty() || chunks.len() > 64 {
            return Err(Error::invalid("chunks", "expected 1 to 64 chunks"));
        }
        let mut values = Vec::with_capacity(chunks.len());
        for chunk in chunks {
            if !chunk.body.starts_with("Source · ") {
                return Err(Error::invalid("body", "missing source header"));
            }
            values.push((
                validate::line("title", &chunk.title, NOTE_TITLE_MAX)?,
                validate::text("body", &chunk.body, NOTE_BODY_MAX)?,
                validate::line("origin", &chunk.origin, 2048)?,
            ));
        }
        let mut conn = self.lock();
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let placeholders = vec!["?"; values.len()].join(",");
        let mut existing = tx.prepare(&format!("SELECT body FROM brain_notes WHERE body IN ({placeholders})"))?;
        let mut known = existing.query_map(rusqlite::params_from_iter(values.iter().map(|v| &v.1)), |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<std::collections::HashSet<_>>>()?;
        drop(existing);
        let mut changes = Vec::new();
        for (title, body, origin) in values {
            if !known.insert(body.clone()) { continue; }
            let id = new_id();
            tx.execute("INSERT INTO brain_notes(id,title,body,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)",
                params![id,title,body,now_ms()])?;
            tx.execute("UPDATE note_revisions SET reason='Saved',origin=?1 WHERE note_id=?2", params![origin,id])?;
            changes.extend(brain_change(&id, ChangeKind::Created));
        }
        tx.commit()?;
        drop(conn);
        let saved = changes.len();
        if saved > 0 { self.emit(changes); }
        Ok(saved)
    }

    /// Notes, kept facts and documents (as nodes), the links between them, and the source folders.
    /// A document node has an excerpt as its body. Search or the store holds the full text.
    pub fn brain_graph(&self) -> Result<BrainGraph> {
        let conn = self.lock();
        let mut nodes = notes(&conn)?;
        nodes.extend(facts(&conn)?);
        nodes.extend(index::document_nodes(&conn)?);
        let mut stmt = conn.prepare(&format!("SELECT {SOURCE_COLS} FROM brain_sources ORDER BY created_at, rowid"))?;
        let sources = stmt.query_map([], read_source)?.map(|r| r?).collect::<Result<Vec<_>>>()?;
        drop(stmt);
        let links = index::document_links(&conn)?;
        drop(conn);
        Ok(BrainGraph { edges: edges_of(&nodes, &links), nodes, sources })
    }

    pub fn create_note(&self, input: NewNote) -> Result<BrainNode> {
        let (title, body) = (validate::line("title", &input.title, NOTE_TITLE_MAX)?, validate::text("body", &input.body, NOTE_BODY_MAX)?);
        let (id, now) = (new_id(), now_ms());
        let note = {
            let conn = self.lock();
            conn.execute("INSERT INTO brain_notes (id, title, body, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)", params![id, title, body, now])?;
            load_note(&conn, &id)?
        };
        self.emit(brain_change(&id, ChangeKind::Created));
        Ok(note)
    }

    pub fn update_note(&self, id: &str, input: NewNote) -> Result<BrainNode> {
        validate::id("id", id)?;
        let (title, body) = (validate::line("title", &input.title, NOTE_TITLE_MAX)?, validate::text("body", &input.body, NOTE_BODY_MAX)?);
        let note = {
            let conn = self.lock();
            if conn.execute("UPDATE brain_notes SET title = ?2, body = ?3, updated_at = ?4 WHERE id = ?1", params![id, title, body, now_ms()])? == 0 {
                return Err(Error::NotFound { what: "note" });
            }
            load_note(&conn, id)?
        };
        self.emit(brain_change(id, ChangeKind::Updated));
        Ok(note)
    }

    /// Delete a note. The row and its search entry go in one transaction. Links to it become ghosts.
    pub fn delete_note(&self, id: &str) -> Result<()> {
        validate::id("id", id)?;
        {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            crate::rag::forget_embeddings(&tx, "SELECT ?1", [id])?;
            if tx.execute("DELETE FROM brain_notes WHERE id = ?1", [id])? == 0 {
                return Err(Error::NotFound { what: "note" });
            }
            // The trigger marks the search entry deleted. A merge removes the old words from the index file.
            // ponytail: merges the whole index on every delete. Fine for a person's notes; run it in batches if that grows large.
            tx.execute("INSERT INTO brain_fts (brain_fts) VALUES ('optimize')", [])?;
            tx.commit()?;
        }
        self.scrub()?;
        self.emit(brain_change(id, ChangeKind::Deleted));
        Ok(())
    }

    /// Notes, then documents of enabled source folders, whose title or text holds every word of `query`
    /// (each word as a prefix), best match first in each group. At most 50 in all. An empty query answers every note
    /// and no document. The search covers notes and documents, not kept facts.
    pub fn search_notes(&self, query: &str) -> Result<Vec<BrainNode>> {
        let query = query.trim();
        if query.chars().count() > SEARCH_MAX {
            return Err(Error::invalid("query", format!("must have at most {SEARCH_MAX} characters")));
        }
        let conn = self.lock();
        if query.is_empty() {
            return notes(&conn);
        }
        let Some(fts) = fts_query(query) else { return Ok(Vec::new()) };
        let mut stmt = conn.prepare(
            "SELECT n.id, n.title, n.body, n.updated_at FROM brain_fts JOIN brain_notes n ON n.seq = brain_fts.rowid
             WHERE brain_fts MATCH ?1 ORDER BY rank LIMIT ?2",
        )?;
        let mut hits: Vec<BrainNode> = stmt.query_map(params![fts, SEARCH_LIMIT], note_node)?.collect::<rusqlite::Result<_>>()?;
        // ponytail: notes come first. Documents fill what is left of the 50. Merge by rank if notes crowd documents out.
        let room = SEARCH_LIMIT - i64::try_from(hits.len()).unwrap_or(SEARCH_LIMIT);
        if room > 0 {
            hits.extend(index::search_documents(&conn, &fts, room)?);
        }
        Ok(hits)
    }

    /// Record a source folder. The folder must exist now. Orbit does not read it (M1c) and consent starts off.
    pub fn add_source(&self, path: &str) -> Result<BrainSource> {
        let path = source_path(path)?;
        let (id, now) = (new_id(), now_ms());
        let source = {
            let conn = self.lock();
            if conn.query_row("SELECT EXISTS (SELECT 1 FROM brain_sources WHERE path = ?1)", [&path], |r| r.get(0))? {
                return Err(Error::conflict("source_exists", "this folder is already a source"));
            }
            conn.execute("INSERT INTO brain_sources (id, path, created_at) VALUES (?1, ?2, ?3)", params![id, path, now])?;
            load_source(&conn, &id)?
        };
        self.emit(brain_change(&id, ChangeKind::Created));
        Ok(source)
    }

    /// Change the consent or the documents switch. Turning `enabled` on starts the first sync (on its own thread).
    /// Turning it off stops a running sync and deletes every document, link and index entry of the source (a real delete).
    pub fn update_source(self: &Arc<Self>, id: &str, patch: SourcePatch) -> Result<BrainSource> {
        validate::id("id", id)?;
        if patch.enabled == Some(false) {
            self.cancel_sync(id); // before the lock: a batch in flight must not write after the purge
        }
        let (turned_on, purged, source) = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let current = load_source(&tx, id)?;
            let enabled = patch.enabled.unwrap_or(current.enabled);
            tx.execute(
                "UPDATE brain_sources SET enabled = ?2, include_documents = ?3 WHERE id = ?1",
                params![id, enabled, patch.include_documents.unwrap_or(current.include_documents)],
            )?;
            let turned_off = current.enabled && !enabled;
            if turned_off {
                index::purge_for_source(&tx, id)?;
                tx.execute("UPDATE brain_sources SET status = 'idle', note_count = 0, last_sync_at = NULL, skipped_count = 0, error_code = NULL WHERE id = ?1", [id])?;
            }
            tx.commit()?;
            (enabled && !current.enabled, turned_off, load_source(&conn, id)?)
        };
        if purged {
            self.scrub()?;
        }
        self.emit(brain_change(id, ChangeKind::Updated));
        if purged || turned_on {
            self.emit(vec![Change { collection: Collection::Memory, id: None, kind: ChangeKind::Updated }]);
        }
        if turned_on {
            return self.start_sync(id);
        }
        Ok(source)
    }

    /// Remove a source and every document that came from it (a real delete).
    pub fn remove_source(&self, id: &str) -> Result<()> {
        validate::id("id", id)?;
        self.cancel_sync(id);
        {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            index::purge_for_source(&tx, id)?;
            if tx.execute("DELETE FROM brain_sources WHERE id = ?1", [id])? == 0 {
                return Err(Error::NotFound { what: "source" });
            }
            tx.commit()?;
        }
        self.scrub()?;
        self.emit(brain_change(id, ChangeKind::Deleted));
        self.emit(vec![Change { collection: Collection::Memory, id: None, kind: ChangeKind::Updated }]);
        Ok(())
    }

    /// Start a sync of an enabled source and return at once with the run state. The reader runs on its own thread
    /// and sends `brain` changes as it goes. A disabled source gives `source_disabled`. A folder that is gone or
    /// refused gives a source with status `missing` or `failed` and an `errorCode`.
    pub fn sync_source(self: &Arc<Self>, id: &str) -> Result<BrainSource> {
        validate::id("id", id)?;
        self.start_sync(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_titles_match_the_web_pattern() {
        assert_eq!(link_titles("See [[A]] and [[ B c ]], not [x] or [[]] or [[open"), ["A", "B c"]);
        assert_eq!(link_titles("[[[a]]"), ["[a"]);
        assert!(link_titles("[[a]").is_empty());
    }

    #[test]
    fn search_words_cannot_change_the_query() {
        assert_eq!(fts_query("tile  quote").as_deref(), Some("\"tile\"* \"quote\"*"));
        assert_eq!(fts_query("\"x\" OR -y*").as_deref(), Some("\"x\"* \"OR\"* \"y\"*"));
        assert_eq!(fts_query("!!! ---"), None);
    }

    #[test]
    fn a_fact_title_is_one_short_line() {
        assert_eq!(fact_title("a\n  b"), "a b");
        assert_eq!(fact_title(&"x".repeat(61)).chars().count(), 61);
    }
}

#[path="memory_journal.rs"]
pub mod journal;
