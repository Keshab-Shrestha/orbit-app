//! The allowlist of driver tools (ADR-052, ADR-059). The owner approved these 9 and no others.
//! The driver offers about 70 tools. Orbit ignores all extras and never shows them to the model.
use serde_json::Value;
use std::collections::BTreeSet;

pub const ALLOWED_TOOLS: [&str; 9] =
    ["get_window_state", "list_windows", "click", "type_text", "press_key", "scroll", "set_value", "move_cursor", "launch_app"];

/// Tools that only the host calls. The model can never reach them.
pub const HOST_ONLY_TOOLS: [&str; 1] = ["check_permissions"];

pub fn is_model_tool(name: &str) -> bool {
    ALLOWED_TOOLS.contains(&name)
}

pub fn is_host_read_tool(name: &str) -> bool {
    HOST_ONLY_TOOLS.contains(&name)
}

/// The driver tool for an Orbit action kind (`point` is the cursor move). `open` is `launch_app` (ADR-059).
pub fn tool_for_action(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "look" => "get_window_state",
        "click" => "click",
        "type" => "type_text",
        "key" => "press_key",
        "scroll" => "scroll",
        "set_value" => "set_value",
        "point" => "move_cursor",
        "open" => "launch_app",
        _ => return None,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolReport {
    pub present: Vec<String>,
    pub missing: Vec<String>,
    /// Driver tools that Orbit does not use. Ignored, never exposed.
    pub extras: Vec<String>,
}

impl ToolReport {
    pub fn is_complete(&self) -> bool {
        self.missing.is_empty()
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum AllowError {
    BadToolsList,
}

impl std::fmt::Display for AllowError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "the driver tools/list result has no `tools` array of named tools")
    }
}

impl std::error::Error for AllowError {}

/// Compares a `tools/list` result with the allowlist.
pub fn check_tools(list_result: &Value) -> Result<ToolReport, AllowError> {
    let tools = list_result.get("tools").and_then(Value::as_array).ok_or(AllowError::BadToolsList)?;
    let mut names = BTreeSet::new();
    for t in tools {
        names.insert(t.get("name").and_then(Value::as_str).ok_or(AllowError::BadToolsList)?.to_string());
    }
    let present = ALLOWED_TOOLS.iter().filter(|n| names.contains(**n)).map(|n| n.to_string()).collect();
    let missing = ALLOWED_TOOLS.iter().filter(|n| !names.contains(**n)).map(|n| n.to_string()).collect();
    let extras = names.into_iter().filter(|n| !is_model_tool(n)).collect();
    Ok(ToolReport { present, missing, extras })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn list(names: &[&str]) -> Value {
        json!({ "tools": names.iter().map(|n| json!({ "name": n })).collect::<Vec<_>>() })
    }

    #[test]
    fn all_nine_are_model_tools() {
        for n in ALLOWED_TOOLS {
            assert!(is_model_tool(n));
        }
    }

    #[test]
    fn dangerous_and_host_tools_are_refused() {
        for n in [
            "kill_app", "run_script", "run_steps", "clipboard_read", "clipboard_write", "browser_navigate", "set_config",
            "install_extension", "update", "check_permissions", "launch_app_x", "hotkey", "drag", "", "Click", "click ",
        ] {
            assert!(!is_model_tool(n), "{n:?}");
        }
    }

    #[test]
    fn every_action_tool_is_on_the_allowlist() {
        for k in ["look", "click", "type", "key", "scroll", "set_value", "point", "open"] {
            assert!(is_model_tool(tool_for_action(k).unwrap()), "{k}");
        }
        assert_eq!(tool_for_action("open"), Some("launch_app"));
        assert_eq!(tool_for_action("kill_app"), None);
    }

    #[test]
    fn extras_are_reported_not_exposed() {
        let mut names: Vec<&str> = ALLOWED_TOOLS.to_vec();
        names.extend(["kill_app", "run_script"]);
        let r = check_tools(&list(&names)).unwrap();
        assert!(r.is_complete());
        assert_eq!(r.extras, ["kill_app", "run_script"]);
        assert!(r.extras.iter().all(|e| !is_model_tool(e)));
    }

    #[test]
    fn a_renamed_or_missing_tool_is_reported_missing() {
        let r = check_tools(&list(&["get_window_state", "list_windows", "click", "type_text", "press_key", "scroll", "set_value", "move_pointer", "launch_app"])).unwrap();
        assert!(!r.is_complete());
        assert_eq!(r.missing, ["move_cursor"]);
        assert_eq!(r.extras, ["move_pointer"]);
    }

    #[test]
    fn a_malformed_list_is_an_error() {
        assert_eq!(check_tools(&json!({})), Err(AllowError::BadToolsList));
        assert_eq!(check_tools(&json!({ "tools": [ { "x": 1 } ] })), Err(AllowError::BadToolsList));
    }
}
