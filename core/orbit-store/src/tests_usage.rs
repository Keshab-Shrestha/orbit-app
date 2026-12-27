//! Schema 7 (ADR-030): migration from a schema 6 file, usage events, idempotency, retention and summary buckets.
use super::*;
use crate::time::{iso, now_ms, parse_iso};
use std::sync::Mutex as StdMutex;
use tempfile::TempDir;

type Log = Arc<StdMutex<Vec<Change>>>;

const DAY: i64 = 86_400_000;
const HOUR: i64 = 3_600_000;
/// 2026-11-14T09:00:00Z, which is 18:00 on 14 November in Japan.
const NOW: i64 = 1_794_646_800_000;

fn open() -> (TempDir, Store, Log) {
    let dir = tempfile::tempdir().unwrap();
    let log: Log = Arc::default();
    let sink = log.clone();
    let store = Store::open(dir.path(), Arc::new(move |c| sink.lock().unwrap().push(c))).unwrap();
    (dir, store, log)
}

fn fact(turn: &str, at: i64, input: u64, output: u64) -> UsageFact {
    UsageFact {
        at,
        provider: "codex".into(),
        model: "gpt-x".into(),
        thread_id: "thread-1".into(),
        turn_id: turn.into(),
        input_tokens: input,
        output_tokens: output,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        ok: true,
    }
}

fn rows(s: &Store) -> i64 {
    s.lock().query_row("SELECT COUNT(*) FROM usage_events", [], |r| r.get(0)).unwrap()
}

#[test]
fn a_schema_6_file_moves_to_schema_7_with_a_backup_and_keeps_its_data() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    let a = {
        let v6 = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..6]).unwrap();
        assert_eq!(v6.schema_version().unwrap(), 6);
        super::tests_tier::old_agent(&v6, "Pip")
    };
    let s = Store::open(dir.path(), noop.clone()).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    assert_eq!(s.get_agent(&a.id).unwrap(), a);
    assert_eq!(rows(&s), 0);
    let backup = dir.path().join(format!("{DB_FILE}.pre-v6"));
    assert_eq!(std::fs::metadata(&backup).unwrap().permissions().mode() & 0o777, 0o600);
    let b = rusqlite::Connection::open(&backup).unwrap();
    let has = |name: &str| b.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = ?1", [name], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!((has("usage_events"), has("agents")), (0, 1), "the backup is a schema 6 file");
    drop(s);
    assert!(matches!(Store::open_with(dir.path(), noop, &MIGRATIONS[..6]), Err(Error::SchemaTooNew { found: LATEST_SCHEMA_VERSION, known: 6 })), "an older build refuses a newer file");
}

#[test]
fn the_same_turn_is_one_row_and_the_latest_larger_total_wins() {
    let (_dir, s, log) = open();
    let first = s.record_usage(&[fact("t1", NOW, 100, 10)]).unwrap();
    assert_eq!((first.changed, first.refused), (1, 0));
    // A replay or a reconnect: same numbers, no new row, no change notice.
    log.lock().unwrap().clear();
    assert_eq!(s.record_usage(&[fact("t1", NOW + 5, 100, 10)]).unwrap().changed, 0);
    assert!(log.lock().unwrap().is_empty(), "a replay is silent");
    // The same turn again with larger totals: keep the latest numbers, keep the first time.
    let mut bigger = fact("t1", NOW + 9, 300, 40);
    bigger.model = "gpt-y".into();
    bigger.ok = false;
    assert_eq!(s.record_usage(&[bigger]).unwrap().changed, 1);
    // A smaller total is a stale replay and does not replace the latest.
    assert_eq!(s.record_usage(&[fact("t1", NOW + 12, 150, 20)]).unwrap().changed, 0);
    assert_eq!(rows(&s), 1);
    let (at, input, output, model, ok): (i64, i64, i64, String, i64) =
        s.lock().query_row("SELECT at, input_tokens, output_tokens, model, ok FROM usage_events", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).unwrap();
    assert_eq!((at, input, output, model.as_str(), ok), (NOW, 300, 40, "gpt-y", 0));
    // Another thread with the same turn id is another turn.
    let mut other = fact("t1", NOW, 1, 1);
    other.thread_id = "thread-2".into();
    assert_eq!(s.record_usage(&[other]).unwrap().changed, 1);
    assert_eq!(rows(&s), 2);
    assert_eq!(log.lock().unwrap().iter().map(|c| (c.collection, c.kind)).collect::<Vec<_>>(), [(Collection::Dashboard, ChangeKind::Updated), (Collection::Dashboard, ChangeKind::Updated)]);
}

#[test]
fn a_fact_that_breaks_a_rule_is_refused_and_does_not_stop_the_others() {
    let (_dir, s, _log) = open();
    let mut long = fact("t2", NOW, 1, 1);
    long.model = "m".repeat(201);
    let mut control = fact("turn-three", NOW, 1, 1);
    control.provider = "co\ndex".into();
    let mut empty = fact("t4", NOW, 1, 1);
    empty.thread_id.clear();
    let huge = fact("t5", NOW, MAX_TOKENS + 1, 1);
    let early = fact("t6", -1, 1, 1);
    let report = s.record_usage(&[long, control, empty, huge, early, fact("ok", NOW, 5, 5)]).unwrap();
    assert_eq!((report.changed, report.refused), (1, 5));
    assert_eq!(rows(&s), 1);
    // The edge of the allowed range is allowed.
    assert_eq!(s.record_usage(&[fact("max", NOW, MAX_TOKENS, MAX_TOKENS)]).unwrap().changed, 1);
}

#[test]
fn rows_older_than_400_days_go_when_the_file_opens_and_when_pruned() {
    let dir = tempfile::tempdir().unwrap();
    {
        let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
        let now = now_ms();
        s.record_usage(&[fact("old", now - 401 * DAY, 9, 9), fact("edge", now - 399 * DAY, 9, 9), fact("new", now, 9, 9)]).unwrap();
        assert_eq!(rows(&s), 3);
    }
    let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    let left: Vec<String> = {
        let conn = s.lock();
        let mut stmt = conn.prepare("SELECT turn_id FROM usage_events ORDER BY at").unwrap();
        stmt.query_map([], |r| r.get(0)).unwrap().map(|row| row.unwrap()).collect()
    };
    assert_eq!(left, ["edge", "new"], "open deletes the row beyond 400 days");
    assert_eq!(s.prune_usage(now_ms() + 2 * DAY, USAGE_RETENTION_DAYS).unwrap(), 1, "a later prune deletes what became old");
    assert_eq!(rows(&s), 1);
}

#[test]
fn the_summary_buckets_days_at_the_owners_offset_and_fills_empty_days() {
    let (_dir, s, _log) = open();
    // Japan is UTC+9. NOW is 18:00 on 14 Nov there. The local day 14 Nov began at 2026-11-13T15:00:00Z.
    let local_midnight = NOW - 18 * HOUR;
    let mut a = fact("a", local_midnight + 1, 100, 10); // the first millisecond of 14 Nov in Japan, 13 Nov in UTC
    a.cache_read_tokens = 60;
    a.cache_write_tokens = 20;
    let b = fact("b", local_midnight - 1, 1_000, 100); // the last millisecond of 13 Nov in Japan
    let mut c = fact("c", NOW - 2 * DAY, 5, 5);
    c.provider = "claude".into();
    c.model = "opus".into();
    c.ok = false;
    s.record_usage(&[a, b, c, fact("future", NOW + 2 * DAY, 7, 7)]).unwrap();

    let jp = s.usage_summary(UsageRange::Today, 540, NOW).unwrap();
    assert_eq!(jp.range, "today");
    assert_eq!(jp.days.iter().map(|d| d.day.as_str()).collect::<Vec<_>>(), ["2026-11-14"]);
    assert_eq!((jp.totals.events, jp.totals.input_tokens, jp.totals.output_tokens, jp.totals.total_tokens), (1, 100, 10, 110));
    assert_eq!((jp.totals.cache_read_tokens, jp.totals.cache_write_tokens), (60, 20));
    assert_eq!((jp.from, jp.to), (local_midnight, local_midnight + DAY));

    // The same data at UTC: `a` belongs to 13 Nov, and today (14 Nov UTC) holds nothing yet.
    let utc = s.usage_summary(UsageRange::Today, 0, NOW).unwrap();
    assert_eq!(utc.days.iter().map(|d| (d.day.as_str(), d.totals.events)).collect::<Vec<_>>(), [("2026-11-14", 0)]);

    let week = s.usage_summary(UsageRange::Days7, 540, NOW).unwrap();
    assert_eq!(week.days.len(), 7);
    assert_eq!(week.days.first().unwrap().day, "2026-11-08");
    assert_eq!(week.days.last().unwrap().day, "2026-11-14");
    let by_day: Vec<(&str, u64, u64)> = week.days.iter().map(|d| (d.day.as_str(), d.totals.events, d.totals.total_tokens)).collect();
    assert_eq!(by_day, [("2026-11-08", 0, 0), ("2026-11-09", 0, 0), ("2026-11-10", 0, 0), ("2026-11-11", 0, 0), ("2026-11-12", 1, 10), ("2026-11-13", 1, 1_100), ("2026-11-14", 1, 110)]);
    assert_eq!((week.totals.events, week.totals.failed, week.totals.total_tokens), (3, 1, 1_220), "the future row is outside the range");
    assert_eq!(week.by_provider.iter().map(|p| (p.provider.as_str(), p.totals.total_tokens)).collect::<Vec<_>>(), [("codex", 1_210), ("claude", 10)]);
    assert_eq!(week.by_model.iter().map(|m| (m.provider.as_str(), m.model.as_str(), m.totals.events)).collect::<Vec<_>>(), [("codex", "gpt-x", 2), ("claude", "opus", 1)]);

    let month = s.usage_summary(UsageRange::Days30, -300, NOW).unwrap(); // UTC-5
    assert_eq!(month.days.len(), 30);
    assert_eq!(month.tz_offset_min, -300);
    assert_eq!(month.days.last().unwrap().day, "2026-11-14");
    // An offset outside the real range is clamped, not trusted.
    assert_eq!(s.usage_summary(UsageRange::Today, 100_000, NOW).unwrap().tz_offset_min, MAX_TZ_OFFSET_MIN);
}

#[test]
fn the_summary_json_has_the_documented_shape_and_no_text_but_ids_and_names() {
    let (_dir, s, _log) = open();
    s.record_usage(&[fact("a", NOW, 10, 5)]).unwrap();
    let v = serde_json::to_value(s.usage_summary(UsageRange::Days7, 0, NOW).unwrap()).unwrap();
    assert_eq!(v["range"], "7d");
    assert_eq!(v["tzOffsetMin"], 0);
    assert_eq!(v["retentionDays"], 400);
    assert_eq!(v["totals"], serde_json::json!({"events": 1, "failed": 0, "inputTokens": 10, "outputTokens": 5, "cacheReadTokens": 0, "cacheWriteTokens": 0, "freshInputTokens": 10, "totalTokens": 15}));
    assert_eq!(v["byProvider"][0]["provider"], "codex");
    assert_eq!(v["byProvider"][0]["totalTokens"], 15);
    assert_eq!(v["byModel"][0]["model"], "gpt-x");
    assert_eq!(v["days"][6]["day"], "2026-11-14");
    assert!(v.get("from").is_none() && v.get("to").is_none());
}

#[test]
fn cached_input_is_not_counted_as_new_tokens() {
    // The owner's turn: 394 678 input with 323 456 cache reads and 2 357 output.
    let (_dir, s, _log) = open();
    let mut a = fact("a", NOW - HOUR, 394_678, 2_357);
    a.cache_read_tokens = 323_456;
    // A row where the cache reads exceed the input (bad data): fresh input is clamped at 0, not wrapped.
    let mut b = fact("b", NOW - 2 * HOUR, 10, 1);
    b.cache_read_tokens = 50;
    s.record_usage(&[a]).unwrap();
    let t = s.usage_summary(UsageRange::Today, 0, NOW).unwrap().totals;
    assert_eq!((t.fresh_input_tokens, t.cache_read_tokens, t.output_tokens), (71_222, 323_456, 2_357));
    assert_eq!(t.new_tokens(), 73_579);
    assert_eq!(t.total_tokens, 71_222 + 323_456 + 2_357);
    s.record_usage(&[b]).unwrap();
    let t = s.usage_summary(UsageRange::Today, 0, NOW).unwrap().totals;
    assert_eq!(t.fresh_input_tokens, 71_222, "a row with cache above input adds no fresh input");
}

#[test]
fn the_glance_and_the_brief_follow_the_events() {
    let (_dir, s, _log) = open();
    let on = Capabilities { runner: true, usage: true };
    assert_eq!(s.dashboard_brief(on).unwrap().lines.last().unwrap(), "No usage recorded yet.");
    assert_eq!(s.usage_glance().unwrap(), UsageGlance::default());
    let now = now_ms();
    s.record_usage(&[fact("a", now - HOUR, 1_000, 234), fact("b", now - 30 * HOUR, 5_000, 5_000)]).unwrap();
    assert_eq!(s.usage_glance().unwrap(), UsageGlance { events_total: 2, new_tokens_24h: 1_234, cached_tokens_24h: 0 });
    assert_eq!(s.dashboard_brief(on).unwrap().lines.last().unwrap(), "Usage: 1234 new tokens and 0 cached tokens in the last 24 hours.");
    // Without the observer the page says "not connected yet", even when old rows exist.
    let off = Capabilities { runner: true, usage: false };
    assert_eq!(s.dashboard_brief(off).unwrap().lines.last().unwrap(), "Usage: not connected yet.");
    assert_eq!(parse_iso(&iso(now)), Some(now));
}
