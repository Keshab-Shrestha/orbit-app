//! Git activity for Home (ADR-088). Orbit runs read-only git commands in the folder of each project that the sidecar lists, and counts
//! what it finds: the branches that had a commit in the last 14 days, and the commits for each of the last 365 days.
//! Only `for-each-ref` and `log` run. Neither runs a hook. Git gets a clean environment (`PATH`, `HOME`, no prompt), no optional lock, and
//! a time limit. A folder that is not a git folder, or a git that fails, is skipped: it gives no branch and no count.
//! No commit text goes to a log. The subject of the last commit goes to the page only.
use futures_util::StreamExt;
use serde_json::{Value, json};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{process::Command, time::timeout};

pub(super) const CALENDAR_DAYS: usize = 365;
const RECENT_DAYS: usize = 14;
const SHORT_CALENDAR_DAYS: usize = 84;
const DAY_SECONDS: i64 = 86_400;
const GIT_LIMIT: Duration = Duration::from_secs(5);
const PROJECTS_MAX: usize = 20;
const PARALLEL: usize = 4;
const BRANCHES_PER_PROJECT: usize = 5;
const BRANCHES_MAX: usize = 20;
const COMMITS_PER_PROJECT_MAX: &str = "10000";
const SUBJECT_MAX: usize = 120;

#[derive(Debug, PartialEq, Eq)]
pub struct Branch {
    pub project: String,
    pub name: String,
    pub author: String,
    pub pushed: bool,
    pub subject: String,
    pub at: i64,
}

/// One project: its name and its folder.
pub struct Folder {
    pub name: String,
    pub root: String,
}

/// Is a `git` program there? The status route asks.
pub async fn git_exists() -> bool {
    git(Path::new("/"), &["--version"]).await.is_some()
}

/// Run git in `root`. `None` when git does not start, fails, or does not end in time.
pub(super) async fn git(root: &Path, args: &[&str]) -> Option<String> {
    let mut command = Command::new("git");
    command.arg("--no-optional-locks").args(["-c", "core.fsmonitor=false", "-c", "core.pager=cat"]).args(args);
    command.current_dir(root).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).env_clear().kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    // Windows keeps the home folder and its own libraries in the last two.
    for name in ["PATH", "HOME", "LANG", "USERPROFILE", "SystemRoot"] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    command.env("GIT_TERMINAL_PROMPT", "0");
    let output = timeout(GIT_LIMIT, command.output()).await.ok()?.ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

fn clip(text: &str, max: usize) -> String {
    text.chars().filter(|c| !c.is_control()).take(max).collect()
}

/// Lines of `for-each-ref`: `name TAB track TAB upstream TAB unix time TAB author TAB subject`. Branches older than `since` are left out.
pub fn parse_branches(project: &str, text: &str, since: i64) -> Vec<Branch> {
    let mut out: Vec<Branch> = text
        .lines()
        .filter_map(|line| {
            let mut part = line.splitn(6, '\t');
            let (name, track, upstream, at, author, subject) = (part.next()?, part.next()?, part.next()?, part.next()?, part.next()?, part.next()?);
            let at: i64 = at.trim().parse().ok()?;
            (at >= since && !name.is_empty()).then(|| Branch {
                project: project.to_owned(),
                name: clip(name, 200),
                author: clip(author, 80),
                // Pushed: it follows a branch on a remote, and neither side is ahead.
                pushed: !upstream.is_empty() && track.is_empty(),
                subject: clip(subject, SUBJECT_MAX),
                at,
            })
        })
        .collect();
    out.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.name.cmp(&b.name)));
    out
}

/// Add the commits of `text` (one unix time on each line) to the calendar counts. `today` is the day number of now in the owner's time zone.
pub fn count_commits(text: &str, tz_offset_min: i64, today: i64, counts: &mut [u32; CALENDAR_DAYS]) {
    for line in text.lines() {
        let Ok(at) = line.trim().parse::<i64>() else { continue };
        let age = today - (at + tz_offset_min * 60).div_euclid(DAY_SECONDS);
        if (0..CALENDAR_DAYS as i64).contains(&age) {
            counts[CALENDAR_DAYS - 1 - age as usize] += 1;
        }
    }
}

pub fn age_label(now: i64, at: i64) -> String {
    let minutes = (now - at).max(0) / 60;
    match minutes {
        0..=59 => format!("{minutes}m ago"),
        60..=1439 => format!("{}h ago", minutes / 60),
        _ => format!("{}d ago", minutes / 1440),
    }
}

/// What the git commands found, before it is written for a `now`. The cache keeps this (see `git_cache`).
#[derive(Debug, PartialEq, Eq)]
pub struct Snapshot {
    /// Newest first, at most `BRANCHES_MAX`.
    pub branches: Vec<Branch>,
    pub commits: [u32; CALENDAR_DAYS],
    /// The day number (owner's time zone) when the commits were counted.
    pub today: i64,
}

impl Default for Snapshot {
    fn default() -> Self {
        Self { branches: Vec::new(), commits: [0; CALENDAR_DAYS], today: 0 }
    }
}

/// The day number of `now` (seconds) in the owner's time zone.
pub fn day_of(now: i64, tz_offset_min: i64) -> i64 {
    (now + tz_offset_min * 60).div_euclid(DAY_SECONDS)
}

/// Run the git commands. `None` when there are folders and every git call failed: the caller keeps what it has.
pub async fn scan(folders: Vec<Folder>, tz_offset_min: i64, now: i64) -> Option<Snapshot> {
    let today = day_of(now, tz_offset_min);
    let recent_since = now - RECENT_DAYS as i64 * DAY_SECONDS;
    let calendar_start = (today - (CALENDAR_DAYS as i64 - 1)) * DAY_SECONDS - tz_offset_min * 60;
    let since_arg = format!("--since=@{}", calendar_start.max(0));
    let format = "--format=%(refname:short)%09%(upstream:track)%09%(upstream)%09%(committerdate:unix)%09%(authorname)%09%(contents:subject)";
    let valid_folders: Vec<Folder> = folders
        .into_iter()
        .take(PROJECTS_MAX)
        .filter(|folder| {
            let root = Path::new(&folder.root);
            root.is_absolute() && root.is_dir()
        })
        .collect();
    let had_folders = !valid_folders.is_empty();
    let scanned: Vec<(Option<Vec<Branch>>, Option<String>)> = futures_util::stream::iter(valid_folders)
        .map(|folder| {
            let since_arg = since_arg.clone();
            async move {
                let root = Path::new(&folder.root);
                let ref_args = ["for-each-ref", format, "refs/heads"];
                let log_args = ["log", "--all", since_arg.as_str(), "--format=%ct", "-n", COMMITS_PER_PROJECT_MAX];
                let (refs_out, log_out) = tokio::join!(git(root, &ref_args), git(root, &log_args));
                let folder_branches = refs_out.map(|text| parse_branches(&folder.name, &text, recent_since).into_iter().take(BRANCHES_PER_PROJECT).collect());
                (folder_branches, log_out)
            }
        })
        .buffered(PARALLEL)
        .collect()
        .await;
    if had_folders && scanned.iter().all(|(refs, log)| refs.is_none() && log.is_none()) {
        return None;
    }
    let mut counts = [0u32; CALENDAR_DAYS];
    let mut branches: Vec<Branch> = Vec::new();
    for (folder_branches, log_out) in scanned {
        branches.extend(folder_branches.unwrap_or_default());
        if let Some(text) = log_out {
            count_commits(&text, tz_offset_min, today, &mut counts);
        }
    }
    branches.sort_by_key(|b| std::cmp::Reverse(b.at));
    branches.truncate(BRANCHES_MAX);
    Some(Snapshot { branches, commits: counts, today })
}

/// The `GitActivity` of the page: `{branches, commits14, commits84, commits365, lastDay}`. `now` is in seconds: the age labels are made for it.
pub fn render(snapshot: &Snapshot, now: i64) -> Value {
    json!({
        "branches": snapshot.branches.iter().enumerate().map(|(n, b)| json!({
            "id": format!("{}:{}:{n}", b.project, b.name),
            "project": b.project,
            "branch": b.name,
            "agent": b.author,
            "pushed": b.pushed,
            "lastCommit": format!("{} ({})", b.subject, age_label(now, b.at)),
        })).collect::<Vec<_>>(),
        "commits14": &snapshot.commits[CALENDAR_DAYS - RECENT_DAYS..],
        "commits84": &snapshot.commits[CALENDAR_DAYS - SHORT_CALENDAR_DAYS..],
        "commits365": snapshot.commits.as_slice(),
        "lastDay": orbit_store::time::day_string(snapshot.today),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn branch_lines_become_branches_that_are_new_enough() {
        let text = "main\t\torigin/main\t1700000100\tAda\tFix the thing\nwork\t[ahead 2]\torigin/work\t1700000200\tBob\tTry it\nold\t\t\t1600000000\tAda\tAncient\nlocal\t\t\t1700000300\tAda\tNo remote\nbad line";
        let out = parse_branches("Shop", text, 1_699_999_999);
        let names: Vec<&str> = out.iter().map(|b| b.name.as_str()).collect();
        assert_eq!(names, vec!["local", "work", "main"], "newest first, the old one and the bad line are gone");
        let pushed: Vec<bool> = out.iter().map(|b| b.pushed).collect();
        assert_eq!(pushed, vec![false, false, true], "no remote and ahead are not pushed");
        assert_eq!((out[0].author.as_str(), out[0].subject.as_str(), out[0].project.as_str()), ("Ada", "No remote", "Shop"));
    }

    #[test]
    fn commits_fall_in_the_day_of_the_owner_time_zone() {
        let now: i64 = 1_700_000_000 + 9 * 3600;
        let today = (now + 540 * 60).div_euclid(DAY_SECONDS);
        let mut counts = [0u32; CALENDAR_DAYS];
        let at_today = now - 600;
        let at_yesterday = now - DAY_SECONDS;
        let too_old = now - 400 * DAY_SECONDS;
        let text = format!("{at_today}\n{at_today}\n{at_yesterday}\n{too_old}\nnot a number\n");
        count_commits(&text, 540, today, &mut counts);
        assert_eq!((counts[CALENDAR_DAYS - 1], counts[CALENDAR_DAYS - 2], counts.iter().sum::<u32>()), (2, 1, 3));
    }

    #[test]
    fn an_age_reads_in_minutes_hours_and_days() {
        assert_eq!(age_label(1000, 1000 - 90), "1m ago");
        assert_eq!(age_label(100_000, 100_000 - 7300), "2h ago");
        assert_eq!(age_label(1_000_000, 1_000_000 - 3 * 86_400 - 5), "3d ago");
        assert_eq!(age_label(10, 50), "0m ago");
    }

    #[tokio::test]
    async fn read_scans_multiple_repos_concurrently_and_bounds_git_log_to_recent_days() {
        let now: i64 = 1_750_000_000;
        let dir_a = tempfile::tempdir().unwrap();
        let dir_b = tempfile::tempdir().unwrap();
        for (dir, at, msg) in [
            (dir_a.path(), now - 30 * DAY_SECONDS, "Previous month"),
            (dir_b.path(), now - 400 * DAY_SECONDS, "Too old"),
            (dir_b.path(), now - 180 * DAY_SECONDS, "Earlier this year"),
            (dir_a.path(), now - 600, "Recent A"),
            (dir_b.path(), now - 300, "Recent B"),
        ] {
            if !dir.join(".git").exists() {
                let st = std::process::Command::new("git").args(["init", "-q", "-b", "main"]).current_dir(dir).status().unwrap();
                assert!(st.success());
            }
            std::fs::write(dir.join("f.txt"), msg).unwrap();
            assert!(std::process::Command::new("git").args(["add", "f.txt"]).current_dir(dir).status().unwrap().success());
            let date = format!("{at} +0000");
            let st = std::process::Command::new("git")
                .args(["-c", "user.name=Ada", "-c", "user.email=ada@example.com", "commit", "-q", "-m", msg])
                .env("GIT_AUTHOR_DATE", &date)
                .env("GIT_COMMITTER_DATE", &date)
                .current_dir(dir)
                .status()
                .unwrap();
            assert!(st.success());
        }
        let snapshot = scan(
            vec![
                Folder { name: "Alpha".into(), root: dir_a.path().to_string_lossy().into_owned() },
                Folder { name: "Beta".into(), root: dir_b.path().to_string_lossy().into_owned() },
            ],
            0,
            now,
        )
        .await
        .unwrap();
        let out = render(&snapshot, now);
        let branches = out["branches"].as_array().unwrap();
        assert_eq!(branches.len(), 2);
        assert_eq!(branches[0]["project"], "Beta");
        assert_eq!(branches[1]["project"], "Alpha");
        let total: u64 = out["commits14"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap()).sum();
        assert_eq!(total, 2, "the legacy field still covers only 14 days");
        let calendar = out["commits365"].as_array().unwrap();
        assert_eq!(calendar.len(), CALENDAR_DAYS);
        assert_eq!(calendar[CALENDAR_DAYS - 31], 1, "the 30-day-old commit appears in the calendar");
        assert_eq!(calendar[CALENDAR_DAYS - 181], 1, "the 180-day-old commit appears in the calendar");
        assert_eq!(out["commits84"].as_array().unwrap().len(), SHORT_CALENDAR_DAYS);
        assert_eq!(calendar.iter().map(|v| v.as_u64().unwrap()).sum::<u64>(), 4, "the 400-day-old commit is excluded");
    }
}
