use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WriteMemory {
    pub id: Option<String>,
    pub title: String,
    pub body: String,
    pub expected: Option<String>,
    pub base: Option<(String, String)>,
    pub event: Option<String>,
    pub origin: Option<String>,
    #[serde(default)]
    pub neighbors: Vec<String>,
    pub restore: Option<i64>,
    pub head: Option<i64>,
    pub private: Option<bool>,
}

#[derive(Serialize)]
pub struct Revision {
    revision: i64,
    title: String,
    body: String,
    at: i64,
    reason: String,
    origin: Option<String>,
    private: bool,
}

impl Store {
    pub fn memory_history(&self, id: &str) -> Result<Vec<Revision>> {
        validate::id("id", id)?;
        let conn = self.lock();
        let mut stmt=conn.prepare("SELECT revision,title,body,at,reason,origin,EXISTS(SELECT 1 FROM note_privacy WHERE note_id=?1) FROM note_revisions WHERE note_id=?1 ORDER BY revision DESC")?;
        Ok(stmt
            .query_map([id], |r| {
                Ok(Revision {
                    revision: r.get(0)?,
                    title: r.get(1)?,
                    body: r.get(2)?,
                    at: r.get(3)?,
                    reason: r.get(4)?,
                    origin: r.get(5)?,
                    private: r.get(6)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }
    pub fn memory_links(&self) -> Result<serde_json::Value> {
        let conn = self.lock();
        let mut stmt = conn.prepare("SELECT owner,neighbor FROM note_connections WHERE revision=(SELECT max(revision) FROM note_revisions WHERE note_id=owner)")?;
        let links = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let private = conn
            .prepare("SELECT note_id FROM note_privacy")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(serde_json::json!({"links":links,"private":private}))
    }
    pub fn write_memory(&self, input: WriteMemory) -> Result<BrainNode> {
        let mut title = validate::line("title", &input.title, NOTE_TITLE_MAX)?;
        let mut body = validate::text("body", &input.body, NOTE_BODY_MAX)?;
        let event = input
            .event
            .map(|e| validate::line("event", &e, 1024))
            .transpose()?;
        let origin = input
            .origin
            .map(|e| validate::line("origin", &e, 2048))
            .transpose()?;
        let mut conn = self.lock();
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if let Some(ref key) = event
            && let Some(id) = tx
                .query_row(
                    "SELECT note_id FROM note_events WHERE event=?1",
                    [key],
                    |r| r.get::<_, String>(0),
                )
                .optional()?
        {
            return load_note(&tx, &id);
        }
        let mut target = input.id;
        let mut merging = input.expected.is_some();
        if target.is_none() {
            // Authored notes need a matching title and actual shared material.
            let mut stmt=tx.prepare("SELECT id,body FROM brain_notes WHERE title=?1 COLLATE NOCASE AND id NOT IN (SELECT note_id FROM note_privacy) ORDER BY created_at,seq")?;
            for row in stmt.query_map([&title], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })? {
                let (id, old) = row?;
                if old.trim() == body.trim()
                    || (!body.trim().is_empty() && old.split("\n\n").any(|p| p == body.trim()))
                {
                    target = Some(id);
                    body = old;
                    merging = true;
                    break;
                }
                if body.starts_with("Source · ") || old.starts_with("Source · ") {
                    continue;
                }
                if let Some((first, extra)) = body.split_once("\n\n")
                    && first.chars().count() >= 48
                    && first.len() * 100 >= 35 * old.len().min(body.len())
                    && old.split("\n\n").any(|p| p == first)
                {
                    body = if format!("\n\n{old}\n\n").contains(&format!("\n\n{extra}\n\n")) {
                        old
                    } else {
                        validate::text("body", &format!("{old}\n\n{extra}"), NOTE_BODY_MAX)?
                    };
                    target = Some(id);
                    merging = true;
                    break;
                }
            }
        }
        let changed =
            || Error::rejected("changed_since", "Note changed. Reopen the latest version.");
        let now = now_ms();
        let (id, kind, changed_text) = if let Some(id) = target {
            validate::id("id", &id)?;
            let old = load_note(&tx, &id)?;
            let head: i64 = tx.query_row(
                "SELECT max(revision) FROM note_revisions WHERE note_id=?1",
                [&id],
                |r| r.get(0),
            )?;
            if input
                .base
                .as_ref()
                .is_some_and(|(title, body)| *title != old.title || *body != old.body)
                || input.head.is_some_and(|h| h != head)
                || input
                    .expected
                    .as_ref()
                    .is_some_and(|s| *s != old.body || title != old.title || !body.starts_with(s))
            {
                return Err(changed());
            }
            if event.is_some()
                && tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM note_privacy WHERE note_id=?1)",
                    [&id],
                    |r| r.get::<_, bool>(0),
                )?
            {
                return Err(changed());
            }
            if let Some(rev) = input.restore {
                if input.head.is_none() {
                    return Err(changed());
                }
                (title, body) = tx
                    .query_row(
                        "SELECT title,body FROM note_revisions WHERE revision=?1 AND note_id=?2",
                        params![rev, id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?
                    .ok_or_else(changed)?;
            } else if merging {
                title = old.title.clone()
            }
            if let Some(private) = input.private {
                if input.head.is_none() {
                    return Err(changed());
                }
                tx.execute(
                    if private {
                        "INSERT OR IGNORE INTO note_privacy VALUES(?1)"
                    } else {
                        "DELETE FROM note_privacy WHERE note_id=?1"
                    },
                    [&id],
                )?;
                title = old.title.clone();
                body = old.body.clone();
            }
            let dirty = old.title != title || old.body != body;
            if dirty {
                tx.execute("UPDATE brain_notes SET title=?2,body=?3,updated_at=max(updated_at+1,?4) WHERE id=?1",params![id,title,body,now])?;
            }
            (id, ChangeKind::Updated, dirty)
        } else {
            if input.head.is_some() || input.restore.is_some() || input.private.is_some() || merging
            {
                return Err(changed());
            }
            let id = new_id();
            tx.execute("INSERT INTO brain_notes(id,title,body,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)",params![id,title,body,now])?;
            (id, ChangeKind::Created, true)
        };
        let revision: i64 = tx.query_row(
            "SELECT max(revision) FROM note_revisions WHERE note_id=?1",
            [&id],
            |r| r.get(0),
        )?;
        if changed_text {
            tx.execute("INSERT OR IGNORE INTO note_connections(owner,neighbor,revision)
            SELECT owner,neighbor,?1 FROM note_connections WHERE owner=?2 AND revision=coalesce(?3,(SELECT prior FROM note_revisions WHERE revision=?1))",params![revision,id,input.restore])?;
            let reason = if input.restore.is_some() {
                "Restored"
            } else if merging {
                "Merged"
            } else if event.is_some() {
                "Chat research"
            } else {
                "Saved"
            };
            tx.execute(
                "UPDATE note_revisions SET reason=?1,origin=?2 WHERE revision=?3",
                params![reason, origin, revision],
            )?;
        }
        if let Some(key) = event {
            tx.execute(
                "INSERT INTO note_events VALUES(?1,?2,?3,?4)",
                params![key, id, revision, origin],
            )?;
        }
        for neighbor in input.neighbors {
            if neighbor != id && neighbor.len() <= 128 {
                tx.execute(
                    "INSERT OR IGNORE INTO note_connections VALUES(?1,?2,?3)",
                    params![id, neighbor, revision],
                )?;
            }
        }
        let note = load_note(&tx, &id)?;
        tx.commit()?;
        drop(conn);
        self.emit(brain_change(&id, kind));
        Ok(note)
    }
}
