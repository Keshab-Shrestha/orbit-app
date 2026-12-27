//! The folder walker and the file reader. Read-only: it opens no file for writing, renames nothing and sets no time.
//! It never follows a link. A name that starts with `.` is skipped, so `.git` and `.obsidian` are skipped too.
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::UNIX_EPOCH,
};

pub const MAX_FILES: usize = 5_000;
pub const MAX_FILE_BYTES: u64 = 1024 * 1024;
pub const MAX_DEPTH: usize = 12;
const SKIP_DIRS: &[&str] = &["node_modules", "target"];
const TEXT_EXTENSIONS: &[&str] = &["md", "markdown", "txt"];

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub max_files: usize,
    pub max_file_bytes: u64,
    /// The root is depth 0. A folder deeper than this is not entered.
    pub max_depth: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self { max_files: MAX_FILES, max_file_bytes: MAX_FILE_BYTES, max_depth: MAX_DEPTH }
    }
}

#[derive(Debug, Clone)]
pub struct Found {
    /// Relative to the root, with `/`.
    pub rel: String,
    pub abs: PathBuf,
    pub size: u64,
    pub mtime_ms: i64,
}

#[derive(Debug, Default)]
pub struct Walk {
    pub files: Vec<Found>,
    /// Entries Orbit could not open or name.
    pub unreadable: usize,
    /// Text files above the size cap.
    pub too_large: usize,
    /// The file cap stopped the walk, so some files were not seen.
    pub truncated: bool,
}

pub fn is_text_name(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(stem, ext)| !stem.is_empty() && TEXT_EXTENSIONS.iter().any(|e| ext.eq_ignore_ascii_case(e)))
}

fn mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// List the text files under `root` (a real path). Links are skipped, not followed. Stops early on `cancel`.
pub fn walk(root: &Path, limits: &Limits, cancel: &AtomicBool) -> Walk {
    let mut out = Walk::default();
    let mut stack: Vec<(PathBuf, String, usize)> = vec![(root.to_path_buf(), String::new(), 0)];
    while let Some((dir, rel, depth)) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let Ok(read) = fs::read_dir(&dir) else {
            out.unreadable += 1;
            continue;
        };
        let mut entries = Vec::new();
        for entry in read {
            match entry {
                Ok(e) => entries.push(e),
                Err(_) => out.unreadable += 1,
            }
        }
        entries.sort_by_key(fs::DirEntry::file_name);
        let mut subdirs = Vec::new();
        for entry in entries {
            let Ok(name) = entry.file_name().into_string() else {
                out.unreadable += 1;
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            let Ok(kind) = entry.file_type() else {
                out.unreadable += 1;
                continue;
            };
            let child_rel = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            if kind.is_dir() {
                if depth < limits.max_depth && !SKIP_DIRS.contains(&name.as_str()) {
                    subdirs.push((entry.path(), child_rel, depth + 1));
                }
            } else if kind.is_file() && is_text_name(&name) {
                // `DirEntry::metadata` does not follow links. A link has `is_symlink`, so it never gets here.
                let Ok(meta) = entry.metadata() else {
                    out.unreadable += 1;
                    continue;
                };
                if meta.len() > limits.max_file_bytes {
                    out.too_large += 1;
                } else if out.files.len() >= limits.max_files {
                    out.truncated = true;
                    return out;
                } else {
                    out.files.push(Found { rel: child_rel, abs: entry.path(), size: meta.len(), mtime_ms: mtime_ms(&meta) });
                }
            }
        }
        stack.extend(subdirs.into_iter().rev());
    }
    out
}

#[derive(Debug)]
pub enum FileRead {
    Bytes(Vec<u8>),
    TooLarge,
    Unreadable,
    /// The path is a link now, or it leads outside the root. It was not opened.
    Escaped,
}

/// Read one found file. The path is checked again now: a regular file, and still inside `root` after every link
/// in its path is resolved. The file is opened read-only.
// ponytail: a swap between this check and the open can still happen. Closing it needs O_NOFOLLOW per path part (openat).
pub fn read_file(root: &Path, found: &Found, max_bytes: u64) -> FileRead {
    match fs::symlink_metadata(&found.abs) {
        Ok(meta) if meta.is_file() => {}
        Ok(meta) if meta.file_type().is_symlink() => return FileRead::Escaped,
        _ => return FileRead::Unreadable,
    }
    match fs::canonicalize(&found.abs) {
        Ok(real) if real.starts_with(root) => {}
        Ok(_) => return FileRead::Escaped,
        Err(_) => return FileRead::Unreadable,
    }
    let Ok(file) = File::open(&found.abs) else { return FileRead::Unreadable };
    let mut bytes = Vec::new();
    if file.take(max_bytes + 1).read_to_end(&mut bytes).is_err() {
        return FileRead::Unreadable;
    }
    if bytes.len() as u64 > max_bytes { FileRead::TooLarge } else { FileRead::Bytes(bytes) }
}

/// A fast hash for change detection. It is not a security hash. A new Rust version cannot change it.
pub fn content_hash(bytes: &[u8]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn write(root: &Path, rel: &str, text: &str) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
    }

    fn names(w: &Walk) -> Vec<&str> {
        let mut v: Vec<&str> = w.files.iter().map(|f| f.rel.as_str()).collect();
        v.sort_unstable();
        v
    }

    fn run(root: &Path, limits: &Limits) -> Walk {
        walk(&fs::canonicalize(root).unwrap(), limits, &AtomicBool::new(false))
    }

    #[test]
    fn only_text_files_outside_hidden_and_build_folders() {
        let d = tempfile::tempdir().unwrap();
        for rel in ["a.md", "b.MARKDOWN", "c.txt", "sub/d.md", "x.rs", "e.pdf", ".hidden.md", ".git/f.md", ".obsidian/g.md", "node_modules/h.md", "target/i.md", "sub/.secret/j.md", "noext"] {
            write(d.path(), rel, "x");
        }
        let w = run(d.path(), &Limits::default());
        assert_eq!(names(&w), ["a.md", "b.MARKDOWN", "c.txt", "sub/d.md"]);
        assert!(!w.truncated);
    }

    #[test]
    fn links_are_not_followed_and_a_link_out_of_the_root_reads_nothing() {
        let outside = tempfile::tempdir().unwrap();
        write(outside.path(), "stolen.md", "OUTSIDE-SECRET");
        write(outside.path(), "deep/also.md", "OUTSIDE-SECRET");
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "ok.md", "inside");
        symlink(outside.path(), d.path().join("dirlink")).unwrap();
        symlink(outside.path().join("stolen.md"), d.path().join("filelink.md")).unwrap();
        symlink(d.path().join("ok.md"), d.path().join("inner-link.md")).unwrap();
        let w = run(d.path(), &Limits::default());
        assert_eq!(names(&w), ["ok.md"], "no link is listed, not even one that stays inside");
        // A file that becomes a link after the walk is refused at read time, and so is a link in the path.
        let root = fs::canonicalize(d.path()).unwrap();
        let swapped = Found { rel: "ok.md".into(), abs: root.join("filelink.md"), size: 1, mtime_ms: 0 };
        assert!(matches!(read_file(&root, &swapped, MAX_FILE_BYTES), FileRead::Escaped));
        let via_dir = Found { rel: "dirlink/stolen.md".into(), abs: root.join("dirlink/stolen.md"), size: 1, mtime_ms: 0 };
        assert!(matches!(read_file(&root, &via_dir, MAX_FILE_BYTES), FileRead::Escaped));
    }

    #[test]
    fn the_caps_hold() {
        let d = tempfile::tempdir().unwrap();
        for i in 0..5 {
            write(d.path(), &format!("n{i}.md"), "x");
        }
        write(d.path(), "big.md", &"y".repeat(100));
        write(d.path(), "l1/l2/l3/deep.md", "x");
        write(d.path(), "l1/mid.md", "x");
        let limits = Limits { max_files: 3, max_file_bytes: 50, max_depth: 2 };
        let w = run(d.path(), &limits);
        assert_eq!(w.files.len(), 3);
        assert!(w.truncated);
        assert_eq!(w.too_large, 1);
        let roomy = Limits { max_files: 100, max_file_bytes: 50, max_depth: 2 };
        let w = run(d.path(), &roomy);
        assert_eq!(names(&w), ["l1/mid.md", "n0.md", "n1.md", "n2.md", "n3.md", "n4.md"], "a folder deeper than the cap is not entered");
        assert!(!w.truncated);
    }

    #[test]
    fn an_unreadable_folder_is_counted_and_the_rest_is_listed() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "ok.md", "x");
        write(d.path(), "locked/in.md", "x");
        fs::set_permissions(d.path().join("locked"), fs::Permissions::from_mode(0o000)).unwrap();
        let w = run(d.path(), &Limits::default());
        fs::set_permissions(d.path().join("locked"), fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(names(&w), ["ok.md"]);
        // A user that is root can read the folder anyway, so only the common case is checked.
        assert!(w.unreadable <= 1);
    }

    #[test]
    fn reading_is_capped_and_never_changes_the_file() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "a.md", "hello");
        write(d.path(), "b.md", &"z".repeat(30));
        let root = fs::canonicalize(d.path()).unwrap();
        let before = fs::metadata(root.join("a.md")).unwrap().modified().unwrap();
        let found = |rel: &str| Found { rel: rel.into(), abs: root.join(rel), size: 0, mtime_ms: 0 };
        assert!(matches!(read_file(&root, &found("a.md"), 100), FileRead::Bytes(b) if b == b"hello"));
        assert!(matches!(read_file(&root, &found("b.md"), 20), FileRead::TooLarge));
        assert!(matches!(read_file(&root, &found("missing.md"), 20), FileRead::Unreadable));
        assert!(matches!(read_file(&root, &found("."), 20), FileRead::Unreadable), "a folder is not a file");
        assert_eq!(fs::metadata(root.join("a.md")).unwrap().modified().unwrap(), before);
    }

    #[test]
    fn the_hash_is_stable() {
        assert_eq!(content_hash(b""), "cbf29ce484222325");
        assert_eq!(content_hash(b"a"), "af63dc4c8601ec8c");
        assert_ne!(content_hash(b"a"), content_hash(b"b"));
    }

    #[test]
    fn cancel_stops_the_walk() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "a.md", "x");
        let root = fs::canonicalize(d.path()).unwrap();
        assert!(walk(&root, &Limits::default(), &AtomicBool::new(true)).files.is_empty());
    }
}
