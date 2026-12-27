//! Point Hermes at individual, validated skill folders. Its recursive index would
//! otherwise load Claude's trash, staging area and nested account-specific copies.
use serde_json::{Value, json};
use std::{fs, io::Write, path::Path};

const PREFIX: &str = "  external_dirs: ";
const MARK: &str = " # Orbit shared skills";
const LIBRARY: &str = "~/.claude/skills/";
const CHANGED: &str = "The skill list or Hermes settings changed. Refresh and review again.";
const CUSTOM: &str = "Hermes has custom settings. Orbit left them unchanged.";

// Only touch a single, canonical line in the default profile. Decline custom
// lists, duplicate keys and YAML formats we cannot round-trip byte for byte.
fn managed_line(config: &str) -> Option<(&str, Vec<String>)> {
    if config.contains('\r')
        || config
            .lines()
            .filter(|l| l.trim_start().starts_with("skills:"))
            .count()
            != 1
        || config
            .lines()
            .filter(|l| l.trim_start().starts_with("external_dirs:"))
            .count()
            != 1
    {
        return None;
    }
    let line = config
        .lines()
        .skip_while(|l| *l != "skills:")
        .skip(1)
        .take_while(|l| l.is_empty() || l.starts_with(' ') || l.starts_with('#'))
        .find(|l| l.starts_with(PREFIX))?;
    let raw = line.strip_prefix(PREFIX)?;
    if raw == "[]" {
        return Some((line, vec![]));
    }
    let paths: Vec<String> = serde_json::from_str(raw.strip_suffix(MARK)?).ok()?;
    if paths.iter().any(|p| {
        !p.strip_prefix(LIBRARY)
            .is_some_and(orbit_store::folder_name_ok)
    }) {
        return None;
    }
    Some((line, paths))
}

fn save(path: &Path, old: &str, next: &str) -> Result<(), &'static str> {
    let dir = path.parent().ok_or(CUSTOM)?;
    let err = "Could not save Hermes settings.";
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| err)?;
    tmp.write_all(next.as_bytes())
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|_| err)?;
    let mut backup = tempfile::Builder::new()
        .prefix("config.before-orbit-")
        .suffix(".bak")
        .tempfile_in(dir)
        .map_err(|_| err)?;
    backup
        .write_all(old.as_bytes())
        .and_then(|_| backup.as_file().sync_all())
        .map_err(|_| err)?;
    if fs::read_to_string(path).as_deref().ok() != Some(old) {
        return Err(CHANGED);
    }
    backup.keep().map_err(|_| err)?;
    tmp.persist(path).map_err(|_| err)?;
    Ok(())
}

fn inspect(home: &Path, expected: Option<Vec<String>>) -> Result<Value, &'static str> {
    let root = orbit_store::user_skill_root(home).ok_or("Cannot find ~/.claude/skills.")?;
    let scan = orbit_store::scan_skills(&[root]);
    let ids: Vec<_> = scan.skills.into_iter().map(|s| s.id).collect();
    let wanted: Vec<_> = ids
        .iter()
        .filter_map(|id| id.strip_prefix("user:"))
        .map(|name| format!("{LIBRARY}{name}"))
        .collect();
    let dir = home.join(".hermes");
    let path = dir.join("config.yaml");
    let status = |state: &str| json!({"state": state, "skipped": scan.skipped});
    if !path.exists() {
        return Ok(status("missing"));
    }
    if !dir.symlink_metadata().is_ok_and(|m| m.is_dir())
        || !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 1024 * 1024)
    {
        return Ok(status("custom"));
    }
    let config = fs::read_to_string(&path).map_err(|_| "Hermes settings could not be read.")?;
    let Some((line, current)) = managed_line(&config) else {
        return Ok(status("custom"));
    };
    if current == wanted {
        return Ok(status("current"));
    }
    if wanted.is_empty() {
        return Err("No readable skills found. Hermes settings were left unchanged.");
    }
    if let Some(expected) = expected {
        if expected != ids {
            return Err(CHANGED);
        }
        let new_line = format!("{PREFIX}{}{MARK}", json!(wanted));
        let next = config.replace(&format!("\n{line}"), &format!("\n{new_line}"));
        save(&path, &config, &next)?;
        return Ok(status("updated"));
    }
    Ok(status("pending"))
}

#[tauri::command]
pub async fn shared_skills(
    window: tauri::WebviewWindow,
    expected: Option<Vec<String>>,
) -> Result<Value, String> {
    if window.label() != "main" || !crate::companion::trusted(&window) {
        return Err("Use the main Orbit window.".into());
    }
    let home = std::env::var_os("HOME")
        .filter(|h| Path::new(h).is_absolute())
        .ok_or("Home unavailable")?;
    tauri::async_runtime::spawn_blocking(move || inspect(Path::new(&home), expected))
        .await
        .map_err(|_| "Could not check shared skills.")?
        .map_err(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updates_only_the_external_list_after_review() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let config = home.join(".hermes/config.yaml");
        fs::create_dir(home.join(".hermes")).unwrap();
        let original = "skills:\n  external_dirs: []\n  write_approval: false\nother: true\n";
        fs::write(&config, original).unwrap();
        for folder in ["alpha", ".trash/old", "synced/staging"] {
            let p = home.join(".claude/skills").join(folder);
            fs::create_dir_all(&p).unwrap();
            fs::write(p.join("SKILL.md"), "Shared").unwrap();
        }
        assert_eq!(inspect(home, None).unwrap()["state"], "pending");
        assert_eq!(inspect(home, Some(vec![])).unwrap_err(), CHANGED);
        assert_eq!(fs::read_to_string(&config).unwrap(), original);
        assert_eq!(
            inspect(home, Some(vec!["user:alpha".into()])).unwrap()["state"],
            "updated"
        );
        assert_eq!(inspect(home, None).unwrap()["state"], "current");
        let updated = fs::read_to_string(&config).unwrap();
        assert_eq!(
            updated,
            original.replace("[]", "[\"~/.claude/skills/alpha\"] # Orbit shared skills")
        );
        assert_eq!(fs::read_dir(home.join(".hermes")).unwrap().count(), 2);
        for custom in [
            "skills:\n  external_dirs: [custom]",
            "skills:\nother:\n  external_dirs: []",
            "skills:\n  external_dirs: []\n  external_dirs: []",
        ] {
            fs::write(&config, custom).unwrap();
            assert_eq!(
                inspect(home, Some(vec!["user:alpha".into()])).unwrap()["state"],
                "custom"
            );
            assert_eq!(fs::read_to_string(&config).unwrap(), custom);
        }
    }
}
