//! Reply drafts (ADR-028): a draft answer to a message from a channel. The owner reads it, edits it, and then inserts
//! or dismisses it.
//!
//! Rules:
//! - **Insert never sends.** It marks the draft `inserted` and gives back its text. The UI puts that text on the
//!   clipboard or in the composer. Sending a message for the owner needs the owner's explicit approval for each message.
//!   That is a later capability. No code in this file or in the proxy posts a message anywhere.
//! - The text of a message and of a draft is private. No error and no log line in this file holds it.
//! - An agent saves a draft with the tool `reply_draft` (ADR-102, through the helper socket and [`Store::save_reply_draft`]).
//!   No HTTP route makes a draft. A draft never sends. The text of a mail is untrusted input: the owner reads every draft.
//! - A draft may carry a `source_ref` (the id of the source message). The same channel and `source_ref` give one draft only.
//!   A draft that the owner dismissed stays known, so it does not come back.
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store,
    agents::{ser_iso, string_enum},
    new_id,
    runs::ser_iso_opt,
    time::now_ms,
    validate::{self, ROLE_MAX},
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

pub const MAX_REPLY_DRAFTS: usize = 500;
/// The message is an excerpt. The writer cuts it. The store refuses a longer one.
pub const MESSAGE_EXCERPT_MAX: usize = 1_000;
pub const DRAFT_MAX: usize = 20_000;
pub const CHANNEL_MAX: usize = 40;
pub const SOURCE_REF_MAX: usize = 200;
const SENDER_MAX: usize = ROLE_MAX;

string_enum!(ReplyState { Proposed => "proposed", Inserted => "inserted", Dismissed => "dismissed" });

/// What `clear_reply_drafts` deletes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReplyScope {
    /// Drafts that are inserted or dismissed.
    Decided,
    /// Every draft, also the ones that wait for a decision.
    All,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyDraft {
    pub id: String,
    /// The channel the message came from, for example `Telegram`.
    pub channel: String,
    /// Who wrote the message, when known.
    pub from: Option<String>,
    /// An excerpt of the message.
    pub message: String,
    /// The draft text.
    pub text: String,
    pub state: ReplyState,
    #[serde(serialize_with = "ser_iso")]
    pub created_at: i64,
    #[serde(serialize_with = "ser_iso_opt")]
    pub decided_at: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewReplyDraft {
    pub channel: String,
    #[serde(default)]
    pub from: Option<String>,
    pub message: String,
    pub text: String,
    /// The id of the source message (for example a Gmail message id). Used to avoid a second draft for the same message.
    #[serde(default)]
    pub source_ref: Option<String>,
}

/// The result of [`Store::save_reply_draft`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SavedDraft {
    /// A new draft waits for the owner.
    Created(ReplyDraft),
    /// A draft with the same channel and `source_ref` exists. It is untouched, whatever its state.
    Known(ReplyDraft),
}

/// Remove control characters (also new lines and tabs): for a one-line field that an agent sends.
pub fn strip_controls(value: &str) -> String {
    value.chars().filter(|c| !c.is_control()).collect()
}

/// The first [`MESSAGE_EXCERPT_MAX`] characters of a message (after trimming). A cut never splits a character.
pub fn excerpt(message: &str) -> String {
    message.trim().chars().take(MESSAGE_EXCERPT_MAX).collect()
}

const COLS: &str = "id, channel, sender, message, draft, state, created_at, decided_at";

fn read(row: &Row<'_>) -> rusqlite::Result<Result<ReplyDraft>> {
    let state: String = row.get(5)?;
    let (id, channel, from, message, text) = (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?);
    let (created_at, decided_at) = (row.get(6)?, row.get(7)?);
    Ok(ReplyState::parse(&state).map(|state| ReplyDraft { id, channel, from, message, text, state, created_at, decided_at }))
}

fn load(conn: &Connection, id: &str) -> Result<ReplyDraft> {
    conn.query_row(&format!("SELECT {COLS} FROM reply_drafts WHERE id = ?1"), [id], read)
        .optional()?
        .ok_or(Error::NotFound { what: "reply draft" })?
}

fn open_draft(conn: &Connection, id: &str) -> Result<ReplyDraft> {
    let draft = load(conn, id)?;
    if draft.state != ReplyState::Proposed {
        return Err(Error::conflict("already_decided", "the draft is already inserted or dismissed"));
    }
    Ok(draft)
}

impl Store {
    /// Every draft, oldest first.
    pub fn list_reply_drafts(&self) -> Result<Vec<ReplyDraft>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(&format!("SELECT {COLS} FROM reply_drafts ORDER BY created_at, rowid"))?;
        stmt.query_map([], read)?.map(|r| r?).collect()
    }

    /// A new draft waits for the owner (`proposed`). Same as [`Store::save_reply_draft`], and it gives the draft in both cases.
    pub fn create_reply_draft(&self, input: NewReplyDraft) -> Result<ReplyDraft> {
        Ok(match self.save_reply_draft(input)? {
            SavedDraft::Created(d) | SavedDraft::Known(d) => d,
        })
    }

    /// Save a draft that waits for the owner (`proposed`). One lock holds the look-up and the insert. A draft with the same
    /// channel and `source_ref` is returned as `Known` and is not changed, also when the owner dismissed it. The limit
    /// of drafts applies to a new draft only. No error holds the message or the text.
    pub fn save_reply_draft(&self, input: NewReplyDraft) -> Result<SavedDraft> {
        let channel = validate::line("channel", &input.channel, CHANNEL_MAX)?;
        let from = input.from.as_deref().map(|f| validate::line_or_empty("from", f, SENDER_MAX)).transpose()?.filter(|f| !f.is_empty());
        let source_ref = input.source_ref.as_deref().map(|r| validate::line_or_empty("sourceRef", r, SOURCE_REF_MAX)).transpose()?.filter(|r| !r.is_empty());
        let message = validate::body("message", &input.message, MESSAGE_EXCERPT_MAX)?;
        let text = validate::body("text", &input.text, DRAFT_MAX)?;
        let (id, now) = (new_id(), now_ms());
        let draft = {
            let conn = self.lock();
            if let Some(r) = &source_ref {
                let known = conn
                    .query_row(&format!("SELECT {COLS} FROM reply_drafts WHERE channel = ?1 AND source_ref = ?2"), params![channel, r], read)
                    .optional()?
                    .transpose()?;
                if let Some(known) = known {
                    return Ok(SavedDraft::Known(known));
                }
            }
            let count: i64 = conn.query_row("SELECT COUNT(*) FROM reply_drafts", [], |r| r.get(0))?;
            if usize::try_from(count).unwrap_or(usize::MAX) >= MAX_REPLY_DRAFTS {
                return Err(Error::conflict("limit_reached", format!("at most {MAX_REPLY_DRAFTS} reply drafts")));
            }
            conn.execute(
                "INSERT INTO reply_drafts (id, channel, sender, message, draft, created_at, source_ref) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![id, channel, from, message, text, now, source_ref],
            )?;
            load(&conn, &id)?
        };
        self.emit(vec![Change::new(Collection::Replies, &id, ChangeKind::Created)]);
        Ok(SavedDraft::Created(draft))
    }

    /// Change the text of a draft that waits for a decision. A decided draft gives `already_decided`.
    pub fn edit_reply_draft(&self, id: &str, text: &str) -> Result<ReplyDraft> {
        validate::id("id", id)?;
        let text = validate::body("text", text, DRAFT_MAX)?;
        let draft = {
            let conn = self.lock();
            open_draft(&conn, id)?;
            conn.execute("UPDATE reply_drafts SET draft = ?2 WHERE id = ?1", params![id, text])?;
            load(&conn, id)?
        };
        self.emit(vec![Change::new(Collection::Replies, id, ChangeKind::Updated)]);
        Ok(draft)
    }

    /// Mark a draft `inserted` and give it back, with its text. **This sends nothing.** The caller puts the text on the
    /// clipboard or in the composer. A message sent for the owner needs the owner's approval for each message (ADR-028).
    pub fn insert_reply_draft(&self, id: &str) -> Result<ReplyDraft> {
        self.decide_reply(id, ReplyState::Inserted)
    }

    /// Mark a draft `dismissed`. The text stays until a clear (`clear_reply_drafts`).
    pub fn dismiss_reply_draft(&self, id: &str) -> Result<ReplyDraft> {
        self.decide_reply(id, ReplyState::Dismissed)
    }

    fn decide_reply(&self, id: &str, to: ReplyState) -> Result<ReplyDraft> {
        validate::id("id", id)?;
        let draft = {
            let conn = self.lock();
            open_draft(&conn, id)?;
            conn.execute("UPDATE reply_drafts SET state = ?2, decided_at = ?3 WHERE id = ?1", params![id, to.as_str(), now_ms()])?;
            load(&conn, id)?
        };
        self.emit(vec![Change::new(Collection::Replies, id, ChangeKind::Updated)]);
        Ok(draft)
    }

    /// Hard delete: the rows go, the old bytes are overwritten (`secure_delete`), and the log is cut (`scrub`).
    /// Returns how many drafts were deleted.
    pub fn clear_reply_drafts(&self, scope: ReplyScope) -> Result<u64> {
        let sql = match scope {
            ReplyScope::Decided => "DELETE FROM reply_drafts WHERE state <> 'proposed'",
            ReplyScope::All => "DELETE FROM reply_drafts",
        };
        let removed = self.lock().execute(sql, [])?;
        if removed > 0 {
            self.scrub()?;
            self.emit(vec![Change { collection: Collection::Replies, id: None, kind: ChangeKind::Deleted }]);
        }
        Ok(u64::try_from(removed).unwrap_or(0))
    }
}
