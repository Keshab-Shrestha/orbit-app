//! Read side of the workspace (ADR-089): the file tree, the changes with their diffs, and the branch, the ahead count and the log of a project folder.
//! Nothing here writes. Files are read from the folder and git runs read-only (see `git_activity`): the diff commands turn off external diff
//! programs and text conversion, because those are programs that a repository can name. A link is never followed. A file that may hold a secret
//! (`.env`, keys, certificates) shows no preview and no diff text. The text goes to the page only, never to a log.
use super::git_activity::git;
use futures_util::StreamExt;
use serde_json::{Value, json};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const TREE_DEPTH_MAX: usize = 4;
const TREE_ENTRIES_MAX: usize = 400;
const PREVIEW_BYTES: u64 = 600;
const FILE_READ_MAX: u64 = 64 * 1024;
const CHANGES_MAX: usize = 30;
const CHANGES_PARALLEL: usize = 4;
const HUNK_LINES_MAX: usize = 200;
const LOG_MAX: &str = "100";
/// Folders that Orbit does not list: they are large or hold no work of the owner.
const SKIP_DIRS: [&str; 6] = [".git", "node_modules", "target", ".next", "dist", ".venv"];
/// Files that may hold a secret. They are listed, but never previewed and never diffed as text.
const SECRET_NAMES: [&str; 8] = [".env", ".npmrc", ".netrc", "id_rsa", "id_ed25519", "credentials", ".pgpass", ".git-credentials"];
const SECRET_ENDS: [&str; 6] = [".pem", ".key", ".p12", ".pfx", ".keystore", ".kdbx"];

pub fn looks_secret_file(name: &str) -> bool {
    let lower = name.to_lowercase();
    SECRET_NAMES.iter().any(|s| lower == *s || lower.starts_with(&format!("{s}."))) || SECRET_ENDS.iter().any(|e| lower.ends_with(e))
}

/// The first bytes of a text file, or `None` for a link, a large file, a file that is not text, or one that may hold a secret.
fn preview(path: &Path, name: &str) -> Option<String> {
    if looks_secret_file(name) {
        return None;
    }
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > FILE_READ_MAX {
        return None;
    }
    let mut buf = Vec::new();
    fs::File::open(path).ok()?.take(PREVIEW_BYTES).read_to_end(&mut buf).ok()?;
    let text = std::str::from_utf8(&buf).or_else(|err| std::str::from_utf8(&buf[..err.valid_up_to()])).ok()?;
    (!text.contains('\0')).then(|| text.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect())
}

fn walk(dir: &Path, rel: &Path, depth: usize, budget: &mut usize) -> Vec<Value> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut items: Vec<(String, bool)> = entries
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            // symlink_metadata: a link is neither a file nor a folder here.
            let meta = fs::symlink_metadata(e.path()).ok()?;
            let is_dir = meta.is_dir();
            if meta.file_type().is_symlink() || !(is_dir || meta.is_file()) || (is_dir && SKIP_DIRS.contains(&name.as_str())) {
                return None;
            }
            Some((name, is_dir))
        })
        .collect();
    // Folders first, then files, each by name.
    items.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.to_lowercase().cmp(&b.0.to_lowercase())));
    let mut out = Vec::new();
    for (name, is_dir) in items {
        if *budget == 0 {
            break;
        }
        *budget -= 1;
        let path = rel.join(&name);
        let shown = path.to_string_lossy().into_owned();
        if is_dir {
            let children = if depth < TREE_DEPTH_MAX { walk(&dir.join(&name), &path, depth + 1, budget) } else { Vec::new() };
            out.push(json!({"name": name, "path": shown, "kind": "dir", "children": children}));
        } else {
            let mut node = json!({"name": name, "path": shown, "kind": "file"});
            if let Some(text) = preview(&dir.join(&name), &name) {
                node["preview"] = json!(text);
            }
            out.push(node);
        }
    }
    out
}

/// The tree of `root`: at most 400 entries and 4 levels.
pub fn tree(root: &Path) -> Vec<Value> {
    let mut budget = TREE_ENTRIES_MAX;
    walk(root, Path::new(""), 1, &mut budget)
}

type OpenHunk = (String, Vec<Value>, i64, i64);

fn close_hunk(file: &str, current: &mut Option<OpenHunk>, hunks: &mut Vec<Value>) {
    if let Some((header, lines, _, _)) = current.take() {
        hunks.push(json!({"id": format!("{file}#{}", hunks.len()), "header": header, "lines": lines}));
    }
}

/// Hunks of a unified diff of one file. Lines past the limit are cut. The header of the file (before the first `@@`) is dropped.
pub fn parse_hunks(file: &str, diff: &str) -> Vec<Value> {
    let mut hunks: Vec<Value> = Vec::new();
    let mut current: Option<OpenHunk> = None;
    for raw in diff.lines() {
        if let Some(rest) = raw.strip_prefix("@@ ") {
            close_hunk(file, &mut current, &mut hunks);
            let numbers: Vec<i64> =
                rest.split(' ').take(2).map(|part| part.trim_start_matches(['-', '+']).split(',').next().and_then(|n| n.parse::<i64>().ok()).unwrap_or(0)).collect();
            current = Some((raw.chars().take(200).collect(), Vec::new(), *numbers.first().unwrap_or(&0), *numbers.get(1).unwrap_or(&0)));
            continue;
        }
        let Some((_, lines, old_no, new_no)) = current.as_mut() else { continue };
        if lines.len() >= HUNK_LINES_MAX || raw.starts_with('\\') {
            continue;
        }
        let (kind, text) = match raw.chars().next() {
            Some('+') => ("add", &raw[1..]),
            Some('-') => ("del", &raw[1..]),
            _ => ("ctx", raw.strip_prefix(' ').unwrap_or(raw)),
        };
        let (old, new) = match kind {
            "add" => (Value::Null, json!(*new_no)),
            "del" => (json!(*old_no), Value::Null),
            _ => (json!(*old_no), json!(*new_no)),
        };
        if kind != "add" {
            *old_no += 1;
        }
        if kind != "del" {
            *new_no += 1;
        }
        lines.push(json!({"kind": kind, "text": text.chars().filter(|c| !c.is_control() || *c == '\t').collect::<String>(), "oldNo": old, "newNo": new}));
    }
    close_hunk(file, &mut current, &mut hunks);
    hunks
}

fn parse_status_entries(z: &str) -> Vec<(String, String, bool)> {
    let mut parts = z.split('\0').filter(|p| !p.is_empty());
    let mut out = Vec::new();
    while let Some(entry) = parts.next() {
        if entry.len() < 4 {
            continue;
        }
        let (code, path) = (&entry[..2], &entry[3..]);
        // A rename or a copy has the old path as the next entry: the new path is the change.
        if code.contains('R') || code.contains('C') {
            parts.next();
        }
        let untracked = code == "??";
        let status = if untracked || code.contains('A') {
            "added"
        } else if code.contains('D') {
            "deleted"
        } else {
            "modified"
        };
        out.push((status.to_owned(), path.to_owned(), untracked));
    }
    out
}

/// Entries of `git status --porcelain=v1 -z`: a status and a path.
#[cfg(test)]
pub fn parse_status(z: &str) -> Vec<(String, String)> {
    parse_status_entries(z).into_iter().map(|(status, path, _)| (status, path)).collect()
}

fn read_small(path: &Path) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > FILE_READ_MAX {
        return None;
    }
    let mut buf = String::new();
    fs::File::open(path).ok()?.take(FILE_READ_MAX).read_to_string(&mut buf).ok()?;
    (!buf.contains('\0')).then_some(buf)
}

/// A new file has no diff: its text is shown as added lines.
fn added_hunks(root: &Path, path: &str) -> (Vec<Value>, u64) {
    let Some(text) = read_small(&root.join(path)) else { return (Vec::new(), 0) };
    let lines: Vec<&str> = text.lines().take(HUNK_LINES_MAX).collect();
    let body: String = lines.iter().map(|l| format!("+{l}\n")).collect();
    let diff = format!("@@ -0,0 +1,{} @@\n{body}", lines.len());
    (parse_hunks(path, &diff), text.lines().count() as u64)
}

fn count_lines(hunks: &[Value], kind: &str) -> u64 {
    hunks.iter().flat_map(|h| h["lines"].as_array().into_iter().flatten()).filter(|l| l["kind"] == kind).count() as u64
}

async fn changes(root: &Path) -> (Vec<Value>, Option<usize>) {
    let Some(status) = git(root, &["status", "--porcelain=v1", "-z", "--untracked-files=normal"]).await else { return (Vec::new(), None) };
    let entries = parse_status_entries(&status);
    let total = entries.len();
    let rows = futures_util::stream::iter(entries.into_iter().take(CHANGES_MAX))
        .map(|(state, path, untracked)| async move {
            let secret = looks_secret_file(path.rsplit('/').next().unwrap_or(&path));
            let (hunks, additions, deletions) = if secret {
                (Vec::new(), 0, 0)
            } else if untracked {
                let (hunks, added) = added_hunks(root, &path);
                (hunks, added, 0)
            } else {
                match git(root, &["diff", "HEAD", "--no-ext-diff", "--no-textconv", "--no-color", "-U3", "--", &path]).await {
                    Some(diff) => {
                        let hunks = parse_hunks(&path, &diff);
                        let (added, removed) = (count_lines(&hunks, "add"), count_lines(&hunks, "del"));
                        (hunks, added, removed)
                    }
                    // Unborn HEAD (staged file before any commit): synthesize added hunks directly.
                    None if state == "added" => {
                        let (hunks, added) = added_hunks(root, &path);
                        (hunks, added, 0)
                    }
                    None => (Vec::new(), 0, 0),
                }
            };
            json!({"path": path, "status": state, "additions": additions, "deletions": deletions, "hunks": hunks})
        })
        .buffered(CHANGES_PARALLEL)
        .collect()
        .await;
    (rows, Some(total))
}

async fn review(root: &Path) -> Value {
    let (behind, conflicts, trees, head) = tokio::join!(
        git(root, &["rev-list", "--count", "HEAD..@{upstream}"]),
        git(root, &["diff", "--no-ext-diff", "--no-textconv", "--name-only", "--diff-filter=U", "-z"]),
        git(root, &["worktree", "list", "--porcelain", "-z"]),
        git(root, &["rev-parse", "--verify", "HEAD"]),
    );
    let worktrees = trees.map(|list| list.split("\0\0").filter_map(|entry| {
        let mut fields = entry.split('\0');
        let path = fields.next()?.strip_prefix("worktree ")?;
        let mut tree = json!({"path": path, "branch": null, "locked": false});
        for field in fields {
            if let Some(branch) = field.strip_prefix("branch refs/heads/") {
                tree["branch"] = json!(branch);
            } else if field.starts_with("locked") {
                tree["locked"] = json!(true);
            }
        }
        Some(tree)
    }).collect::<Vec<_>>());
    json!({
        "behind": behind.and_then(|s| s.trim().parse::<u64>().ok()),
        "head": head.map(|s| s.trim().to_owned()),
        "conflicts": conflicts.map(|s| s.split_terminator('\0').map(str::to_owned).collect::<Vec<_>>()),
        "worktrees": worktrees
    })
}

/// `%h TAB %p TAB %D TAB %an TAB %cI TAB %s` lines.
pub fn parse_log(text: &str) -> Vec<Value> {
    let clip = |s: &str, n: usize| -> String { s.chars().filter(|c| !c.is_control()).take(n).collect() };
    text.lines()
        .filter_map(|line| {
            let mut part = line.splitn(6, '\t');
            let hash = part.next()?;
            let parents = part.next()?.split_whitespace().collect::<Vec<_>>();
            let refs = clip(part.next()?, 250);
            let (author, at, subject) = (part.next()?, part.next()?, part.next()?);
            Some(json!({"parents": parents, "refs": refs, "hash": clip(hash, 64), "author": clip(author, 80), "at": clip(at, 40), "subject": clip(subject, 200)}))
        })
        .collect()
}

/// The `Workspace` of the page for a project folder.
pub async fn read(project_id: &str, root: PathBuf) -> Value {
    let for_tree = root.clone();
    let (tree_res, branch, ahead, log, (changed, total), review_data) = tokio::join!(
        tokio::task::spawn_blocking(move || tree(&for_tree)),
        async { git(&root, &["rev-parse", "--abbrev-ref", "HEAD"]).await.map(|b| b.trim().chars().take(200).collect::<String>()).unwrap_or_default() },
        async { git(&root, &["rev-list", "--count", "@{upstream}..HEAD"]).await.and_then(|n| n.trim().parse::<u64>().ok()).unwrap_or(0) },
        async { git(&root, &["log", "--branches", "--remotes", "HEAD", "--topo-order", "--decorate=short", "-n", LOG_MAX, "--format=%h%x09%p%x09%D%x09%an%x09%cI%x09%s"]).await.map(|t| parse_log(&t)).unwrap_or_default() },
        changes(&root),
        review(&root),
    );
    json!({"projectId": project_id, "tree": tree_res.unwrap_or_default(), "changes": changed, "review": review_data, "changeCount": total, "branch": branch, "ahead": ahead, "log": log})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_looking_files_are_found_by_name() {
        for name in [".env", ".env.local", "id_rsa", "server.pem", "my.KEY", ".npmrc", "credentials.json"] {
            assert!(looks_secret_file(name), "{name}");
        }
        for name in ["main.rs", "environment.ts", "keyboard.md", "README.md"] {
            assert!(!looks_secret_file(name), "{name}");
        }
    }

    #[test]
    fn a_diff_becomes_hunks_with_line_numbers() {
        let diff = "diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,3 +1,4 @@ fn x\n keep\n-old\n+new\n+added\n tail\n\\ No newline at end of file\n@@ -10 +11 @@\n-gone\n";
        let hunks = parse_hunks("f", diff);
        assert_eq!(hunks.len(), 2);
        assert_eq!(hunks[0]["id"], "f#0");
        let lines = hunks[0]["lines"].as_array().unwrap();
        let shape: Vec<(String, Value, Value)> = lines.iter().map(|l| (l["kind"].as_str().unwrap().to_owned(), l["oldNo"].clone(), l["newNo"].clone())).collect();
        assert_eq!(
            shape,
            vec![
                ("ctx".into(), json!(1), json!(1)),
                ("del".into(), json!(2), Value::Null),
                ("add".into(), Value::Null, json!(2)),
                ("add".into(), Value::Null, json!(3)),
                ("ctx".into(), json!(3), json!(4)),
            ]
        );
        assert_eq!(hunks[1]["lines"][0]["oldNo"], 10);
    }

    #[test]
    fn status_entries_become_changes_and_a_rename_keeps_the_new_path() {
        let z = " M src/a.rs\0A  new.txt\0?? loose.md\0 D gone.rs\0R  moved.rs\0old.rs\0";
        assert_eq!(
            parse_status(z),
            vec![
                ("modified".to_owned(), "src/a.rs".to_owned()),
                ("added".to_owned(), "new.txt".to_owned()),
                ("added".to_owned(), "loose.md".to_owned()),
                ("deleted".to_owned(), "gone.rs".to_owned()),
                ("modified".to_owned(), "moved.rs".to_owned()),
            ]
        );
    }

    #[test]
    fn the_tree_skips_links_and_big_folders_hides_secret_text_and_is_sorted() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("node_modules/x")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
        fs::write(root.join("README.md"), "hello").unwrap();
        fs::write(root.join(".env"), "TOKEN=abc").unwrap();
        fs::write(root.join("bin.dat"), [0u8, 1, 2]).unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("link")).unwrap();
        let nodes = tree(root);
        let names: Vec<&str> = nodes.iter().map(|n| n["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["src", ".env", "bin.dat", "README.md"], "folders first; no link, no .git, no node_modules");
        let env = nodes.iter().find(|n| n["name"] == ".env").unwrap();
        assert!(env.get("preview").is_none(), "a secret file shows no text");
        assert!(nodes.iter().find(|n| n["name"] == "bin.dat").unwrap().get("preview").is_none());
        assert_eq!(nodes.iter().find(|n| n["name"] == "README.md").unwrap()["preview"], "hello");
        assert_eq!(nodes[0]["children"][0]["path"], "src/main.rs");
    }

    #[test]
    fn log_lines_become_commits() {
        let out = parse_log("abc1234\ta123 b123\tHEAD -> main\tAda\t2026-11-17T10:00:00+09:00\tFix the thing\nbad");
        assert_eq!(out, vec![json!({"parents": ["a123", "b123"], "refs": "HEAD -> main", "hash": "abc1234", "author": "Ada", "at": "2026-11-17T10:00:00+09:00", "subject": "Fix the thing"})]);
    }

    #[tokio::test]
    async fn unborn_repo_shows_staged_and_untracked_added_hunks() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(std::process::Command::new("git").args(["init", "-q", "-b", "main"]).current_dir(root).status().unwrap().success());
        fs::write(root.join("staged.txt"), "first\nsecond\n").unwrap();
        fs::write(root.join("untracked.txt"), "solo\n").unwrap();
        assert!(std::process::Command::new("git").args(["add", "staged.txt"]).current_dir(root).status().unwrap().success());
        let ws = read("p1", root.to_path_buf()).await;
        let changed = ws["changes"].as_array().unwrap();
        assert_eq!(changed.len(), 2);
        let staged = changed.iter().find(|c| c["path"] == "staged.txt").unwrap();
        assert_eq!((staged["status"].as_str(), staged["additions"].as_u64()), (Some("added"), Some(2)));
        let untracked = changed.iter().find(|c| c["path"] == "untracked.txt").unwrap();
        assert_eq!((untracked["status"].as_str(), untracked["additions"].as_u64()), (Some("added"), Some(1)));
    }
}
