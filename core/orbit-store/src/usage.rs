//! Usage events (ADR-030): token counts that the proxy saw on the sidecar WebSocket. Counts only.
//!
//! The honesty rules:
//! - A row holds ids, a provider, a model and numbers. No prompt, answer, path or tool argument reaches this module.
//! - A turn is one row. A replay does not count twice. A later update of the same turn with larger totals replaces the
//!   numbers (keep the latest). A smaller total is a stale replay and is ignored.
//! - The core has no time zone data. A summary takes the owner's UTC offset in minutes and buckets days with it.
//! - No money here. A price table is a later decision.
use crate::{Change, ChangeKind, Collection, Result, Store, time::{day_string, now_ms}};
use rusqlite::{Connection, params};
use serde::Serialize;
use std::collections::BTreeMap;

const DAY_MS: i64 = 86_400_000;
const MINUTE_MS: i64 = 60_000;
/// How long a usage row is kept.
pub const USAGE_RETENTION_DAYS: i64 = 400;
/// A count above this is not a real count. The table refuses it too.
pub const MAX_TOKENS: u64 = 1_000_000_000_000;
const MAX_PROVIDER: usize = 120;
const MAX_MODEL: usize = 200;
const MAX_ID: usize = 200;
/// The widest UTC offset on Earth is +14:00. The narrowest is -12:00.
pub const MAX_TZ_OFFSET_MIN: i64 = 14 * 60;

/// One finished provider turn. Built by the observer from a frame, checked again by [`Store::record_usage`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsageFact {
    /// When the turn ended, epoch milliseconds.
    pub at: i64,
    pub provider: String,
    pub model: String,
    pub thread_id: String,
    pub turn_id: String,
    /// Includes the cache numbers.
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    /// The turn ended well (`completed`). False for failed, cancelled and interrupted.
    pub ok: bool,
}

impl UsageFact {
    /// Why the fact would not be stored, as a short code. `None` when it is fine.
    fn problem(&self) -> Option<&'static str> {
        let text = |s: &str, max: usize| !s.is_empty() && s.len() <= max && !s.chars().any(char::is_control);
        if self.at < 0 {
            Some("time")
        } else if !text(&self.provider, MAX_PROVIDER) || !text(&self.model, MAX_MODEL) || !text(&self.thread_id, MAX_ID) || !text(&self.turn_id, MAX_ID) {
            Some("text")
        } else if [self.input_tokens, self.output_tokens, self.cache_read_tokens, self.cache_write_tokens].iter().any(|n| *n > MAX_TOKENS) {
            Some("count")
        } else {
            None
        }
    }
}

/// What [`Store::record_usage`] did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Recorded {
    /// Rows that were added or replaced by a larger total.
    pub changed: usize,
    /// Facts that the store refused (a wrong length, a control character, an impossible count).
    pub refused: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsageRange {
    Today,
    Days7,
    Days30,
}

impl UsageRange {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "today" => Some(Self::Today),
            "7d" => Some(Self::Days7),
            "30d" => Some(Self::Days30),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Today => "today",
            Self::Days7 => "7d",
            Self::Days30 => "30d",
        }
    }

    pub fn days(self) -> i64 {
        match self {
            Self::Today => 1,
            Self::Days7 => 7,
            Self::Days30 => 30,
        }
    }
}

/// Sums of a set of rows (ADR-032). `input_tokens` holds the cache numbers, so the parts are split to avoid a double count:
/// `fresh_input_tokens` is `input - cache_read` of each row (at least 0, cache writes stay inside it), `cache_read_tokens` is
/// the cached input, and `total_tokens` is fresh + cached + output.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageTotals {
    pub events: u64,
    /// Turns that did not end well.
    pub failed: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub fresh_input_tokens: u64,
    pub total_tokens: u64,
}

impl UsageTotals {
    /// What costs most: fresh input plus output. Cached input is not in it.
    pub fn new_tokens(&self) -> u64 {
        self.fresh_input_tokens + self.output_tokens
    }

    fn sum_total(&mut self) {
        self.total_tokens = self.fresh_input_tokens + self.cache_read_tokens + self.output_tokens;
    }

    fn add(&mut self, other: &Self) {
        self.events += other.events;
        self.failed += other.failed;
        self.input_tokens += other.input_tokens;
        self.output_tokens += other.output_tokens;
        self.cache_read_tokens += other.cache_read_tokens;
        self.cache_write_tokens += other.cache_write_tokens;
        self.fresh_input_tokens += other.fresh_input_tokens;
        self.sum_total();
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageByProvider {
    pub provider: String,
    #[serde(flatten)]
    pub totals: UsageTotals,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageByModel {
    pub provider: String,
    pub model: String,
    #[serde(flatten)]
    pub totals: UsageTotals,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageDay {
    /// The owner's calendar day, `YYYY-MM-DD`.
    pub day: String,
    #[serde(flatten)]
    pub totals: UsageTotals,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    pub range: &'static str,
    pub tz_offset_min: i64,
    /// First instant of the first day, epoch milliseconds. The route writes ISO text.
    #[serde(skip)]
    pub from: i64,
    #[serde(skip)]
    pub to: i64,
    pub totals: UsageTotals,
    /// Biggest first.
    pub by_provider: Vec<UsageByProvider>,
    pub by_model: Vec<UsageByModel>,
    /// One entry for each day of the range, oldest first. A day with no use has zeros.
    pub days: Vec<UsageDay>,
    pub retention_days: i64,
}

/// A small look at all the usage that is kept: for the brief of the Home page.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct UsageGlance {
    /// Rows kept. Zero means "No usage recorded yet".
    pub events_total: u64,
    /// Fresh input plus output in the last 24 hours (ADR-032).
    pub new_tokens_24h: u64,
    /// Cached input (cache reads) in the last 24 hours.
    pub cached_tokens_24h: u64,
}

fn to_u64(n: i64) -> u64 {
    u64::try_from(n).unwrap_or(0)
}

fn to_i64(n: u64) -> i64 {
    i64::try_from(n).unwrap_or(i64::MAX)
}

pub(crate) fn prune(conn: &Connection, now: i64, days: i64) -> Result<usize> {
    Ok(conn.execute("DELETE FROM usage_events WHERE at < ?1", [now - days * DAY_MS])?)
}

pub(crate) fn glance(conn: &Connection, now: i64) -> Result<UsageGlance> {
    let (events, new, cached): (i64, i64, i64) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(CASE WHEN at >= ?1 THEN MAX(input_tokens - cache_read_tokens, 0) + output_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN at >= ?1 THEN cache_read_tokens ELSE 0 END), 0) FROM usage_events",
        [now - DAY_MS],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    Ok(UsageGlance { events_total: to_u64(events), new_tokens_24h: to_u64(new), cached_tokens_24h: to_u64(cached) })
}

impl Store {
    /// Store finished turns. Idempotent: one row for each (thread, turn). Same turn again with a larger total replaces the
    /// numbers. Facts that break a rule are counted in `refused` and never stored. One transaction.
    pub fn record_usage(&self, facts: &[UsageFact]) -> Result<Recorded> {
        let mut report = Recorded::default();
        {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            {
                let mut stmt = tx.prepare_cached(
                    "INSERT INTO usage_events (at, provider, model, thread_id, turn_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, ok)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                     ON CONFLICT (thread_id, turn_id) DO UPDATE SET
                         provider = excluded.provider, model = excluded.model, input_tokens = excluded.input_tokens,
                         output_tokens = excluded.output_tokens, cache_read_tokens = excluded.cache_read_tokens,
                         cache_write_tokens = excluded.cache_write_tokens, ok = excluded.ok
                     WHERE excluded.input_tokens + excluded.output_tokens > usage_events.input_tokens + usage_events.output_tokens",
                )?;
                for fact in facts {
                    if fact.problem().is_some() {
                        report.refused += 1;
                        continue;
                    }
                    report.changed += stmt.execute(params![
                        fact.at,
                        fact.provider,
                        fact.model,
                        fact.thread_id,
                        fact.turn_id,
                        to_i64(fact.input_tokens),
                        to_i64(fact.output_tokens),
                        to_i64(fact.cache_read_tokens),
                        to_i64(fact.cache_write_tokens),
                        i64::from(fact.ok),
                    ])?;
                }
            }
            tx.commit()?;
        }
        if report.changed > 0 {
            self.emit(vec![Change::new(Collection::Dashboard, "usage", ChangeKind::Updated)]);
        }
        Ok(report)
    }

    /// Delete the rows older than `days` days. Returns how many. The proxy calls it once a day. `open` calls it too.
    pub fn prune_usage(&self, now: i64, days: i64) -> Result<usize> {
        prune(&self.lock(), now, days)
    }

    /// Totals, groups and one bucket for each day of `range`. A day runs from midnight to midnight at the owner's offset.
    /// `tz_offset_min` is clamped to the range of real offsets.
    pub fn usage_summary(&self, range: UsageRange, tz_offset_min: i64, now: i64) -> Result<UsageSummary> {
        let offset = tz_offset_min.clamp(-MAX_TZ_OFFSET_MIN, MAX_TZ_OFFSET_MIN);
        let offset_ms = offset * MINUTE_MS;
        let today = (now + offset_ms).div_euclid(DAY_MS); // the owner's day number
        let first = today - (range.days() - 1);
        let from = first * DAY_MS - offset_ms;
        let to = (today + 1) * DAY_MS - offset_ms;
        let conn = self.lock();
        let mut stmt = conn.prepare_cached(
            "SELECT (at + ?1) / ?2 AS d, provider, model, COUNT(*), SUM(1 - ok), SUM(input_tokens), SUM(output_tokens), SUM(cache_read_tokens), SUM(cache_write_tokens), SUM(MAX(input_tokens - cache_read_tokens, 0))
             FROM usage_events WHERE at >= ?3 AND at < ?4 GROUP BY d, provider, model",
        )?;
        let rows = stmt.query_map(params![offset_ms, DAY_MS, from, to], |r| {
            let n = |i: usize| r.get::<_, i64>(i).map(to_u64);
            let mut totals = UsageTotals { events: n(3)?, failed: n(4)?, input_tokens: n(5)?, output_tokens: n(6)?, cache_read_tokens: n(7)?, cache_write_tokens: n(8)?, fresh_input_tokens: n(9)?, total_tokens: 0 };
            totals.sum_total();
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, totals))
        })?;
        let mut days: BTreeMap<i64, UsageTotals> = (first..=today).map(|d| (d, UsageTotals::default())).collect();
        let mut providers: BTreeMap<String, UsageTotals> = BTreeMap::new();
        let mut models: BTreeMap<(String, String), UsageTotals> = BTreeMap::new();
        let mut totals = UsageTotals::default();
        for row in rows {
            let (day, provider, model, t) = row?;
            days.entry(day).or_default().add(&t);
            providers.entry(provider.clone()).or_default().add(&t);
            models.entry((provider, model)).or_default().add(&t);
            totals.add(&t);
        }
        let mut by_provider: Vec<UsageByProvider> = providers.into_iter().map(|(provider, totals)| UsageByProvider { provider, totals }).collect();
        by_provider.sort_by(|a, b| b.totals.total_tokens.cmp(&a.totals.total_tokens).then_with(|| a.provider.cmp(&b.provider)));
        let mut by_model: Vec<UsageByModel> = models.into_iter().map(|((provider, model), totals)| UsageByModel { provider, model, totals }).collect();
        by_model.sort_by(|a, b| b.totals.total_tokens.cmp(&a.totals.total_tokens).then_with(|| (&a.provider, &a.model).cmp(&(&b.provider, &b.model))));
        Ok(UsageSummary {
            range: range.as_str(),
            tz_offset_min: offset,
            from,
            to,
            totals,
            by_provider,
            by_model,
            days: days.into_iter().map(|(d, totals)| UsageDay { day: day_string(d), totals }).collect(),
            retention_days: USAGE_RETENTION_DAYS,
        })
    }

    /// Rows kept, and tokens in the last 24 hours.
    pub fn usage_glance(&self) -> Result<UsageGlance> {
        glance(&self.lock(), now_ms())
    }
}
