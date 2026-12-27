//! The Home dashboard (ADR-028). Everything here is **derived** from the data that other modules own. The store keeps
//! no second copy of a count, a notice or a brief. The only thing it keeps is the key of a notice that the owner
//! dismissed (`dashboard_dismissals`).
//!
//! The honesty rules:
//! - A number that Orbit cannot know is not here. Token use comes from usage events that the proxy observes (M2,
//!   ADR-030). It is not part of the counts: the proxy adds it. Cost is not known (no price table). Git activity needs
//!   the workspace (M4).
//! - The brief is a template filled with the counts. No model writes it. It makes no claim that the counts do not make.
//! - A notice is a real condition of the data, found again on every read. Nothing here shows a demo notice.
//! - Text of a task or a draft appears in the answer only as the title of its own row. No log line holds it.
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store, UsageGlance,
    agents::ser_iso,
    time::now_ms,
    usage,
};
use rusqlite::{Connection, params};
use serde::Serialize;
use std::collections::HashSet;

const DAY_MS: i64 = 86_400_000;
const WEEK_MS: i64 = 7 * DAY_MS;
/// The list of "needs you" shows the newest items. `needs_you` in the counts is the true total.
pub const NEEDS_YOU_LIMIT: usize = 20;

/// What the running build can do. The proxy knows; the store does not. Used for the notices and the brief.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Capabilities {
    /// Can anything start a workflow or a routine?
    pub runner: bool,
    /// Does Orbit count token use? True when the usage observer runs.
    pub usage: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCounts {
    pub queued: u64,
    pub running: u64,
    pub needs_you: u64,
    pub held: u64,
    pub done: u64,
    pub failed: u64,
    /// Done in the last 24 hours (the Rust core has no time zone data, ADR-023).
    pub done_today: u64,
    /// Failed in the last 7 days.
    pub failed_week: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationCounts {
    pub workflows: u64,
    pub workflows_on: u64,
    pub routines: u64,
    /// Routines that are not paused.
    pub routines_active: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryCounts {
    pub facts: u64,
    pub episodes: u64,
    pub notes: u64,
    pub suggestions_open: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardCounts {
    pub agents: u64,
    pub tasks: TaskCounts,
    /// Always 0. Plans are gone (ADR-147); the field stays until the web contract drops it.
    pub plans_waiting: u64,
    pub replies_waiting: u64,
    /// Tasks that need you, tasks that failed and drafts that wait. The list of items can be shorter (a limit).
    pub needs_you: u64,
    pub automations: AutomationCounts,
    pub memory: MemoryCounts,
    /// For the brief only. Not part of the JSON: the proxy sends usage on its own.
    #[serde(skip)]
    pub usage: UsageGlance,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NeedsKind {
    Approval,
    Failed,
    Reply,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NeedsYouItem {
    pub id: String,
    pub kind: NeedsKind,
    pub title: String,
    pub detail: String,
    pub age_label: String,
    /// For the sort. Not sent.
    #[serde(skip)]
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Brief {
    #[serde(serialize_with = "ser_iso")]
    pub generated_at: i64,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    /// A stable key: a kind and a subject (a count or a folder id). A change in the condition gives a new key.
    pub id: String,
    pub text: String,
    pub numbers: String,
    pub suggested_fix: String,
    pub dismissed: bool,
}

fn count(conn: &Connection, sql: &str, args: &[&dyn rusqlite::ToSql]) -> Result<u64> {
    let n: i64 = conn.query_row(sql, args, |r| r.get(0))?;
    Ok(u64::try_from(n).unwrap_or(0))
}

fn plural(n: u64, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// `now`, `5 min`, `3 h`, `2 d`.
pub fn age_label(now: i64, then: i64) -> String {
    let minutes = (now - then).max(0) / 60_000;
    match minutes {
        0 => "now".to_owned(),
        1..=59 => format!("{minutes} min"),
        60..=1439 => format!("{} h", minutes / 60),
        _ => format!("{} d", minutes / 1440),
    }
}

const INBOX_TASK: &str = "NOT EXISTS (SELECT 1 FROM json_each(tasks.labels) WHERE value = 'from-chat')";

fn counts(conn: &Connection, now: i64) -> Result<DashboardCounts> {
    let mut by_state = std::collections::HashMap::new();
    let mut stmt = conn.prepare("SELECT state, COUNT(*) FROM tasks GROUP BY state")?;
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
        let (state, n) = row?;
        by_state.insert(state, u64::try_from(n).unwrap_or(0));
    }
    let state = |name: &str| by_state.get(name).copied().unwrap_or(0);
    let done_since = now - DAY_MS;
    let failed_since = now - WEEK_MS;
    let tasks = TaskCounts {
        queued: state("queued"),
        running: state("running"),
        needs_you: state("needs-you"),
        held: state("held"),
        done: state("done"),
        failed: state("failed"),
        done_today: count(conn, "SELECT COUNT(*) FROM tasks WHERE state = 'done' AND updated_at >= ?1", &[&done_since])?,
        failed_week: count(conn, "SELECT COUNT(*) FROM tasks WHERE state = 'failed' AND updated_at >= ?1", &[&failed_since])?,
    };
    let replies_waiting = count(conn, "SELECT COUNT(*) FROM reply_drafts WHERE state = 'proposed'", &[])?;
    Ok(DashboardCounts {
        agents: count(conn, "SELECT COUNT(*) FROM agents", &[])?,
        needs_you: count(conn, &format!("SELECT COUNT(*) FROM tasks WHERE state IN ('needs-you', 'failed') AND {INBOX_TASK}"), &[])? + replies_waiting,
        tasks,
        plans_waiting: 0,
        replies_waiting,
        automations: AutomationCounts {
            workflows: count(conn, "SELECT COUNT(*) FROM workflows", &[])?,
            workflows_on: count(conn, "SELECT COUNT(*) FROM workflows WHERE enabled = 1", &[])?,
            routines: count(conn, "SELECT COUNT(*) FROM routines", &[])?,
            routines_active: count(conn, "SELECT COUNT(*) FROM routines WHERE paused = 0", &[])?,
        },
        memory: MemoryCounts {
            facts: count(conn, "SELECT COUNT(*) FROM memory_items WHERE kind = 'fact'", &[])?,
            episodes: count(conn, "SELECT COUNT(*) FROM memory_items WHERE kind = 'episode'", &[])?,
            notes: count(conn, "SELECT COUNT(*) FROM memory_items WHERE kind = 'note'", &[])?,
            suggestions_open: count(conn, "SELECT COUNT(*) FROM memory_suggestions WHERE state = 'open'", &[])?,
        },
        usage: usage::glance(conn, now)?,
    })
}

fn needs_you(conn: &Connection, now: i64) -> Result<Vec<NeedsYouItem>> {
    let mut items = Vec::new();
    let mut task_stmt = conn.prepare(&format!("SELECT id, title, updated_at FROM tasks WHERE state = ?1 AND {INBOX_TASK} ORDER BY updated_at DESC, rowid DESC LIMIT ?2"))?;
    let limit = i64::try_from(NEEDS_YOU_LIMIT).unwrap_or(i64::MAX);
    for (state, kind, detail) in [("needs-you", NeedsKind::Approval, "This task waits for your yes."), ("failed", NeedsKind::Failed, "This task failed.")] {
        for row in task_stmt.query_map(params![state, limit], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))? {
            let (id, title, at) = row?;
            items.push(NeedsYouItem { id, kind, title, detail: detail.to_owned(), age_label: age_label(now, at), at });
        }
    }
    let mut reply_stmt = conn.prepare("SELECT id, sender, channel, created_at FROM reply_drafts WHERE state = 'proposed' ORDER BY created_at DESC, rowid DESC LIMIT ?1")?;
    for row in reply_stmt.query_map([limit], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?)))? {
        let (id, from, channel, at) = row?;
        let title = match from {
            Some(from) => format!("Reply to {from}"),
            None => format!("Reply on {channel}"),
        };
        items.push(NeedsYouItem { id, kind: NeedsKind::Reply, title, detail: "A draft is ready to review.".to_owned(), age_label: age_label(now, at), at });
    }
    items.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.id.cmp(&b.id)));
    items.truncate(NEEDS_YOU_LIMIT);
    Ok(items)
}

/// The lines of the brief. A pure function of the counts and the capabilities, so a test can check each template.
pub fn brief_lines(c: &DashboardCounts, caps: Capabilities) -> Vec<String> {
    let mut lines = vec![match c.needs_you {
        0 => "Nothing needs you now.".to_owned(),
        1 => "1 item needs you.".to_owned(),
        n => format!("{n} items need you."),
    }];
    lines.push(format!("Tasks: {} queued, {} running, {} done in the last 24 hours.", c.tasks.queued, c.tasks.running, c.tasks.done_today));
    let a = &c.automations;
    lines.push(format!("Automations: {} ({} on), {} ({} active).", plural(a.workflows, "flow", "flows"), a.workflows_on, plural(a.routines, "routine", "routines"), a.routines_active));
    if !caps.runner && a.workflows_on + a.routines_active > 0 {
        lines.push("The scheduler does not run yet. Nothing starts your automations.".to_owned());
    }
    lines.push(format!("Memory: {}, {}, {}.", plural(c.memory.facts, "fact", "facts"), plural(c.memory.notes, "note", "notes"), plural(c.memory.episodes, "kept chat", "kept chats")));
    if !caps.usage {
        lines.push("Usage: not connected yet.".to_owned());
    } else if c.usage.events_total == 0 {
        lines.push("No usage recorded yet.".to_owned());
    } else {
        lines.push(format!("Usage: {} new tokens and {} cached tokens in the last 24 hours.", c.usage.new_tokens_24h, c.usage.cached_tokens_24h));
    }
    lines
}

fn all_notices(conn: &Connection, caps: Capabilities, c: &DashboardCounts) -> Result<Vec<Notice>> {
    let mut out = Vec::new();
    let on = c.automations.workflows_on + c.automations.routines_active;
    if !caps.runner && on > 0 {
        out.push(Notice {
            id: "runner-off".to_owned(),
            text: "The scheduler does not run yet.".to_owned(),
            numbers: format!("{}, {}", plural(c.automations.workflows_on, "flow on", "flows on"), plural(c.automations.routines_active, "routine active", "routines active")),
            suggested_fix: "Your automations are saved. Nothing starts them in this build.".to_owned(),
            dismissed: false,
        });
    }
    let n = if c.tasks.failed == 0 {
        0
    } else {
        count(conn, &format!("SELECT COUNT(*) FROM tasks WHERE state = 'failed' AND {INBOX_TASK}"), &[])?
    };
    if n > 0 {
        let recent = count(conn, &format!("SELECT COUNT(*) FROM tasks WHERE state = 'failed' AND updated_at >= ?1 AND {INBOX_TASK}"), &[&(now_ms() - WEEK_MS)])?;
        out.push(Notice {
            id: format!("tasks-failed:{n}"),
            text: if n == 1 { "1 task failed.".to_owned() } else { format!("{n} tasks failed.") },
            numbers: format!("{n} failed, {recent} failed in the last 7 days"),
            suggested_fix: "Open the Board. Look at each failed task. Move it to Queued to try again, or to Done.".to_owned(),
            dismissed: false,
        });
    }
    let mut stmt = conn.prepare("SELECT id, path, status, error_code, note_count FROM brain_sources WHERE enabled = 1 AND status IN ('failed', 'missing') ORDER BY created_at, rowid")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<String>>(3)?, r.get::<_, i64>(4)?)))?;
    for row in rows {
        let (id, path, status, code, notes) = row?;
        let code = code.unwrap_or_else(|| status.clone());
        let text = if status == "missing" { format!("Memory folder {path} is missing.") } else { format!("Memory folder {path} is unreadable ({code}).") };
        out.push(Notice {
            id: format!("source:{id}:{status}:{code}"),
            text,
            numbers: format!("{} kept from this folder", plural(u64::try_from(notes).unwrap_or(0), "note", "notes")),
            suggested_fix: "Check that the folder exists and that Orbit may open it. Then press Sync in Memory.".to_owned(),
            dismissed: false,
        });
    }
    Ok(out)
}

/// The dismissed keys that still match a current notice. Keys of conditions that are gone are deleted.
fn forget_stale(conn: &Connection, current: &[Notice]) -> Result<HashSet<String>> {
    let mut kept = dismissed_ids(conn)?;
    kept.retain(|key| {
        let live = current.iter().any(|n| &n.id == key);
        if !live {
            // A failed delete only leaves a stale key for the next read. The answer stays right.
            let _ = conn.execute("DELETE FROM dashboard_dismissals WHERE notice_id = ?1", [key]);
        }
        live
    });
    Ok(kept)
}

fn dismissed_ids(conn: &Connection) -> Result<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT notice_id FROM dashboard_dismissals")?;
    let ids = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<HashSet<_>>>()?;
    Ok(ids)
}

impl Store {
    /// The counts of the Home dashboard, all from one read.
    pub fn dashboard_counts(&self) -> Result<DashboardCounts> {
        counts(&self.lock(), now_ms())
    }

    /// What needs the owner, newest first, at most [`NEEDS_YOU_LIMIT`] items.
    pub fn dashboard_needs_you(&self) -> Result<Vec<NeedsYouItem>> {
        needs_you(&self.lock(), now_ms())
    }

    /// A short summary made from the counts with fixed templates. No model.
    pub fn dashboard_brief(&self, caps: Capabilities) -> Result<Brief> {
        let now = now_ms();
        let c = counts(&self.lock(), now)?;
        Ok(Brief { generated_at: now, lines: brief_lines(&c, caps) })
    }

    /// The notices that the owner has not dismissed. Each one is a real condition of the data right now.
    /// A dismissal belongs to its condition: when the condition is gone, this read forgets the key. A condition that
    /// comes back then shows again. (The one write that a read makes. It deletes a key only.)
    pub fn dashboard_notices(&self, caps: Capabilities) -> Result<Vec<Notice>> {
        let conn = self.lock();
        let c = counts(&conn, now_ms())?;
        let all = all_notices(&conn, caps, &c)?;
        let dismissed = forget_stale(&conn, &all)?;
        Ok(all.into_iter().filter(|n| !dismissed.contains(&n.id)).collect())
    }

    /// Dismiss one notice. The key is kept, so the same condition stays quiet. A new condition (another count, another
    /// folder problem) has another key and shows.
    /// An id that is not a current notice gives `NotFound`. Dismissing twice is fine.
    pub fn dismiss_dashboard_notice(&self, id: &str, caps: Capabilities) -> Result<()> {
        {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let c = counts(&tx, now_ms())?;
            if !all_notices(&tx, caps, &c)?.iter().any(|n| n.id == id) {
                return Err(Error::NotFound { what: "notice" });
            }
            tx.execute("INSERT OR IGNORE INTO dashboard_dismissals (notice_id, dismissed_at) VALUES (?1, ?2)", params![id, now_ms()])?;
            tx.commit()?;
        }
        self.emit(vec![Change::new(Collection::Dashboard, id, ChangeKind::Updated)]);
        Ok(())
    }
}
