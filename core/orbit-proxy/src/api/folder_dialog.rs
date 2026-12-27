//! The folder dialog (ADR-139): `POST /dialog/folder`. The owner clicks "Add project" in a chat. The app is a Tauri window and has no
//! native folder dialog of its own, so the proxy asks macOS for one. `osascript` runs one fixed script: it shows the system folder chooser
//! and prints the chosen folder. The client sends no text that reaches the script. The answer is `{"path": "/Users/x/folder"}`, or
//! `{"path": null}` when the owner cancels. Nothing else comes back and nothing is logged. A dialog waits at most [`DIALOG_LIMIT`].
//! This route only shows a dialog and returns a path. It adds no project: the UI does that with the ordinary project call.
use super::{ApiError, json};
use crate::state::ProxyState;
use axum::{Router, http::StatusCode, response::Response, routing::post};
use serde_json::json;
use std::{process::Stdio, time::Duration};
use tokio::{process::Command, time::timeout};

const DIALOG_LIMIT: Duration = Duration::from_secs(600);
/// The one script. It has no part that comes from a client.
const SCRIPT: &str = r#"POSIX path of (choose folder with prompt "Choose a folder for Orbit to work in")"#;
/// `osascript` says this on stderr when the owner presses Cancel.
const CANCELED: &str = "-128";

pub fn routes() -> Router<ProxyState> {
    Router::new().route("/dialog/folder", post(pick))
}

/// What the script printed, as a folder path. `None` for an empty or relative answer. A folder path has no trailing `/`, except `/`.
pub fn parse_chosen(stdout: &str) -> Option<String> {
    let line = stdout.trim_end_matches(['\n', '\r']);
    if !line.starts_with('/') || line.contains('\0') {
        return None;
    }
    let trimmed = line.trim_end_matches('/');
    Some(if trimmed.is_empty() { "/".to_owned() } else { trimmed.to_owned() })
}

/// Did the owner press Cancel? Then there is no error to show.
pub fn is_cancel(stderr: &str) -> bool {
    stderr.contains(CANCELED)
}

async fn pick() -> Result<Response, ApiError> {
    if !cfg!(target_os = "macos") {
        return Err(ApiError::new(StatusCode::NOT_IMPLEMENTED, "not_supported", "the folder dialog works on macOS only"));
    }
    let mut command = Command::new("osascript");
    command.args(["-e", SCRIPT]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let output = match timeout(DIALOG_LIMIT, command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(err)) => {
            tracing::warn!(error = %err, "the folder dialog could not start");
            return Err(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "dialog_failed", "the folder dialog could not start"));
        }
        Err(_) => return Ok(json(StatusCode::OK, &json!({"path": null}))),
    };
    if output.status.success() {
        let path = parse_chosen(&String::from_utf8_lossy(&output.stdout));
        return Ok(json(StatusCode::OK, &json!({"path": path})));
    }
    if is_cancel(&String::from_utf8_lossy(&output.stderr)) {
        return Ok(json(StatusCode::OK, &json!({"path": null})));
    }
    tracing::warn!("the folder dialog failed");
    Err(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "dialog_failed", "the folder dialog failed"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chosen_folder_loses_the_newline_and_the_trailing_slash() {
        assert_eq!(parse_chosen("/Users/x/My Folder/\n").as_deref(), Some("/Users/x/My Folder"));
        assert_eq!(parse_chosen("/Users/x/app\n").as_deref(), Some("/Users/x/app"));
        assert_eq!(parse_chosen("/\n").as_deref(), Some("/"));
    }

    #[test]
    fn an_empty_or_relative_answer_is_no_folder() {
        assert_eq!(parse_chosen(""), None);
        assert_eq!(parse_chosen("\n"), None);
        assert_eq!(parse_chosen("relative/path\n"), None);
        assert_eq!(parse_chosen("/a\0b\n"), None);
    }

    #[test]
    fn the_cancel_text_of_osascript_is_not_an_error() {
        assert!(is_cancel("execution error: User canceled. (-128)"));
        assert!(!is_cancel("execution error: something else (-1700)"));
    }
}
