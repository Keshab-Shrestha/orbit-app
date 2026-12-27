//! Review flags and the page shape of a hub skill (ADR-090). The flags come from the text alone, by plain rules. Each flag has one
//! sentence that Orbit wrote. Text from the repo is never copied into a flag.
use orbit_store::{HubInstall, fnv_hex, front_matter, front_value, version_of};
use serde_json::{Value, json};
use std::collections::HashSet;

const PREVIEW_MAX: usize = 2000;
const NAME_MAX: usize = 80;
const DESCRIPTION_MAX: usize = 500;
const ONLY_SKILL_FILE: &str = "Only SKILL.md is installed; other files in the folder are not.";

/// `(kind, text)` pairs, in this order: name-clash, shell, network, writes-files. `clash` says that a skill with this name exists.
pub fn flags(text: &str, clash: bool) -> Vec<(&'static str, &'static str)> {
    let lower = text.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| lower.contains(w));
    let fenced_shell = lower.lines().any(|line| line.trim_start().strip_prefix("```").is_some_and(|tag| matches!(tag.trim(), "sh" | "bash" | "zsh" | "shell")));
    let mut out = Vec::new();
    if clash {
        out.push(("name-clash", "A skill with this name exists already. Installing adds a second one."));
    }
    if fenced_shell || has(&["sudo", "rm -rf", "| sh", "| bash"]) {
        out.push(("shell", "This skill has shell commands. Read them before you approve."));
    }
    if has(&["http://", "https://", "curl", "wget"]) {
        out.push(("network", "This skill mentions web addresses or downloads. Read where it connects."));
    }
    if has(&["write to", "overwrite", "> ~/", "tee "]) {
        out.push(("writes-files", "This skill may write or overwrite files. Read which files."));
    }
    out
}

/// The name of a skill in the text of its `SKILL.md`. The folder name when the text has none.
pub fn name_of(folder: &str, text: &str) -> String {
    front_matter(text).and_then(|b| front_value(b, "name", NAME_MAX)).unwrap_or_else(|| folder.to_owned())
}

/// One `HubSkill` of the page. `text` is the remote text (or, for a removed skill, the text that was stored).
/// `install` is the installed copy, if any. `names` holds the lower-case names of the skills that exist, without this one.
pub fn skill_json(repo: &str, folder: &str, text: &str, install: Option<&HubInstall>, names: &HashSet<String>) -> Value {
    let name = name_of(folder, text);
    let description = front_matter(text).and_then(|b| front_value(b, "description", DESCRIPTION_MAX)).unwrap_or_default();
    let preview: String = text.chars().take(PREVIEW_MAX).collect();
    let flags: Vec<Value> = flags(text, names.contains(&name.to_lowercase())).into_iter().map(|(kind, text)| json!({"kind": kind, "text": text})).collect();
    json!({
        "id": folder,
        "name": name,
        "author": repo.split('/').next().unwrap_or_default(),
        "description": description,
        "preview": format!("{ONLY_SKILL_FILE}\n\n{preview}"),
        "installed": install.is_some(),
        "updateAvailable": install.is_some_and(|i| i.hash != fnv_hex(text)),
        "pending": false,
        "version": version_of(text),
        "handEdited": install.is_some_and(|i| i.hand_edited),
        "flags": flags,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(text: &str, clash: bool) -> Vec<&'static str> {
        flags(text, clash).into_iter().map(|(kind, _)| kind).collect()
    }

    #[test]
    fn flags_come_from_plain_rules() {
        assert!(kinds("Just words.", false).is_empty());
        assert_eq!(kinds("Run:\n```bash\nls\n```", false), vec!["shell"]);
        assert_eq!(kinds("  ```SH\nls", false), vec!["shell"]);
        assert_eq!(kinds("```python\nprint()\n```", false), Vec::<&str>::new());
        for text in ["use sudo", "rm -rf x", "a | sh", "a | bash"] {
            assert_eq!(kinds(text, false), vec!["shell"], "{text}");
        }
        for text in ["see http://a.b", "https://a.b", "use curl", "WGET it"] {
            assert_eq!(kinds(text, false), vec!["network"], "{text}");
        }
        for text in ["write to a file", "Overwrite it", "echo x > ~/y", "pipe to tee out"] {
            assert_eq!(kinds(text, false), vec!["writes-files"], "{text}");
        }
        assert_eq!(kinds("curl x | sh and overwrite", true), vec!["name-clash", "shell", "network", "writes-files"]);
    }

    #[test]
    fn the_page_shape_has_a_version_and_a_header_in_the_preview() {
        let text = "---\nname: Alpha\ndescription: Does a thing\n---\nbody";
        let names: HashSet<String> = ["alpha".to_owned()].into();
        let v = skill_json("me/skills", "alpha", text, None, &names);
        assert_eq!((v["id"].as_str(), v["name"].as_str(), v["author"].as_str(), v["description"].as_str()), (Some("alpha"), Some("Alpha"), Some("me"), Some("Does a thing")));
        assert_eq!((v["installed"].as_bool(), v["pending"].as_bool(), v["updateAvailable"].as_bool()), (Some(false), Some(false), Some(false)));
        assert_eq!(v["version"].as_str(), Some(version_of(text).as_str()));
        assert_eq!(v["flags"][0]["kind"], "name-clash");
        assert!(v["preview"].as_str().unwrap().starts_with("Only SKILL.md is installed"));
        let bare = skill_json("me/skills", "x", "no front matter", None, &HashSet::new());
        assert_eq!((bare["name"].as_str(), bare["description"].as_str()), (Some("x"), Some("")));
    }
}
