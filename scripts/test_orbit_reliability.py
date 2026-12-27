"""Offline Mac release and reliability scenarios using temporary SQLite profiles."""
import importlib.util
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Reporting(unittest.TestCase):
    def test_observed_windows_do_not_bridge_recovery_restart_or_sleep(self):
        r = load("orbit-reliability")
        rows = [dict(at=m*r.MINUTE, started=s, missing=n, interrupted=i)
                for m,s,n,i in [(0,0,1,0),(5,0,2,0),(10,0,0,0),(15,0,1,0),
                                (25,0,1,0),(26,1,1,0),(28,1,1,1),(31,1,0,0)]]
        self.assertEqual(r.observations(rows, "missing"),
                         dict(windows=5, longest_observed_minutes=5, last_count=0, peak=2))

    def test_power_events_match_only_the_first_observation_after_a_gap(self):
        r = load("orbit-reliability")
        rows = [dict(at=m*r.MINUTE, missing=1) for m in (0, 5, 25, 30, 40)]
        events = [(m*r.MINUTE,kind) for m,kind in [(5,"Wake"),(8,"Sleep"),(24.5,"DarkWake"),
                                                    (25,"Wake"),(30,"Wake"),(42,"Wake")]]
        self.assertEqual(r.correlate_power(rows,events),
                         dict(gaps_including_sleep=1,gaps_ending_near_wake=1,post_gap_contact_alerts_near_wake=1))

    def test_long_run_and_restart(self):
        r = load("orbit-reliability")
        with closing(sqlite3.connect(":memory:")) as db:
            self.assertEqual(r.report(db, 0)["samples"], 0)
            db.execute("""CREATE TABLE mac_reliability (
                at INTEGER PRIMARY KEY, started, rss, tree_rss, cpu, pressure, active, queued, quiet,
                missing, failed, orphans, engines, disk_holds)""")
            end = 7 * r.DAY
            db.executemany("INSERT INTO mac_reliability VALUES (?,1,1048576,2097152,20,'normal',3,0,0,0,0,0,0,0)",
                           [(i,) for i in range(0, end + 1, 5 * r.MINUTE)])
            db.executescript("""
                CREATE TABLE orchestration_v2_projection_runs(thread_id, status, requested_at);
                CREATE TABLE orchestration_v2_projection_subagents(child_thread_id);
                CREATE TABLE task_runs(thread_id);
                INSERT INTO orchestration_v2_projection_runs VALUES
                  ('both','completed','1970-01-01'),('child','failed','1970-01-01'),
                  ('user','running','1970-01-01'),('old','failed','1969-01-01');
                INSERT INTO orchestration_v2_projection_subagents VALUES ('both'),('child');
                INSERT INTO task_runs VALUES ('both'),('old');
            """)
            clean = r.report(db, end)
            self.assertEqual(clean["agent_run_outcomes"], {"completed":1,"failed":1})
            self.assertTrue(all(clean["checkpoints_hours"].values()))
            self.assertEqual(clean["peak_process_tree_rss_mib"], 2)
            db.execute("DELETE FROM mac_reliability WHERE at > ? AND at < ?", (r.DAY, 2 * r.DAY))
            db.execute("UPDATE mac_reliability SET started=2,disk_holds=1 WHERE at>=?", (4 * r.DAY,))
            result = r.report(db, end)
            self.assertFalse(result["checkpoints_hours"]["168"])
            self.assertEqual(result["session_changes"], 1)
            self.assertEqual(result["gaps_over_7_minutes"], 1)
            self.assertGreater(result["samples_with"]["disk_holds"], 0)
            self.assertEqual(result["latest_continuous_window"]["hours"], 72)
            self.assertFalse(result["latest_continuous_window"]["checkpoints_hours"]["168"])
            self.assertFalse(r.report(db, end + r.DAY)["latest_continuous_window"]["fresh"])
            self.assertEqual(r.report(db, end + r.DAY)["status"], "Stale samples")
            db.execute("UPDATE mac_reliability SET started=3 WHERE at=?", (end,))
            db.executescript("""
                CREATE TABLE mac_reliability_events (
                    at INTEGER PRIMARY KEY, started, active, queued, quiet, failed, local, remote, provider, interrupted);
                INSERT INTO mac_reliability_events VALUES
                    (0,1,2,0,0,0,1,1,0,0),(10000,1,0,0,0,0,0,0,1,0),(80000,1,0,0,0,0,0,0,1,1);
            """)
            restarted = r.report(db, end)
            self.assertFalse(any(restarted["latest_continuous_window"]["checkpoints_hours"].values()))
            self.assertTrue(restarted["checkpoints_hours"]["24"])
            self.assertEqual(restarted["latest_continuous_window"]["samples"], 1)
            activity = restarted["activity"]
            self.assertEqual(activity["monitor_interruptions"], 1)
            self.assertEqual(activity["observed_windows"]["provider"]["windows"], 2)
            self.assertEqual(activity["observed_windows"]["active"]["peak"], 2)


@unittest.skipUnless(sys.platform == "darwin", "Requires APFS bundle exchange")
class Deployment(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        r = self.release = load("orbit-release")
        r.HOME, r.RECOVERY = root / "profile", root / "recovery"
        r.RECOVERY.mkdir()
        r.APP, r.RELEASE, r.DEBUG = root / "Installed.app", root / "Next.app", root / "Debug.app"
        r.PREVIOUS, r.RECEIPT = r.RECOVERY / "Previous.app", r.RECOVERY / "versions.json"
        for folder, label in [(r.APP, "old"), (r.RELEASE, "new"), (r.DEBUG, "debug")]:
            folder.mkdir()
            (folder / "revision").write_text(label)
        r.inspect = lambda p: dict(revision=(p/"revision").read_text(), source="source",
                                   seal=(p/"revision").read_text(), abi=1, migrations="fixture")
        r.live, r.source_id, r.start = lambda: [], lambda: "source", Mock()
        r.stop = Mock(side_effect=AssertionError("Fixture must never signal an app"))
        (r.HOME / "userdata").mkdir(parents=True)
        (r.HOME / "agents").mkdir()
        (r.HOME / "agents/SOUL.md").write_text("preserve me")
        self.db = r.HOME / "userdata/statev2.sqlite"
        with closing(sqlite3.connect(self.db)) as db:
            db.executescript("""
                CREATE TABLE orchestration_v2_projection_runs (status,completed_at,payload_json);
                CREATE TABLE orchestration_v2_projection_subagents (status);
                CREATE TABLE messages (id INTEGER PRIMARY KEY, body TEXT);
                INSERT INTO messages VALUES(1,'fixture');
            """)
        with closing(sqlite3.connect(r.HOME / "orbit.sqlite")) as db:
            db.execute("CREATE TABLE automation_runs (duration_ms)")

    def test_backup_after_interrupted_writer(self):
        script = """
import os, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("PRAGMA journal_mode=WAL")
db.execute("INSERT INTO messages VALUES(2,'committed')")
db.commit()
db.execute("DELETE FROM messages")
os._exit(42)
"""
        child = subprocess.run([sys.executable, "-B", "-c", script, str(self.db)])
        self.assertEqual(child.returncode, 42)
        backup = Path(self.release.backup())
        for path in [self.db, backup / "statev2.sqlite"]:
            with closing(sqlite3.connect(path)) as db:
                self.assertEqual(db.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
                self.assertEqual(db.execute("SELECT body FROM messages ORDER BY id").fetchall(),
                                 [("fixture",), ("committed",)])

    def test_upgrade_backup_and_rollback(self):
        r = self.release
        r.switch(False)
        self.assertEqual(r.inspect(r.APP)["revision"], "new")
        backup = Path(json.loads(r.RECEIPT.read_text())["backup"])
        self.assertEqual((backup / "agents/SOUL.md").read_text(), "preserve me")
        with closing(sqlite3.connect(backup / "statev2.sqlite")) as db:
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone(), ("ok",))
            self.assertEqual(db.execute("SELECT body FROM messages").fetchone(), ("fixture",))
        r.switch(True)
        self.assertEqual(r.inspect(r.APP)["revision"], "old")
        self.assertEqual(r.inspect(r.DEBUG)["revision"], "debug")

    def test_failed_launch_recovers_old_version(self):
        r = self.release
        r.start.side_effect = [RuntimeError("startup unavailable"), None]
        with self.assertRaisesRegex(RuntimeError, "startup unavailable"):
            r.switch(False)
        self.assertEqual(r.inspect(r.APP)["revision"], "old")
        self.assertEqual(r.start.call_count, 2)

    def test_backup_error_preserves_app_and_removes_staged_copy(self):
        r = self.release
        r.backup = Mock(side_effect=RuntimeError("Backup failed integrity checks"))
        with self.assertRaisesRegex(RuntimeError, "integrity"):
            r.switch(False)
        self.assertFalse(list(r.RECOVERY.glob("release-*")))
        self.assertEqual(r.inspect(r.APP)["revision"], "old")
        r.start.assert_not_called()

    def test_rejects_changed_source_and_busy_profile(self):
        r = self.release
        r.source_id = Mock(side_effect=["source", "concurrent edit"])
        with self.assertRaisesRegex(RuntimeError, "Build inputs or intended contributions changed"):
            r.switch(False)
        r.source_id = lambda: "source"
        with closing(sqlite3.connect(self.db)) as db:
            db.executescript("INSERT INTO orchestration_v2_projection_runs VALUES('running',NULL,'{}');")
        with self.assertRaisesRegex(RuntimeError, "work in progress"):
            r.switch(False)
        self.assertEqual(r.inspect(r.APP)["revision"], "old")
        r.start.assert_not_called()


if __name__ == "__main__":
    unittest.main()
