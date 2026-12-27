use serde_json::Value;
use tauri::{Manager, WebviewWindow};

#[tauri::command]
pub async fn instant_command(
    window: WebviewWindow,
    words: String,
) -> Result<Option<String>, String> {
    let app = window.state::<crate::Running>();
    let Some((port, hub)) = app
        .stack
        .lock()
        .unwrap()
        .as_ref()
        .map(|s| (s.proxy.port(), s.proxy.computer_hub()))
    else {
        return Ok(None);
    };
    let trusted = window.url().is_ok_and(|url| {
        url.scheme() == "http"
            && crate::window::is_app_origin(&url, port)
            && (window.label() == "main"
                || (matches!(window.label(), crate::mini::LABEL | crate::panel::LABEL)
                    && url.path() == "/mini"
                    && window.is_focused().unwrap_or(false)))
    });
    if !trusted || words.len() > 500 {
        return Ok(None);
    }
    let Some((id, true)) = hub.screen_session() else {
        return Ok(None);
    };
    let path = app.data.join("userdata/settings.json");
    let unguarded = std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .is_some_and(|settings| {
            settings.is_object() && settings.get("screenGuard").is_none_or(|s| s.as_bool() == Some(false))
        });
    if !unguarded {
        hub.block_shortcuts(&id);
        return Ok(None);
    }
    let reply = hub
        .owner_command(&id, Some(&words))
        .await
        .map_err(|_| "Computer action interrupted. Check the app before trying again.")?;
    if reply["matched"] == false {
        return Ok(None);
    }
    let result = match (reply["decision"].as_str(), reply["effect"].as_str()) {
        (Some("allowed" | "owner_allowed"), Some("confirmed")) => "Action confirmed.",
        (Some("allowed" | "owner_allowed"), _) => {
            "Check the app. The result could not be confirmed."
        }
        (Some("owner_declined" | "denied" | "no_answer"), _) => "Action declined or blocked.",
        _ => "Action stopped. Check the app before trying again.",
    };
    Ok(Some(result.to_owned()))
}
