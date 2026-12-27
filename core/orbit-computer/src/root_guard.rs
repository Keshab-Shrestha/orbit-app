//! Root-directory guard (ADR-055). Pure text rules. They read no file and no clock.
//!
//! The owner allows any app. The only place block is a root directory of the Mac that can harm it when touched.
//! The guard works on what the accessibility tree shows: the window title, a document or address attribute,
//! a focused path field, and the text that Orbit is about to type. The tree does not give a real path in every app.
//! A Finder window shows only a folder name. This guard is best effort. It is not a file system sandbox.
//!
//! A path is a root target when it is `/` or equals or lies under one of `ROOTS`. `/Volumes` itself is allowed.
//! A name in a window title is a root target only when no path is known and the title is exactly a root name.

/// Lowercase. A path equals a root or starts with the root and a slash.
const ROOTS: &[&str] = &["/system", "/library", "/usr", "/bin", "/sbin", "/private", "/etc", "/var", "/opt", "/cores", "/dev"];
/// Names that a Finder window shows for a root place. Compared whole and without case.
const ROOT_NAMES: &[&str] = &["macintosh hd", "system", "library", "usr", "bin", "sbin", "private", "etc", "var"];
/// These prefixes show the root through another path. They are cut off before the check.
const ALIAS_PREFIXES: &[&str] = &["/volumes/macintosh hd", "/system/volumes/data"];

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |x: u8| char::from(x).to_digit(16);
        if b[i] == b'%'
            && i + 2 < b.len()
            && let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2]))
        {
            out.push((h * 16 + l) as u8);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A clean absolute path in lowercase: no `file://`, no percent codes, no `.` or `..`, no double or trailing slash.
/// `None` means the text is not an absolute path.
fn clean_path(raw: &str) -> Option<String> {
    let lower = raw.trim().to_lowercase();
    let t = lower.strip_prefix("file://localhost").or_else(|| lower.strip_prefix("file://")).unwrap_or(&lower);
    let t = percent_decode(t).to_lowercase();
    if !t.starts_with('/') {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in t.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    let mut path = format!("/{}", parts.join("/"));
    for alias in ALIAS_PREFIXES {
        if path == *alias {
            return Some("/".into());
        }
        if let Some(rest) = path.strip_prefix(&format!("{alias}/")) {
            path = format!("/{rest}");
            break;
        }
    }
    Some(path)
}

/// True when the text is an absolute path that is `/` or equals or lies under a root directory.
pub fn path_is_root(raw: &str) -> bool {
    let Some(p) = clean_path(raw) else { return false };
    p == "/" || ROOTS.iter().any(|r| p == *r || p.starts_with(&format!("{r}/")))
}

fn looks_like_path(s: &str) -> bool {
    let t = s.trim().to_lowercase();
    t.starts_with('/') || t.starts_with("file://")
}

/// The target test of ADR-055. `doc_path` is a document or address attribute of the window, if the tree gave one.
/// With a known path the path decides, so a user folder `/Users/x/Library` is fine. A title that is itself a path is checked too.
/// With no path only the whole title is compared with the root names.
pub fn is_root_dir_target(window_title: &str, doc_path: Option<&str>) -> bool {
    match doc_path.map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => path_is_root(p) || (looks_like_path(window_title) && path_is_root(window_title)),
        None if looks_like_path(window_title) => path_is_root(window_title),
        None => ROOT_NAMES.iter().any(|n| window_title.trim().eq_ignore_ascii_case(n)),
    }
}

/// A look at a window: any known path that is a root target, or (no path known) a root title.
pub fn snapshot_is_root(title: &str, paths: &[String]) -> bool {
    if paths.is_empty() {
        return is_root_dir_target(title, None);
    }
    paths.iter().any(|p| is_root_dir_target(title, Some(p)))
}

fn strip_quotes(line: &str) -> &str {
    line.trim_start().trim_start_matches(['"', '\'', '`'])
}

/// `rm` with an argument that is `/`, `/*` or a root path.
fn is_rm_of_root(line: &str) -> bool {
    let mut words = line.split_whitespace();
    if words.next() != Some("rm") {
        return false;
    }
    words.filter(|w| !w.starts_with('-')).any(|w| {
        let w = w.trim_matches(['"', '\'']);
        path_is_root(w.strip_suffix('*').unwrap_or(w))
    })
}

/// Text that Orbit refuses to type into any field: a path or command that starts at a root directory, `sudo `, `rm` of a root.
/// Each line is checked on its own. A lone `/` is allowed (it opens a menu in some apps).
pub fn typed_text_is_root_command(text: &str) -> bool {
    text.lines().any(|raw| {
        let line = strip_quotes(raw).to_lowercase();
        let first = line.split_whitespace().next().unwrap_or("");
        line.starts_with("sudo ") || line.trim_end() == "sudo" || is_rm_of_root(&line) || (first != "/" && first.starts_with('/') && path_is_root(first))
    })
}
