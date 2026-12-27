//! Pure parsing of one Markdown or text file: title, tags, links, capped text. No file, no network, no model.
use std::collections::HashSet;

const FRONT_MATTER_LINES: usize = 200;
const TITLE_CHARS: usize = 200;
const TAGS_MAX: usize = 50;
const TAG_CHARS: usize = 64;
const LINKS_MAX: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkKind {
    /// The title in `[[Title]]` (alias, heading and folder parts removed).
    Wiki,
    /// A Markdown link to a local `.md` file, as a normalised path relative to the source root.
    Path,
}

impl LinkKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Wiki => "wiki",
            Self::Path => "path",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "wiki" => Some(Self::Wiki),
            "path" => Some(Self::Path),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    pub kind: LinkKind,
    pub target: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Parsed {
    pub title: String,
    pub tags: Vec<String>,
    pub links: Vec<Link>,
    /// The text after the front matter, cut to the character cap.
    pub text: String,
}

/// The file name without folders and without the last extension: `notes/Plan.md` gives `Plan`.
pub fn file_stem(rel_path: &str) -> String {
    let name = rel_path.rsplit('/').next().unwrap_or(rel_path);
    match name.rsplit_once('.') {
        Some((stem, _)) if !stem.is_empty() => stem.to_owned(),
        _ => name.to_owned(),
    }
}

fn truncate_chars(s: &str, max: usize) -> &str {
    s.char_indices().nth(max).map_or(s, |(i, _)| &s[..i])
}

/// Parse a file. `rel_path` uses `/` and is relative to the source root. `max_chars` caps the kept text.
pub fn parse(rel_path: &str, raw: &str, max_chars: usize) -> Parsed {
    let normalised = raw.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let (front, body) = split_front_matter(&normalised);
    let text = truncate_chars(body, max_chars);
    let fm = front.map(front_matter).unwrap_or_default();
    let title = fm.title.or_else(|| first_heading(text)).unwrap_or_else(|| file_stem(rel_path));
    let title = truncate_chars(title.split_whitespace().collect::<Vec<_>>().join(" ").as_str(), TITLE_CHARS).to_owned();
    let title = if title.is_empty() { file_stem(rel_path) } else { title };
    Parsed { title, tags: fm.tags, links: links(text, rel_path), text: text.to_owned() }
}

/// `---` on the first line, then lines up to a closing `---` or `...`. No closing line: no front matter.
fn split_front_matter(s: &str) -> (Option<&str>, &str) {
    let Some(rest) = s.strip_prefix("---\n") else { return (None, s) };
    let mut offset = 0;
    for line in rest.split_inclusive('\n').take(FRONT_MATTER_LINES) {
        if matches!(line.trim_end(), "---" | "...") {
            return (Some(&rest[..offset]), &rest[offset + line.len()..]);
        }
        offset += line.len();
    }
    (None, s)
}

#[derive(Default)]
struct FrontMatter {
    title: Option<String>,
    tags: Vec<String>,
}

fn unquote(s: &str) -> &str {
    let s = s.trim();
    for q in ['"', '\''] {
        if let Some(inner) = s.strip_prefix(q).and_then(|r| r.strip_suffix(q)) {
            return inner;
        }
    }
    s
}

/// A small subset of YAML: `title: X`, and `tags` as `[a, b]`, `a, b` or a `- a` list. Nothing else is read.
fn front_matter(block: &str) -> FrontMatter {
    let mut out = FrontMatter::default();
    let mut lines = block.lines().peekable();
    while let Some(line) = lines.next() {
        let Some((key, value)) = line.split_once(':') else { continue };
        if line.starts_with(char::is_whitespace) {
            continue;
        }
        let value = value.trim();
        match key.trim().to_ascii_lowercase().as_str() {
            "title" if out.title.is_none() => {
                let t = unquote(value);
                if !t.is_empty() {
                    out.title = Some(t.to_owned());
                }
            }
            "tags" | "tag" => {
                let mut raw: Vec<String> = Vec::new();
                if value.is_empty() {
                    while let Some(item) = lines.peek().and_then(|l| l.trim_start().strip_prefix('-')) {
                        raw.push(item.to_owned());
                        lines.next();
                    }
                } else {
                    let inner = value.strip_prefix('[').map_or(value, |v| v.trim_end_matches(']'));
                    raw.extend(inner.split([',', ' ']).map(str::to_owned));
                }
                for tag in raw {
                    let tag = unquote(&tag).trim_start_matches('#').trim();
                    if !tag.is_empty() && out.tags.len() < TAGS_MAX && !out.tags.iter().any(|t| t == tag) {
                        out.tags.push(truncate_chars(tag, TAG_CHARS).to_owned());
                    }
                }
            }
            _ => {}
        }
    }
    out
}

fn is_fence(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with("```") || t.starts_with("~~~")
}

/// Lines outside fenced code blocks.
fn prose_lines(text: &str) -> impl Iterator<Item = &str> {
    let mut in_fence = false;
    text.lines().filter(move |line| {
        if is_fence(line) {
            in_fence = !in_fence;
            return false;
        }
        !in_fence
    })
}

/// The first `# Heading` (level one) outside code fences.
fn first_heading(text: &str) -> Option<String> {
    prose_lines(text).find_map(|line| {
        let h = line.strip_prefix("# ")?.trim().trim_end_matches('#').trim();
        (!h.is_empty()).then(|| h.to_owned())
    })
}

fn wiki_target(inner: &str) -> Option<String> {
    let t = inner.split('|').next()?.split('#').next()?.trim();
    let t = t.rsplit('/').next()?.trim();
    let t = if t.len() > 3 && t[t.len() - 3..].eq_ignore_ascii_case(".md") { &t[..t.len() - 3] } else { t };
    (!t.is_empty()).then(|| t.to_owned())
}

fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        match (b[i], b.get(i + 1).and_then(|c| hex(*c)), b.get(i + 2).and_then(|c| hex(*c))) {
            (b'%', Some(h), Some(l)) => {
                out.push(u8::try_from(h * 16 + l).ok()?);
                i += 3;
            }
            (c, ..) => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

/// A Markdown link target that names a local `.md` or `.markdown` file, as a path relative to the source root.
/// `None` for a web link, an absolute path, a heading-only link, another file type, or a path above the root.
fn local_md_target(raw: &str, from_rel: &str) -> Option<String> {
    let t = raw.split(['#', '?']).next()?.trim();
    if t.is_empty() || t.starts_with('/') || t.contains("://") || t.starts_with("mailto:") {
        return None;
    }
    let decoded = percent_decode(t)?;
    let lower = decoded.to_ascii_lowercase();
    if !(lower.ends_with(".md") || lower.ends_with(".markdown")) {
        return None;
    }
    let mut parts: Vec<&str> = from_rel.rsplit_once('/').map(|(dir, _)| dir.split('/').collect()).unwrap_or_default();
    for seg in decoded.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            s => parts.push(s),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// Links outside code fences, in order, without repeats.
fn links(text: &str, rel_path: &str) -> Vec<Link> {
    let mut out: Vec<Link> = Vec::new();
    let mut seen: HashSet<(&'static str, String)> = HashSet::new();
    let mut add = |kind: LinkKind, target: String| {
        if out.len() < LINKS_MAX && seen.insert((kind.as_str(), target.to_lowercase())) {
            out.push(Link { kind, target });
        }
    };
    for line in prose_lines(text) {
        let mut rest = line;
        while let Some(open) = rest.find("[[") {
            let after = &rest[open + 2..];
            let Some(close) = after.find("]]") else { break };
            if let Some(t) = wiki_target(&after[..close]) {
                add(LinkKind::Wiki, t);
            }
            rest = &after[close + 2..];
        }
        let mut rest = line;
        while let Some(open) = rest.find("](") {
            let after = &rest[open + 2..];
            let Some(close) = after.find(')') else { break };
            let inner = after[..close].trim();
            let raw = match inner.strip_prefix('<') {
                Some(angle) => angle.split('>').next().unwrap_or(""),
                None => inner.split_whitespace().next().unwrap_or(""),
            };
            if let Some(path) = local_md_target(raw, rel_path) {
                add(LinkKind::Path, path);
            }
            rest = &after[close + 1..];
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(rel: &str, raw: &str) -> Parsed {
        parse(rel, raw, 50_000)
    }

    #[test]
    fn title_comes_from_front_matter_then_heading_then_file_name() {
        assert_eq!(p("a/b.md", "---\ntitle: \"Plan A\"\n---\n# Other\ntext").title, "Plan A");
        assert_eq!(p("a/b.md", "intro\n# The Heading #\ntext").title, "The Heading");
        assert_eq!(p("a/My note.txt", "no heading\n## level two").title, "My note");
        assert_eq!(p("a/b.md", "```\n# not a title\n```\n").title, "b");
        assert_eq!(p("x.md", "---\ntitle:   \n---\n# H").title, "H", "an empty front matter title is ignored");
        assert_eq!(p("x.md", "\u{feff}# Bom\r\nbody\r\n").title, "Bom");
    }

    #[test]
    fn front_matter_needs_a_closing_line_and_hides_from_the_text() {
        let doc = p("x.md", "---\ntitle: T\ntags: [a, b]\n---\nbody here");
        assert_eq!(doc.text, "body here");
        let open = p("x.md", "---\ntitle: T\nno closing line\n");
        assert_eq!(open.title, "x");
        assert!(open.text.starts_with("---"));
    }

    #[test]
    fn tags_come_from_inline_comma_and_block_lists() {
        assert_eq!(p("x.md", "---\ntags: [alpha, \"beta\", #gamma]\n---\n").tags, ["alpha", "beta", "gamma"]);
        assert_eq!(p("x.md", "---\ntags: one, two, one\n---\n").tags, ["one", "two"]);
        assert_eq!(p("x.md", "---\ntags:\n  - red\n  - '#blue'\ntitle: T\n---\n").tags, ["red", "blue"]);
        assert!(p("x.md", "---\ntitle: T\n---\n").tags.is_empty());
        assert!(p("x.md", "tags: no front matter\n").tags.is_empty());
    }

    #[test]
    fn wiki_links_drop_alias_heading_folder_and_extension() {
        let doc = p("x.md", "See [[Target]], [[Other|alias]], [[Deep#Heading]], [[dir/Sub.md]], [[#only]], [[ ]], [[open\nand [[Target]] again");
        let wiki: Vec<_> = doc.links.iter().map(|l| (l.kind, l.target.as_str())).collect();
        assert_eq!(wiki, [(LinkKind::Wiki, "Target"), (LinkKind::Wiki, "Other"), (LinkKind::Wiki, "Deep"), (LinkKind::Wiki, "Sub")]);
    }

    #[test]
    fn markdown_links_to_local_md_files_resolve_against_the_folder_of_the_file() {
        let doc = p("notes/a/x.md", "[one](../b.md) [two](sub/c.markdown#h) [three](<d e.md>) [four](%7Eg.md \"title\") [web](https://x.test/z.md) [abs](/z.md) [img](p.png) [up](../../../esc.md) [h](#top)");
        let got: Vec<_> = doc.links.iter().map(|l| l.target.as_str()).collect();
        assert_eq!(got, ["notes/b.md", "notes/a/sub/c.markdown", "notes/a/d e.md", "notes/a/~g.md"]);
        assert!(doc.links.iter().all(|l| l.kind == LinkKind::Path));
        // At the root, one `..` already leaves the folder.
        assert!(p("x.md", "[a](../a.md)").links.is_empty());
    }

    #[test]
    fn links_inside_code_fences_are_ignored() {
        let doc = p("x.md", "[[Real]]\n```\n[[Fake]] [f](f.md)\n```\n~~~\n[[Fake2]]\n~~~\n[[Also real]]");
        let t: Vec<_> = doc.links.iter().map(|l| l.target.as_str()).collect();
        assert_eq!(t, ["Real", "Also real"]);
    }

    #[test]
    fn the_text_is_cut_to_the_cap_by_characters() {
        let doc = parse("x.md", &"日本語".repeat(10), 7);
        assert_eq!(doc.text.chars().count(), 7);
        // A link after the cap is not read.
        let doc = parse("x.md", &format!("{}[[Late]]", "a".repeat(20)), 20);
        assert!(doc.links.is_empty());
    }

    #[test]
    fn a_stem_has_no_folder_and_no_last_extension() {
        assert_eq!(file_stem("a/b/c.tar.md"), "c.tar");
        assert_eq!(file_stem(".md"), ".md");
        assert_eq!(file_stem("plain"), "plain");
    }
}
