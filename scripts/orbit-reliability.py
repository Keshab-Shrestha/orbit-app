"""Report local Orbit health without loading conversation text or contacting providers."""
import argparse
import json
import sqlite3
import subprocess
import time
from datetime import datetime
from contextlib import closing
from pathlib import Path

MINUTE = 60_000
DAY = 1440 * MINUTE
MIB = 1024**2


def interrupted(prev, cur):
    return (prev["started"] != cur["started"] or cur["at"] - prev["at"] > 7 * MINUTE
            or ("interrupted" in cur.keys() and cur["interrupted"]))


def observations(rows, field):
    windows = 0
    longest = 0
    start = None
    for i, row in enumerate(rows):
        if not row[field]:
            start = None
            continue
        if start is None or interrupted(rows[i - 1], row):
            windows += 1
            start = row["at"]
        longest = max(longest, row["at"] - start)
    return {"windows": windows, "longest_observed_minutes": round(longest / MINUTE, 2),
            "last_count": rows[-1][field], "peak": max(row[field] for row in rows)}


def mac_power_events():
    events = []
    with subprocess.Popen(["/usr/bin/pmset", "-g", "log"], stdout=subprocess.PIPE,
                          text=True, errors="replace") as process:
        for line in process.stdout:
            fields = line.split(None, 4)
            if len(fields) < 4 or fields[3] not in ("Sleep", "Wake", "DarkWake"):
                continue
            try:
                stamp = datetime.strptime(" ".join(fields[:3]), "%Y-%m-%d %H:%M:%S %z")
            except ValueError:
                continue
            events.append((int(stamp.timestamp() * 1000), fields[3]))
    if process.returncode:
        raise OSError("Power history unavailable")
    return events


def correlate_power(rows, events):
    sleeps = sorted(at for at, kind in events if kind == "Sleep")
    wakes = sorted(at for at, kind in events if kind in ("Wake", "DarkWake"))
    gaps_with_sleep = near_wake = contacts = 0
    for prev, row in zip(rows, rows[1:]):
        if row["at"] - prev["at"] <= 7 * MINUTE:
            continue
        gaps_with_sleep += int(any(prev["at"] < at <= row["at"] for at in sleeps))
        if any(abs(at - row["at"]) <= MINUTE for at in wakes):
            near_wake += 1
            contacts += int(bool(row["missing"]))
    return {"gaps_including_sleep": gaps_with_sleep, "gaps_ending_near_wake": near_wake,
            "post_gap_contact_alerts_near_wake": contacts}


def report(db, now, power_events=None):
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "mac_reliability" not in tables:
        return {"status": "Waiting for the first Mac sample", "samples": 0}
    db.row_factory = sqlite3.Row
    rows = list(db.execute("SELECT * FROM mac_reliability WHERE at BETWEEN ? AND ? ORDER BY at",
                           (now - 7 * DAY - 10 * MINUTE, now)))
    if not rows:
        return {"status": "No recent samples", "samples": 0}
    first, last = rows[0], rows[-1]
    segment = first["at"]
    longest = 0
    gaps = []
    restarts = 0
    restart_gaps = 0
    missing_after_gap = 0
    covered = 0
    for prev, cur in zip(rows, rows[1:]):
        diff = cur["at"] - prev["at"]
        changed = cur["started"] != prev["started"]
        restarts += int(changed)
        if diff > 7 * MINUTE or changed:
            segment = cur["at"]
        if diff > 7 * MINUTE:
            gaps.append(diff)
            restart_gaps += int(changed)
            missing_after_gap += int(bool(cur["missing"]))
        elif not changed:
            covered += diff
        longest = max(longest, cur["at"] - segment)
    age = now - last["at"]
    if age > 7 * MINUTE:
        gaps.append(age)
    def checkpoints(span):
        return {str(h): span >= h * 60 * MINUTE for h in (1, 6, 24, 72, 168)}
    def peak(field):
        return max((r[field] for r in rows if r[field] is not None), default=None)
    def mib(value):
        return round(value / MIB, 1) if value is not None else None
    def count(field):
        return sum(bool(r[field]) for r in rows)
    result = {
        "status": "Stale samples" if age > 7 * MINUTE else "Collecting" if longest < 7 * DAY else "Seven-day span observed",
        "samples": len(rows), "last_sample_age_minutes": round(age / MINUTE, 1),
        "observed_hours": round((last["at"] - first["at"]) / (60 * MINUTE), 2),
        "longest_same_session_hours": round(longest / (60 * MINUTE), 2),
        "checkpoints_hours": checkpoints(longest),
        "latest_continuous_window": {
            "fresh": age <= 7 * MINUTE,
            "hours": round((last["at"] - segment) / (60 * MINUTE), 2),
            "checkpoints_hours": checkpoints(last["at"] - segment),
            "samples": sum(row["at"] >= segment for row in rows),
            "last_counts": {field: last[field] for field in
                            ("active", "queued", "quiet", "missing", "failed", "orphans", "engines", "disk_holds")},
        },
        "sampled_hours_excluding_breaks": round(covered / (60 * MINUTE), 2),
        "gap_breakdown": {"between_sessions": restart_gaps, "same_session": len(gaps) - restart_gaps - int(age > 7 * MINUTE),
                          "stale_tail": int(age > 7 * MINUTE)},
        "contact_alert_samples_immediately_after_gap": missing_after_gap,
        "observed_windows": {field: observations(rows, field) for field in ("missing", "failed", "quiet")},
        "session_changes": restarts, "gaps_over_7_minutes": len(gaps),
        "longest_gap_minutes": round(max(gaps, default=0) / MINUTE, 1),
        "sidecar_rss_mib": {"first": mib(first["rss"]), "peak": mib(peak("rss")), "last": mib(last["rss"])},
        "peak_process_tree_rss_mib": mib(peak("tree_rss")), "peak_host_cpu_percent": peak("cpu"),
        "peak_active_agents": peak("active"), "peak_queued": peak("queued"),
        "samples_with": {field: count(field) for field in ("quiet","missing","failed","orphans","engines","disk_holds")},
        "pressure_samples": sum(r["pressure"] in ("high","critical") for r in rows),
        "missing_resource_samples": sum(r["pressure"] is None or r["tree_rss"] is None for r in rows),
    }
    if power_events is not None:
        result["power_history"] = correlate_power(rows, power_events)
    if "mac_reliability_events" in tables:
        events = list(db.execute("SELECT * FROM mac_reliability_events WHERE at BETWEEN ? AND ? ORDER BY at",
                                 (now - 7 * DAY, now)))
        if events:
            result["activity"] = {
                "readings": len(events),
                "last_age_minutes": round((now - events[-1]["at"]) / MINUTE, 2),
                "monitor_interruptions": sum(row["interrupted"] for row in events),
                "observed_windows": {field: observations(events, field)
                                     for field in ("active", "queued", "quiet", "failed", "local", "remote", "provider")},
            }
    if {"orchestration_v2_projection_runs", "task_runs", "orchestration_v2_projection_subagents"} <= tables:
        result["agent_run_outcomes"] = dict(db.execute("""
            SELECT r.status, count(*) FROM orchestration_v2_projection_runs r
            WHERE unixepoch(r.requested_at) BETWEEN ? AND ?
              AND (EXISTS (SELECT 1 FROM task_runs t WHERE t.thread_id=r.thread_id)
                OR EXISTS (SELECT 1 FROM orchestration_v2_projection_subagents a WHERE a.child_thread_id=r.thread_id))
            GROUP BY r.status""", (first["at"] // 1000, now // 1000)))
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path, default=Path.home() / ".orbit")
    parser.add_argument("--power-events", action="store_true",
                        help="Compare sample gaps with this Mac's local sleep and wake times")
    args = parser.parse_args()
    events = None
    if args.power_events:
        try:
            events = mac_power_events()
        except OSError as error:
            parser.error(str(error))
    path = (args.home / "userdata/statev2.sqlite").resolve()
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=3)) as db:
        db.execute("PRAGMA query_only=ON")
        print(json.dumps(report(db, int(time.time() * 1000), events), indent=2))
