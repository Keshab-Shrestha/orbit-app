// Read only known provider files after a main-window request. Never send the
// original configuration, headers, command arguments or environment to JS.
use serde_json::{Value, json};
use std::{io::Read, path::Path};

fn public_source(item: &Value) -> Option<String> {
    if let Some(raw) = item["url"].as_str() {
        let url = tauri::Url::parse(raw).ok()?;
        // A custom path, query or subdomain may itself contain a credential.
        if matches!(
            url.as_str(),
            "https://mcp.supabase.com/mcp"
                | "https://mcp.higgsfield.ai/mcp"
                | "https://mcp.figma.com/mcp"
                | "https://mcp.notion.com/mcp"
                | "https://api.githubcopilot.com/mcp/"
        ) {
            return Some(url.to_string());
        }
    }
    if item["command"] == "npx" {
        for package in ["@shopify/dev-mcp", "@playwright/mcp"] {
            if item["args"] == json!(["-y", package])
                || item["args"] == json!(["-y", format!("{package}@latest")])
            {
                return Some(format!("npx -y {package}"));
            }
        }
    }
    None
}

fn scan(home: &Path) -> Vec<Value> {
    let mut found = vec![];
    for (provider, file, key) in [
        ("Codex", ".codex/config.toml", "mcp_servers"),
        ("Claude Code", ".claude.json", "mcpServers"),
        (
            "Claude Desktop",
            "Library/Application Support/Claude/claude_desktop_config.json",
            "mcpServers",
        ),
        ("OpenCode", ".config/opencode/opencode.json", "mcp"),
        ("OpenCode", ".config/opencode/opencode.jsonc", "mcp"),
    ] {
        let path = home.join(file);
        if !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 4_194_304)
        {
            continue;
        }
        let mut text = String::new();
        let Ok(handle) = std::fs::File::open(path) else {
            continue;
        };
        if handle.take(4_194_305).read_to_string(&mut text).is_err() {
            continue;
        }
        let root: Option<Value> = if file.ends_with(".toml") {
            toml::from_str(&text).ok()
        } else {
            serde_json::from_str(&text).ok()
        };
        let Some(root) = root else {
            found.push(
                json!({"provider":provider,"name":"Unsupported configuration","source":null}),
            );
            continue;
        };
        if let Some(map) = root[key].as_object() {
            for (name, item) in map.iter().take(100) {
                if name.len() > 60
                    || !name
                        .chars()
                        .all(|c| c.is_alphanumeric() || " ._-".contains(c))
                {
                    continue;
                }
                found.push(json!({"provider":provider,"name":name,"source":public_source(item)}));
            }
        }
    }
    found
}

#[tauri::command]
pub async fn plugin_scan(window: tauri::WebviewWindow) -> Result<Vec<Value>, String> {
    if window.label() != "main" || !crate::companion::trusted(&window) {
        return Err("Use the main Orbit window.".into());
    }
    let home = std::env::var_os("HOME").ok_or("Home unavailable")?;
    tauri::async_runtime::spawn_blocking(move || scan(Path::new(&home)))
        .await
        .map_err(|_| "Provider scan failed".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scan_drops_secrets_and_custom_paths() {
        assert_eq!(
            public_source(
                &json!({"url":"https://mcp.supabase.com/mcp","headers":{"Authorization":"secret"}})
            )
            .as_deref(),
            Some("https://mcp.supabase.com/mcp")
        );
        for url in [
            "https://mcp.supabase.com/mcp?token=secret",
            "https://user:secret@mcp.supabase.com/mcp",
            "https://mcp.supabase.com/private",
        ] {
            assert!(public_source(&json!({"url":url})).is_none());
        }
        assert!(
            public_source(
                &json!({"command":"npx","args":["-y","@shopify/dev-mcp","--token","secret"]})
            )
            .is_none()
        );
    }
}

#[tauri::command]
pub async fn plugin_account(
    window: tauri::WebviewWindow,
    id: String,
    action: String,
) -> Result<String, String> {
    use tauri::Manager;

    let panel = window.label() == crate::panel::LABEL
        && matches!(action.as_str(), "activity" | "approve" | "deny");
    let chat = action == "chat" && window.label() == "main" && id.len() <= 1600
        && !id.contains(['\r', '\n'])
        && serde_json::from_str::<[String; 4]>(&id).is_ok();
    let catalog = action == "catalog" && id == "public" && window.label() == "main";
    let account = matches!(
        action.as_str(),
        "connect" | "status" | "disconnect" | "cancel" | "activity" | "approve" | "deny"
            | "pause" | "resume" | "block" | "unblock" | "jobstatus" | "jobcancel" | "blockproject"
    ) && !id.is_empty() && id.len() <= 128
        && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_');
    if (!panel && window.label() != "main")
        || !crate::companion::trusted(&window)
        || !(chat || account || catalog)
    {
        return Err("Invalid account request".into());
    }
    let (path, auth) = window
        .state::<crate::Running>()
        .stack
        .lock()
        .map_err(|_| "Desktop unavailable")?
        .as_ref()
        .ok_or("No active Orbit engine")?
        .plugin_channel
        .clone();
    send((path, auth), &action, &id).await
}
pub(crate) async fn send(
    (path, auth): (String, String),
    action: &str,
    id: &str,
) -> Result<String, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    tokio::time::timeout(std::time::Duration::from_secs(12), async {
        let mut socket = tokio::net::UnixStream::connect(path).await?;
        socket
            .write_all(format!("{auth} {action} {id}\n").as_bytes())
            .await?;
        let mut status = String::new();
        socket.take(262144).read_to_string(&mut status).await?;
        Ok::<_, std::io::Error>(status)
    })
    .await
    .map_err(|_| "Account service timeout")?
    .map_err(|_| "Account service unavailable".into())
}

#[tauri::command]
pub async fn project_apps(
    window: tauri::WebviewWindow,
    root: String,
    selected: String,
) -> Result<Value, String> {
    if window.label() != "main" || !crate::companion::trusted(&window) {
        return Err("Use the main Orbit window.".into());
    }
    if !Path::new(&root).is_absolute() || root.len() > 4096 || selected.len() > 100 {
        return Err("Select a local workspace.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let helper = std::env::current_exe().map_err(|_| "Helper unavailable")?
            .with_file_name("orbit-resources");
        let result = std::process::Command::new(helper)
            .args(["project-apps", &root, &selected])
            .output().map_err(|_| "Helper unavailable")?;
        if !result.status.success() || result.stdout.len() > 65536 {
            return Err("No Mac context available.".into());
        }
        serde_json::from_slice(&result.stdout).map_err(|_| "No Mac context available.".into())
    }).await.map_err(|_| "Could not check apps.")?
}
