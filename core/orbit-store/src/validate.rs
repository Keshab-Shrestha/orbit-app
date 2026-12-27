//! Input rules. Limits count characters, not bytes. One place, so the API and the store agree.
use crate::{Error, Result, is_valid_id};
use std::path::Path;

pub const NAME_MAX: usize = 80;
pub const ROLE_MAX: usize = 200;
pub const MODEL_MAX: usize = 100;
pub const SOUL_MAX: usize = 20_000;
pub const GRANTS_MAX: usize = 50;
pub const GRANT_MAX: usize = 1024;
// Leave room for the entire shared library alongside existing assignments.
const BASE_SKILL_IDS_MAX: usize = 100;
pub const SKILL_IDS_MAX: usize = BASE_SKILL_IDS_MAX + crate::readers::SKILLS_PER_ROOT_MAX;
pub const SKILL_ID_MAX: usize = 128;
pub const TITLE_MAX: usize = 200;
pub const DETAIL_MAX: usize = 20_000;
pub const LABELS_MAX: usize = 20;
pub const LABEL_MAX: usize = 40;
pub const NOTE_MAX: usize = 4_000;
pub const MEMORY_TEXT_MAX: usize = 2_000;
pub const MEMORY_SOURCE_MAX: usize = 200;
pub const CHAT_TITLE_MAX: usize = 200;
pub const NOTE_TITLE_MAX: usize = 200;
pub const NOTE_BODY_MAX: usize = 50_000;
pub const SEARCH_MAX: usize = 200;
pub const PATH_MAX: usize = 1_024;
pub const SCHEDULE_MAX: usize = 200;
pub const EVENT_NAME_MAX: usize = 100;
pub const PROMPT_MAX: usize = 20_000;
pub const STEP_ID_MAX: usize = 40;
pub const PROJECT_ID_MAX: usize = 128;
pub const PROJECT_SOURCES_MAX: usize = 20;
pub const PLUGIN_NAME_MAX: usize = 60;
pub const PLUGINS_MAX: usize = 100;
pub const PLUGIN_AGENTS_MAX: usize = 50;
pub const SOURCE_MAX: usize = 1_024;
/// A canvas node may sit at most this far from the origin, in each direction.
pub const POSITION_BOUND: f64 = 100_000.0;

fn has_control(s: &str) -> bool {
    s.chars().any(|c| c.is_control() && c != '\n' && c != '\t')
}

/// A single-line text: trimmed, 1 to `max` characters, no control characters. Returns the trimmed text.
pub fn line(field: &'static str, value: &str, max: usize) -> Result<String> {
    let v = value.trim();
    if v.is_empty() {
        return Err(Error::invalid(field, "must not be empty"));
    }
    if v.chars().count() > max {
        return Err(Error::invalid(field, format!("must have at most {max} characters")));
    }
    if v.chars().any(char::is_control) {
        return Err(Error::invalid(field, "must not hold control characters"));
    }
    Ok(v.to_owned())
}

/// Free text that must not be empty: trimmed, 1 to `max` characters. New lines and tabs are kept inside.
pub fn body(field: &'static str, value: &str, max: usize) -> Result<String> {
    let v = value.trim();
    if v.is_empty() {
        return Err(Error::invalid(field, "must not be empty"));
    }
    text(field, v, max)
}

/// Like [`line`] but the text may be empty.
pub fn line_or_empty(field: &'static str, value: &str, max: usize) -> Result<String> {
    if value.trim().is_empty() { Ok(String::new()) } else { line(field, value, max) }
}

/// Free text: may be empty, may have new lines and tabs, other control characters are refused.
pub fn text(field: &'static str, value: &str, max: usize) -> Result<String> {
    if value.chars().count() > max {
        return Err(Error::invalid(field, format!("must have at most {max} characters")));
    }
    if has_control(value) {
        return Err(Error::invalid(field, "must not hold control characters"));
    }
    Ok(value.to_owned())
}

/// A soul text (Markdown): 0 to [`SOUL_MAX`] characters. Trailing white space is cut. New lines and tabs stay, other control characters are refused.
pub fn soul(field: &'static str, value: &str) -> Result<String> {
    text(field, value.trim_end(), SOUL_MAX)
}

/// The schedule text the picker writes (ADR-013), or a 5-field cron string. Only length and characters are checked:
/// letters, digits, spaces and `, : / _ - * ( ) + . ?`. The web owns the meaning.
pub fn schedule(field: &'static str, value: &str) -> Result<String> {
    let v = line(field, value, SCHEDULE_MAX)?;
    if v.chars().all(|c| c.is_ascii_alphanumeric() || " ,:/_-*()+.?".contains(c)) {
        Ok(v)
    } else {
        Err(Error::invalid(field, "has a character that a schedule does not use"))
    }
}

/// An event name such as `site.issue.opened`: ASCII letters, digits and `. _ : / -`.
pub fn event_name(field: &'static str, value: &str) -> Result<String> {
    let v = line(field, value, EVENT_NAME_MAX)?;
    if v.chars().all(|c| c.is_ascii_alphanumeric() || "._:/-".contains(c)) {
        Ok(v)
    } else {
        Err(Error::invalid(field, "has a character that an event name does not use"))
    }
}

/// A step id of the canvas: ASCII letters, digits, `_` and `-`, 1 to 40 characters.
pub fn step_id(field: &'static str, value: &str) -> Result<()> {
    let ok = !value.is_empty() && value.len() <= STEP_ID_MAX && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if ok { Ok(()) } else { Err(Error::invalid(field, "is not a valid step id")) }
}

/// A canvas coordinate: a finite number inside the bound.
pub fn position(field: &'static str, value: f64) -> Result<f64> {
    if value.is_finite() && value.abs() <= POSITION_BOUND {
        Ok(value)
    } else {
        Err(Error::invalid(field, format!("must be a number between -{POSITION_BOUND} and {POSITION_BOUND}")))
    }
}

/// The id of a project. The sidecar makes it, so only its shape is checked: one line, no `/`, no spaces.
pub fn project_id(field: &'static str, value: &str) -> Result<String> {
    let v = line(field, value, PROJECT_ID_MAX)?;
    if v.chars().any(|c| c == '/' || c.is_whitespace()) {
        return Err(Error::invalid(field, "is not a valid project id"));
    }
    Ok(v)
}

/// A folder that Orbit may read for a project. Only the text is checked: `/` or `~/` first, no `..`. Nothing is read.
pub fn source_folder(field: &'static str, value: &str) -> Result<String> {
    let v = line(field, value, SOURCE_MAX)?;
    let rooted = v == "~" || v.starts_with("~/") || v.starts_with('/');
    if !rooted || v.split('/').any(|part| part == "..") {
        return Err(Error::invalid(field, "must start with / or ~/ and must not hold .."));
    }
    Ok(v)
}

/// A project remote. HTTP(S) has no user info. SSH may name a user, and passwords are refused.
pub fn remote_url(field: &'static str, value: &str) -> Result<String> {
    let v = line(field, value, SOURCE_MAX)?;
    let scheme = ["https://", "http://", "ssh://"].iter().find_map(|s| v.strip_prefix(s));
    let known = scheme.is_some() || v.starts_with("git@");
    if !known || v.chars().any(char::is_whitespace) {
        return Err(Error::invalid(field, "must be an http(s) or ssh address, or git@host:path"));
    }
    if let Some(rest) = scheme {
        let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
        if let Some((user, _)) = authority.rsplit_once('@')
            && (!v.starts_with("ssh://") || user.contains([':', '@']) || user.to_ascii_lowercase().contains("%3a"))
        {
            return Err(Error::invalid(field, "must not hold credentials"));
        }
    }
    Ok(v)
}

/// What starts an MCP server: a command line or an http(s) address. Orbit keeps no secret, so this refuses what looks
/// like one: an env assignment before the command (`KEY=value cmd`), a password or token in an address, a query text.
pub fn mcp_source(field: &'static str, value: &str) -> Result<String> {
    let v = line(field, value, SOURCE_MAX)?;
    if v.starts_with("http://") || v.starts_with("https://") {
        let rest = v.split_once("://").map_or("", |(_, r)| r);
        let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
        // Only this exact non-secret, read-only Mac catalog scope is accepted.
        let scoped = cfg!(target_os="macos") && v.strip_prefix("https://mcp.supabase.com/mcp?project_ref=")
            .and_then(|s|s.strip_suffix("&read_only=true&features=database"))
            .is_some_and(|s|s.len()==20 && s.bytes().all(|c|c.is_ascii_lowercase()||c.is_ascii_digit()));
        if authority.contains('@') || (rest.contains('?') && !scoped) || rest.contains('#') {
            return Err(Error::invalid(field, "an address must have no user, password or query: put no secret here"));
        }
        if authority.is_empty() || v.chars().any(char::is_whitespace) {
            return Err(Error::invalid(field, "is not a valid address"));
        }
        return Ok(v);
    }
    let first = v.split_whitespace().next().unwrap_or_default();
    let env_like = first.split_once('=').is_some_and(|(name, _)| {
        !name.is_empty() && name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    });
    if env_like {
        return Err(Error::invalid(field, "starts with an env value: Orbit stores no env value"));
    }
    Ok(v)
}

pub fn id(field: &'static str, value: &str) -> Result<()> {
    if is_valid_id(value) { Ok(()) } else { Err(Error::invalid(field, "is not a valid id")) }
}

/// Labels: at most 20, each 1 to 40 characters, no duplicates (case-sensitive). Order is kept.
pub fn labels(value: &[String]) -> Result<Vec<String>> {
    if value.len() > LABELS_MAX {
        return Err(Error::invalid("labels", format!("at most {LABELS_MAX} labels")));
    }
    let mut out: Vec<String> = Vec::with_capacity(value.len());
    for label in value {
        let l = line("labels", label, LABEL_MAX)?;
        if out.contains(&l) {
            return Err(Error::invalid("labels", "labels must be different"));
        }
        out.push(l);
    }
    Ok(out)
}

pub fn grants(value: &[String]) -> Result<Vec<String>> {
    if value.len() > GRANTS_MAX {
        return Err(Error::invalid("folderGrants", format!("at most {GRANTS_MAX} folders")));
    }
    value.iter().map(|grant| {
        let path = line("folderGrants", grant, GRANT_MAX)?;
        if !Path::new(&path).is_absolute() {
            return Err(Error::invalid("folderGrants", "must use absolute folder paths"));
        }
        Ok(path)
    }).collect()
}

pub fn skill_ids(value: &[String]) -> Result<Vec<String>> {
    if value.len() > SKILL_IDS_MAX {
        return Err(Error::invalid("skillIds", format!("at most {SKILL_IDS_MAX} skills")));
    }
    let ids = value.iter().map(|s| line("skillIds", s, SKILL_ID_MAX)).collect::<Result<Vec<_>>>()?;
    if ids.iter().filter(|id| !id.starts_with("user:")).count() > BASE_SKILL_IDS_MAX {
        return Err(Error::invalid("skillIds", format!("at most {BASE_SKILL_IDS_MAX} non-shared skills")));
    }
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_trims_and_limits() {
        assert_eq!(line("f", "  hi  ", 5).unwrap(), "hi");
        assert!(line("f", "   ", 5).is_err());
        assert!(line("f", "abcdef", 5).is_err());
        assert!(line("f", "a\nb", 5).is_err());
        assert!(line("f", "ab\u{0}", 5).is_err());
        assert_eq!(line("f", "日本語", 3).unwrap(), "日本語");
    }

    #[test]
    fn text_allows_new_lines_but_not_other_controls() {
        assert!(text("f", "a\nb\tc", 10).is_ok());
        assert!(text("f", "a\u{7}b", 10).is_err());
    }

    #[test]
    fn labels_must_be_different() {
        assert!(labels(&["a".into(), "a".into()]).is_err());
        assert_eq!(labels(&[" a ".into(), "b".into()]).unwrap(), ["a", "b"]);
    }
}
