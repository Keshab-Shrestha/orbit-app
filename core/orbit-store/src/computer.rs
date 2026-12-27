//! Computer control settings and the audit log (ADR-037). The settings are one row. The audit is content free: the action
//! kind, the app name, the decision word and its code, and the effect word. No typed text, no label, no goal.
use crate::{Change, ChangeKind, Collection, Error, Result, Store, time::iso};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

pub const COMPUTER_AUDIT_RETENTION_DAYS: i64 = 90;
pub const COMPUTER_AUDIT_LIMIT: usize = 200;
/// ADR-058: 0 means no limit. These are the upper bounds of a limit that the owner sets by hand.
pub const MAX_STEPS: u32 = 1_000_000;
pub const MAX_MINUTES: u32 = 100_000;
pub const PREVIEW_MIN: u32 = 20;
pub const PREVIEW_MAX: u32 = 500;
const DAY_MS: i64 = 86_400_000;
const APP_NAME_MAX: usize = 64;
const CHORD_MAX_PARTS: usize = 4;
const MODIFIERS: &[&str] = &[
    "fn", "ctrl", "opt", "cmd", "shift", "leftCtrl", "rightCtrl", "leftOpt", "rightOpt", "leftCmd", "rightCmd", "leftShift", "rightShift",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerSettings {
    pub enabled: bool,
    pub max_steps: u32,
    pub max_minutes: u32,
    pub halt_chord: String,
    pub typed_text_preview_chars: u32,
    /// Stage 5 (ADR-053): the owner's switch for live input. Off by default. It is one of several gates.
    pub live_input: bool,
    /// ADR-061: stop the session when the owner touches the keyboard or mouse. On by default (a NULL column reads as on).
    pub takeover_stop: bool,
}

/// A change to the settings. A field that is absent stays.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ComputerSettingsPatch {
    pub enabled: Option<bool>,
    pub max_steps: Option<u32>,
    pub max_minutes: Option<u32>,
    pub halt_chord: Option<String>,
    pub typed_text_preview_chars: Option<u32>,
    pub live_input: Option<bool>,
    pub takeover_stop: Option<bool>,
}

/// One audit row to write. The words come from the session, which owns them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComputerAuditInput {
    pub session_id: String,
    pub step: u32,
    pub action_kind: String,
    /// `None` or `-` stores no app.
    pub app_name: Option<String>,
    pub verdict: String,
    pub code: String,
    pub effect: Option<String>,
    /// ADR-060: content-free timing in ms. `None` when no driver call ran or for a row that is not a step.
    pub driver_ms: Option<u64>,
    pub step_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerAuditRow {
    pub id: i64,
    pub at: String,
    pub session_id: String,
    pub step: u32,
    pub action_kind: String,
    pub app_name: Option<String>,
    pub verdict: String,
    pub code: String,
    pub effect: Option<String>,
    pub driver_ms: Option<i64>,
    pub step_ms: Option<i64>,
}

/// A time that cannot be stored (over one day) is cut to the column limit.
fn clamp_ms(ms: u64) -> i64 {
    i64::try_from(ms.min(86_400_000)).unwrap_or(86_400_000)
}

fn load_settings(conn: &Connection) -> Result<ComputerSettings> {
    Ok(conn.query_row(
        "SELECT enabled, max_steps, max_minutes, halt_chord, typed_text_preview_chars, live_input, takeover_stop FROM computer_settings WHERE id = 1",
        [],
        |r| {
            Ok(ComputerSettings {
                enabled: r.get(0)?,
                max_steps: r.get(1)?,
                max_minutes: r.get(2)?,
                halt_chord: r.get(3)?,
                typed_text_preview_chars: r.get(4)?,
                live_input: r.get(5)?,
                takeover_stop: r.get::<_, Option<bool>>(6)?.unwrap_or(false), // ADR-066: off until the owner turns it on
            })
        },
    )?)
}

/// The grammar of `web/src/orbit/voice/chords.ts`, for a halt chord: modifier words (any case in, canonical case out), at most
/// four parts, no repeat, and exactly one key, last. A halt chord needs a modifier. `esc` is allowed here (and `escape` is
/// stored as `esc`): the halt chord is the one chord that may use it.
pub fn check_halt_chord(input: &str) -> Result<String> {
    let bad = |m: &str| Error::invalid("haltChord", m.to_owned());
    let parts: Vec<&str> = input.split('+').map(str::trim).collect();
    if parts.iter().any(|p| p.is_empty()) {
        return Err(bad("must be like ctrl+opt+esc"));
    }
    if parts.len() > CHORD_MAX_PARTS {
        return Err(bad("must have at most four keys"));
    }
    let (mut seen, mut out, mut keys) = (Vec::<String>::new(), Vec::<String>::new(), 0);
    for part in &parts {
        let modifier = MODIFIERS.iter().find(|m| m.eq_ignore_ascii_case(part));
        let word = modifier.map_or_else(|| part.to_ascii_lowercase(), |m| (*m).to_owned());
        let word = if word == "escape" { "esc".to_owned() } else { word };
        if seen.iter().any(|s| s.eq_ignore_ascii_case(&word)) {
            return Err(bad("a key appears twice"));
        }
        seen.push(word.clone());
        if modifier.is_none() {
            if !is_key(&word) {
                return Err(bad("a part is not a modifier or a key"));
            }
            keys += 1;
        } else if keys > 0 {
            return Err(bad("put the key last"));
        }
        out.push(word);
    }
    if keys != 1 || out.len() < 2 {
        return Err(bad("needs at least one modifier and exactly one key"));
    }
    Ok(out.join("+"))
}

fn is_key(w: &str) -> bool {
    let fkey = w.strip_prefix('f').and_then(|n| n.parse::<u8>().ok()).is_some_and(|n| (1..=20).contains(&n));
    (w.len() == 1 && w.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())) || matches!(w, "space" | "tab" | "return" | "esc") || fkey
}

pub(crate) fn prune_audit(conn: &Connection, now: i64, days: i64) -> Result<usize> {
    Ok(conn.execute("DELETE FROM computer_audit WHERE at < ?1", [now - days * DAY_MS])?)
}

fn clean_app(name: &Option<String>) -> Option<String> {
    let s: String = name.as_deref()?.chars().filter(|c| !c.is_control()).take(APP_NAME_MAX).collect();
    (!s.is_empty() && s != "-").then_some(s)
}

impl Store {
    pub fn computer_settings(&self) -> Result<ComputerSettings> {
        load_settings(&self.lock())
    }

    pub fn update_computer_settings(&self, patch: ComputerSettingsPatch) -> Result<ComputerSettings> {
        if patch.max_steps.is_some_and(|n| !(0..=MAX_STEPS).contains(&n)) {
            return Err(Error::invalid("maxSteps", format!("must be from 0 to {MAX_STEPS} (0 is no limit)")));
        }
        if patch.max_minutes.is_some_and(|n| !(0..=MAX_MINUTES).contains(&n)) {
            return Err(Error::invalid("maxMinutes", format!("must be from 0 to {MAX_MINUTES} (0 is no limit)")));
        }
        if patch.typed_text_preview_chars.is_some_and(|n| !(PREVIEW_MIN..=PREVIEW_MAX).contains(&n)) {
            return Err(Error::invalid("typedTextPreviewChars", format!("must be from {PREVIEW_MIN} to {PREVIEW_MAX}")));
        }
        let chord = patch.halt_chord.as_deref().map(check_halt_chord).transpose()?;
        let settings = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let cur = load_settings(&tx)?;
            tx.execute(
                "UPDATE computer_settings SET enabled = ?1, max_steps = ?2, max_minutes = ?3, halt_chord = ?4, typed_text_preview_chars = ?5, live_input = ?6, takeover_stop = ?7 WHERE id = 1",
                params![
                    patch.enabled.unwrap_or(cur.enabled),
                    patch.max_steps.unwrap_or(cur.max_steps),
                    patch.max_minutes.unwrap_or(cur.max_minutes),
                    chord.unwrap_or(cur.halt_chord),
                    patch.typed_text_preview_chars.unwrap_or(cur.typed_text_preview_chars),
                    patch.live_input.unwrap_or(cur.live_input),
                    patch.takeover_stop.unwrap_or(cur.takeover_stop),
                ],
            )?;
            tx.commit()?;
            load_settings(&conn)?
        };
        self.emit(vec![Change::new(Collection::Computer, "settings", ChangeKind::Updated)]);
        Ok(settings)
    }

    /// Append rows in one transaction. One change notice for the batch.
    pub fn append_computer_audit(&self, rows: &[ComputerAuditInput], now: i64) -> Result<()> {
        if rows.is_empty() {
            return Ok(());
        }
        {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            for r in rows {
                tx.execute(
                    "INSERT INTO computer_audit (at, session_id, step, action_kind, app_name, verdict, code, effect, driver_ms, step_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![now, r.session_id, r.step, r.action_kind, clean_app(&r.app_name), r.verdict, r.code, r.effect, r.driver_ms.map(clamp_ms), r.step_ms.map(clamp_ms)],
                )?;
            }
            tx.commit()?;
        }
        self.emit(vec![Change { collection: Collection::Computer, id: Some("audit".into()), kind: ChangeKind::Created }]);
        Ok(())
    }

    /// The newest 200 rows, newest first.
    pub fn computer_audit(&self) -> Result<Vec<ComputerAuditRow>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT id, at, session_id, step, action_kind, app_name, verdict, code, effect, driver_ms, step_ms FROM computer_audit ORDER BY id DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map([i64::try_from(COMPUTER_AUDIT_LIMIT).unwrap_or(200)], |r| {
            Ok(ComputerAuditRow {
                id: r.get(0)?,
                at: iso(r.get(1)?),
                session_id: r.get(2)?,
                step: r.get(3)?,
                action_kind: r.get(4)?,
                app_name: r.get(5)?,
                verdict: r.get(6)?,
                code: r.get(7)?,
                effect: r.get(8)?,
                driver_ms: r.get(9)?,
                step_ms: r.get(10)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }
}
