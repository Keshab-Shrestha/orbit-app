//! Read-only readers of known local places (ADR-027). Each one reads inside a root that the caller names and nowhere else.
//!
//! Skills: `<root>/<name>/SKILL.md` for the home skill folder (`~/.claude/skills`) and the skill folder of each known project
//! (`<project>/.claude/skills`), the same places that the sidecar looks in (`ClaudeSkills.ts`). A reader never writes.
//! It follows no link inside a root (like the Markdown indexer, ADR-025). It reads at most 64 KiB of UTF-8 text per file.
//! A candidate that fails a rule is counted in `skipped`. No text and no path goes to a log or an error.
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

/// Largest `SKILL.md` that Orbit reads.
pub const SKILL_FILE_MAX: u64 = 64 * 1024;
/// Most skills that one root gives.
pub const SKILLS_PER_ROOT_MAX: usize = 200;
const SKILL_ID_MAX: usize = 128;
const NAME_MAX: usize = 80;
const DESCRIPTION_MAX: usize = 500;
const DIR_NAME_MAX: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillRoot {
    /// `None` for the home folder, `Some(project id)` for a project.
    pub project_id: Option<String>,
    /// The folder that holds one folder per skill.
    pub dir: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiskSkill {
    /// `user:<folder>` or `project:<project id>:<folder>`. Stable while the folder keeps its name.
    pub id: String,
    pub name: String,
    pub description: String,
    pub body: String,
}

#[derive(Debug, Default)]
pub struct SkillScan {
    pub skills: Vec<DiskSkill>,
    /// Candidates that Orbit did not read: a link, a file that is too large, not text, or a name that breaks the rule.
    pub skipped: usize,
}

/// `<home>/.claude/skills`. The root may be a link (dotfile tools do this): the person chose it. Links inside are not followed.
pub fn user_skill_root(home: &Path) -> Option<SkillRoot> {
    let dir = fs::canonicalize(home.join(".claude").join("skills")).ok()?;
    dir.is_dir().then_some(SkillRoot { project_id: None, dir })
}

/// `<workspace>/.claude/skills`, when `.claude` and `skills` are real folders (not links) and the workspace is absolute.
pub fn project_skill_root(project_id: &str, workspace_root: &str) -> Option<SkillRoot> {
    let workspace = Path::new(workspace_root);
    if !workspace.is_absolute() {
        return None;
    }
    let claude = workspace.join(".claude");
    let dir = claude.join("skills");
    let real = |p: &Path| fs::symlink_metadata(p).is_ok_and(|m| m.is_dir());
    (real(&claude) && real(&dir)).then(|| SkillRoot { project_id: Some(project_id.to_owned()), dir })
}

pub fn folder_name_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= DIR_NAME_MAX
        && name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// Value of `key:` in a front matter block: one line, quotes removed, cut to `max` characters. Block scalars (`>`, `|`) give `None`.
pub fn front_value(block: &str, key: &str, max: usize) -> Option<String> {
    let line = block.lines().find_map(|l| l.strip_prefix(key)?.strip_prefix(':'))?;
    let value = line.trim().trim_matches(['"', '\'']).trim();
    if value.is_empty() || value.starts_with(['>', '|']) {
        return None;
    }
    Some(value.chars().filter(|c| !c.is_control()).take(max).collect())
}

pub fn front_matter(text: &str) -> Option<&str> {
    let rest = text.strip_prefix("---\n").or_else(|| text.strip_prefix("---\r\n"))?;
    let end = rest.find("\n---")?;
    Some(&rest[..end])
}

pub(crate) fn read_text(path: &Path) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > SKILL_FILE_MAX {
        return None;
    }
    let mut text = String::new();
    // A file can grow after the check: the limit applies to the read too.
    fs::File::open(path).ok()?.take(SKILL_FILE_MAX + 1).read_to_string(&mut text).ok()?;
    (text.len() as u64 <= SKILL_FILE_MAX).then_some(text)
}

fn read_skill(root: &SkillRoot, folder: &str) -> Option<DiskSkill> {
    let id = match &root.project_id {
        None => format!("user:{folder}"),
        Some(project) => format!("project:{project}:{folder}"),
    };
    if id.chars().count() > SKILL_ID_MAX {
        return None;
    }
    let body = read_text(&root.dir.join(folder).join("SKILL.md"))?;
    let block = front_matter(&body);
    let name = block.and_then(|b| front_value(b, "name", NAME_MAX)).unwrap_or_else(|| folder.to_owned());
    let description = block.and_then(|b| front_value(b, "description", DESCRIPTION_MAX)).unwrap_or_default();
    Some(DiskSkill { id, name, description, body })
}

/// Read the skills of every root. Folders are sorted by name. A root that cannot be listed gives nothing and counts nothing.
pub fn scan_skills(roots: &[SkillRoot]) -> SkillScan {
    let mut scan = SkillScan::default();
    for root in roots {
        let Ok(entries) = fs::read_dir(&root.dir) else { continue };
        let mut folders: Vec<(String, bool)> = entries
            .filter_map(Result::ok)
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                // symlink_metadata: a link to a folder is not a folder here.
                let meta = fs::symlink_metadata(e.path()).ok()?;
                let linked = meta.file_type().is_symlink();
                (meta.is_dir() || linked).then_some((name, meta.is_dir()))
            })
            .collect();
        folders.sort();
        for (name, real_dir) in folders.into_iter().take(SKILLS_PER_ROOT_MAX) {
            let skill = if real_dir && folder_name_ok(&name) { read_skill(root, &name) } else { None };
            match skill {
                Some(skill) => scan.skills.push(skill),
                None => scan.skipped += 1,
            }
        }
    }
    scan
}

/// The branch of a project folder, read from `<root>/.git/HEAD` only. `None` for no git, a worktree link file, or an unknown form.
/// A detached head gives the first 7 characters of the commit.
pub fn git_branch(workspace_root: &str) -> Option<String> {
    let root = Path::new(workspace_root);
    if !root.is_absolute() {
        return None;
    }
    let git = root.join(".git");
    if !fs::symlink_metadata(&git).ok()?.is_dir() {
        return None;
    }
    let mut head = String::new();
    fs::File::open(git.join("HEAD")).ok()?.take(512).read_to_string(&mut head).ok()?;
    let head = head.trim();
    if let Some(name) = head.strip_prefix("ref: refs/heads/") {
        let ok = !name.is_empty() && name.chars().count() <= 200 && !name.chars().any(char::is_control);
        return ok.then(|| name.to_owned());
    }
    (head.len() == 40 && head.bytes().all(|b| b.is_ascii_hexdigit())).then(|| head[..7].to_owned())
}
