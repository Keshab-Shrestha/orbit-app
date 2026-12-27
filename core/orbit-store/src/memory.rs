//! Memory: kept facts, episodes and notes, plus the suggestions the person accepts or denies (ADR-024).
//! Memory text is private. No error and no log line in this file holds it.
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store, SuggestionSource,
    agents::{ser_iso, string_enum},
    new_id,
    time::now_ms,
    validate::{self, CHAT_TITLE_MAX, MEMORY_SOURCE_MAX, MEMORY_TEXT_MAX},
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

string_enum!(MemoryKind { Fact => "fact", Episode => "episode", Note => "note" });

const DEFAULT_SOURCE: &str = "you told me";
const ITEM_COLS: &str = "id, kind, text, source, created_at, updated_at, source_ref";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryItem {
    pub id: String,
    pub kind: MemoryKind,
    pub text: String,
    /// Where Orbit learned it: a chat title or "you told me".
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_ref: Option<SuggestionSource>,
    #[serde(serialize_with = "ser_iso")]
    pub created_at: i64,
    #[serde(skip)]
    pub updated_at: i64,
}

/// `kind` is `fact` (default) or `note`. An episode comes from keeping a chat.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewMemoryItem {
    pub text: String,
    pub kind: Option<MemoryKind>,
    pub source: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySuggestion {
    pub id: String,
    pub text: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_ref: Option<SuggestionSource>,
    #[serde(serialize_with = "ser_iso")]
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryStatus {
    /// The last finished sync of any enabled source folder. Null when none has finished.
    pub last_indexed_at: Option<String>,
    /// True while a sync of an enabled source folder runs.
    pub indexing: bool,
    /// Episodes that came from a kept chat.
    pub kept_chats: u64,
}

fn read_item(row: &Row<'_>) -> rusqlite::Result<Result<MemoryItem>> {
    let kind: String = row.get(1)?;
    let (id, text, source, created_at, updated_at) = (row.get(0)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?);
    let source_ref = row.get(6)?;
    Ok((|| Ok(MemoryItem { id, kind: MemoryKind::parse(&kind)?, text, source, created_at, updated_at, source_ref: SuggestionSource::decode(source_ref)? }))())
}

fn load(conn: &Connection, id: &str) -> Result<MemoryItem> {
    conn.query_row(&format!("SELECT {ITEM_COLS} FROM memory_items WHERE id = ?1"), [id], read_item)
        .optional()?
        .ok_or(Error::NotFound { what: "memory item" })?
}

pub(crate) fn insert(conn: &Connection, kind: MemoryKind, text: &str, source: &str) -> Result<MemoryItem> {
    let (id, now) = (new_id(), now_ms());
    conn.execute(
        "INSERT INTO memory_items (id, kind, text, source, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        params![id, kind.as_str(), text, source, now],
    )?;
    load(conn, &id)
}

/// The notices for a change to one memory item. A fact is also a node of the brain graph.
pub(crate) fn item_changes(kind: MemoryKind, id: &str, change: ChangeKind) -> Vec<Change> {
    let mut out = vec![Change::new(Collection::Memory, id, change)];
    if kind == MemoryKind::Fact {
        out.push(Change { collection: Collection::Brain, id: None, kind: ChangeKind::Updated });
    }
    out
}

impl Store {
    /// Every kept item, oldest first.
    pub fn list_memory(&self) -> Result<Vec<MemoryItem>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(&format!("SELECT {ITEM_COLS} FROM memory_items ORDER BY created_at, rowid"))?;
        stmt.query_map([], read_item)?.map(|r| r?).collect()
    }

    pub fn add_memory(&self, input: NewMemoryItem) -> Result<MemoryItem> {
        let text = validate::body("text", &input.text, MEMORY_TEXT_MAX)?;
        let kind = input.kind.unwrap_or(MemoryKind::Fact);
        if kind == MemoryKind::Episode {
            return Err(Error::invalid("kind", "must be fact or note"));
        }
        let source = match input.source.as_deref().map(|s| validate::line_or_empty("source", s, MEMORY_SOURCE_MAX)).transpose()? {
            Some(s) if !s.is_empty() => s,
            _ => DEFAULT_SOURCE.to_owned(),
        };
        let item = insert(&self.lock(), kind, &text, &source)?;
        self.emit(item_changes(kind, &item.id, ChangeKind::Created));
        Ok(item)
    }

    /// Change the text of a fact, an episode or a note.
    pub fn edit_memory(&self, id: &str, text: &str) -> Result<MemoryItem> {
        validate::id("id", id)?;
        let text = validate::body("text", text, MEMORY_TEXT_MAX)?;
        let item = {
            let conn = self.lock();
            if conn.execute("UPDATE memory_items SET text = ?2, updated_at = ?3 WHERE id = ?1", params![id, text, now_ms()])? == 0 {
                return Err(Error::NotFound { what: "memory item" });
            }
            load(&conn, id)?
        };
        self.emit(item_changes(item.kind, id, ChangeKind::Updated));
        Ok(item)
    }

    /// Forget one item. This is a real delete: the row is gone and the file bytes are overwritten.
    pub fn forget_memory(&self, id: &str) -> Result<()> {
        validate::id("id", id)?;
        let kind = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let item = load(&tx, id)?;
            if item.kind == MemoryKind::Fact {
                crate::memory_auto::forget_hash(&tx, &item.text)?;
                let original: Option<String> = tx.query_row(
                    "SELECT text FROM memory_suggestions WHERE fact_id = ?1",
                    [id], |r| r.get(0),
                ).optional()?;
                if let Some(original) = original {
                    crate::memory_auto::forget_hash(&tx, &original)?;
                    tx.execute("DELETE FROM memory_suggestions WHERE fact_id = ?1", [id])?;
                }
            }
            crate::rag::forget_embeddings(&tx, "SELECT ?1", [id])?;
            tx.execute("DELETE FROM memory_items WHERE id = ?1", [id])?;
            tx.commit()?;
            item.kind
        };
        self.scrub()?;
        self.emit(item_changes(kind, id, ChangeKind::Deleted));
        Ok(())
    }

    /// Forget every item, or every item of one kind.
    pub fn clear_memory(&self, kind: Option<MemoryKind>) -> Result<()> {
        let removed = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            // A forgotten fact leaves only its hash behind (ADR-086).
            if kind.is_none_or(|k| k == MemoryKind::Fact) {
                let mut stmt = tx.prepare("SELECT text FROM memory_items WHERE kind = 'fact' UNION SELECT text FROM memory_suggestions WHERE state = 'accepted'")?;
                let texts: Vec<String> = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
                for text in texts {
                    crate::memory_auto::forget_hash(&tx, &text)?;
                }
            }
            if kind.is_none_or(|k| k == MemoryKind::Fact) {
                tx.execute("DELETE FROM memory_suggestions WHERE state = 'accepted'", [])?;
            }
            let kind = [kind.map(MemoryKind::as_str)];
            crate::rag::forget_embeddings(&tx, "SELECT id FROM memory_items WHERE ?1 IS NULL OR kind = ?1", kind)?;
            let removed = tx.execute("DELETE FROM memory_items WHERE ?1 IS NULL OR kind = ?1", kind)?;
            tx.commit()?;
            removed
        };
        if removed > 0 {
            self.scrub()?;
            let mut changes = vec![Change { collection: Collection::Memory, id: None, kind: ChangeKind::Deleted }];
            if kind.is_none_or(|k| k == MemoryKind::Fact) {
                changes.push(Change { collection: Collection::Brain, id: None, kind: ChangeKind::Updated });
            }
            self.emit(changes);
        }
        Ok(())
    }

    /// Keep a chat in memory as an episode.
    pub fn keep_chat(&self, title: &str) -> Result<MemoryItem> {
        let title = validate::line_or_empty("title", title, CHAT_TITLE_MAX)?;
        let title = if title.is_empty() { "Untitled chat".to_owned() } else { title };
        let item = insert(&self.lock(), MemoryKind::Episode, &format!("Kept this chat in memory: {title}."), &format!("Chat: {title}"))?;
        self.emit(item_changes(MemoryKind::Episode, &item.id, ChangeKind::Created));
        Ok(item)
    }

    pub fn memory_status(&self) -> Result<MemoryStatus> {
        let conn = self.lock();
        let kept: i64 = conn.query_row("SELECT COUNT(*) FROM memory_items WHERE kind = 'episode'", [], |r| r.get(0))?;
        let (last, indexing): (Option<i64>, bool) = conn.query_row(
            "SELECT MAX(last_sync_at), COALESCE(MAX(status = 'syncing'), 0) FROM brain_sources WHERE enabled = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok(MemoryStatus { last_indexed_at: last.map(crate::time::iso), indexing, kept_chats: u64::try_from(kept).unwrap_or(0) })
    }

    /// Open suggestions, newest first.
    pub fn list_suggestions(&self) -> Result<Vec<MemorySuggestion>> {
        let conn = self.lock();
        let mut stmt =
            conn.prepare("SELECT id, text, source, created_at, source_ref FROM memory_suggestions WHERE state = 'open' ORDER BY created_at DESC, rowid DESC")?;
        let rows = stmt.query_map([], |row| {
            let (id, text, source, created_at, source_ref) = (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?);
            Ok(SuggestionSource::decode(source_ref).map(|source_ref| MemorySuggestion { id, text, source, created_at, source_ref }))
        })?;
        rows.map(|row| row?).collect()
    }

    /// The text of the suggestions that the owner denied. A writer reads it so a denied text does not come back (ADR-085).
    pub fn denied_suggestion_texts(&self) -> Result<Vec<String>> {
        let conn = self.lock();
        let mut stmt = conn.prepare("SELECT text FROM memory_suggestions WHERE state = 'denied' ORDER BY created_at DESC, rowid DESC")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Queue a fact for review, with the same filters used for recallable memory.
    pub fn suggest_fact(&self, text: &str, source: &str, source_ref: Option<SuggestionSource>) -> Result<MemorySuggestion> {
        let text = validate::body("text", text, MEMORY_TEXT_MAX)?;
        let source = validate::line_or_empty("source", source, MEMORY_SOURCE_MAX)?;
        let reference = source_ref.as_ref().map(SuggestionSource::encode).transpose()?;
        let (id, now) = (new_id(), now_ms());
        {
            let conn = self.lock();
            crate::memory_auto::check_fact(&conn, &text)?;
            let mut stmt = conn.prepare("SELECT text FROM memory_suggestions WHERE state IN ('open', 'denied')")?;
            for candidate in stmt.query_map([], |row| row.get::<_, String>(0))? {
                if crate::memory_auto::normal(&candidate?) == crate::memory_auto::normal(&text) {
                    return Err(Error::conflict("known", "This fact already has a suggestion or was declined."));
                }
            }
            conn.execute(
                "INSERT INTO memory_suggestions (id, text, source, created_at, source_ref) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, text, source, now, reference],
            )?;
        }
        self.emit(vec![Change::new(Collection::Memory, &id, ChangeKind::Created)]);
        Ok(MemorySuggestion { id, text, source, created_at: now, source_ref })
    }

    #[cfg(test)]
    pub fn add_suggestion(&self, text: &str, source: &str) -> Result<MemorySuggestion> {
        self.suggest_fact(text, source, None)
    }

    /// Keep the fact. Fails with `already_decided` when the suggestion was accepted or denied.
    pub fn accept_suggestion(&self, id: &str) -> Result<MemoryItem> {
        validate::id("id", id)?;
        let item = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let (text, source, source_ref) = open_suggestion(&tx, id)?;
            crate::memory_auto::check_fact(&tx, &text)?;
            let item = insert(&tx, MemoryKind::Fact, &text, &source)?;
            tx.execute("UPDATE memory_items SET source_ref = ?2 WHERE id = ?1", params![item.id, source_ref])?;
            let item = load(&tx, &item.id)?;
            tx.execute("UPDATE memory_suggestions SET state = 'accepted', fact_id = ?2, decided_at = ?3 WHERE id = ?1", params![id, item.id, now_ms()])?;
            tx.commit()?;
            item
        };
        let mut changes = item_changes(MemoryKind::Fact, &item.id, ChangeKind::Created);
        changes.push(Change::new(Collection::Memory, id, ChangeKind::Updated));
        self.emit(changes);
        Ok(item)
    }

    pub fn deny_suggestion(&self, id: &str) -> Result<()> {
        validate::id("id", id)?;
        {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            open_suggestion(&tx, id)?;
            tx.execute("UPDATE memory_suggestions SET state = 'denied', decided_at = ?2 WHERE id = ?1", params![id, now_ms()])?;
            tx.commit()?;
        }
        self.emit(vec![Change::new(Collection::Memory, id, ChangeKind::Updated)]);
        Ok(())
    }

    /// Take back an accept or a deny. An accepted fact is forgotten (a real delete). An open suggestion stays as it is.
    pub fn undo_suggestion(&self, id: &str) -> Result<()> {
        validate::id("id", id)?;
        let mut changes = vec![Change::new(Collection::Memory, id, ChangeKind::Updated)];
        {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let (state, fact_id): (String, Option<String>) = tx
                .query_row("SELECT state, fact_id FROM memory_suggestions WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?
                .ok_or(Error::NotFound { what: "suggestion" })?;
            if state == "open" {
                return Ok(());
            }
            tx.execute("UPDATE memory_suggestions SET state = 'open', fact_id = NULL, decided_at = NULL WHERE id = ?1", [id])?;
            if let Some(fact) = &fact_id {
                crate::rag::forget_embeddings(&tx, "SELECT ?1", [fact])?;
            }
            if let Some(fact) = fact_id
                && tx.execute("DELETE FROM memory_items WHERE id = ?1", [&fact])? > 0
            {
                changes.extend(item_changes(MemoryKind::Fact, &fact, ChangeKind::Deleted));
            }
            tx.commit()?;
        }
        self.scrub()?;
        self.emit(changes);
        Ok(())
    }
}

/// The text and source of a suggestion that is still open.
fn open_suggestion(conn: &Connection, id: &str) -> Result<(String, String, Option<String>)> {
    let (text, source, state, source_ref): (String, String, String, Option<String>) = conn
        .query_row("SELECT text, source, state, source_ref FROM memory_suggestions WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .optional()?
        .ok_or(Error::NotFound { what: "suggestion" })?;
    if state != "open" {
        return Err(Error::conflict("already_decided", "this suggestion was already accepted or denied"));
    }
    Ok((text, source, source_ref))
}
