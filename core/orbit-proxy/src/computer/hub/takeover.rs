//! ADR-061: the physical takeover stop. The helper watches the keyboard and mouse while a live session runs and reports a category
//! (`key`, `mouse` or `scroll`) when the owner, and not the agent, makes an event. Orbit decides here. The helper only reports.
//!
//! - A `takeover` is a Halt with the reason `takeover`, and only when the session is live, active, the helper armed the watch for that
//!   session id, and the setting `takeoverStop` is on. Any other `takeover` is ignored. A halt marks the chat as halted (ADR-059).
//! - Every halt of a live session asks the helper to release held input: `tracked` (what the helper saw held) for an owner halt,
//!   `all` (every button, all modifiers) when the driver failed or changed, because the helper may have missed its events.
//! - The helper is told about each agent input, before and after it, to open a short grace window. These notes never wait.
use super::{Backend, ComputerHub, State};
use crate::computer::screen::Screen;
use orbit_computer::policy::Phase;
use serde_json::json;

/// The plain refusal text for the agent after a takeover.
pub(super) const TAKEOVER_TEXT: &str = "The owner took over. Orbit stopped.";

/// `all` after a driver fault. `tracked` for every other halt.
pub(super) fn release_scope(reason: &str) -> &'static str {
    if matches!(reason, "driver_failed" | "driver_changed") { "all" } else { "tracked" }
}

/// Ask the helper to release input that a halted live session may have left down. It does not wait.
pub(super) fn request_release(s: &State, reason: &str) {
    if let Some(screen) = &s.screen
        && !screen.send_nowait(json!({"cmd": "release_held_input", "scope": release_scope(reason)}))
    {
        tracing::warn!("computer: the held-input release was not queued");
    }
}

/// Tell the helper that the agent is about to send an input, or just did. Only while a watch runs.
pub(super) fn note_agent_input(s: &State) {
    if s.takeover == "watching"
        && let Some(screen) = &s.screen
    {
        screen.send_nowait(json!({"cmd": "agent_input"}));
    }
}

impl ComputerHub {
    /// True when this session id is the last session and a takeover halted it. The agent then gets the plain text, not a vague refusal.
    pub(super) fn was_taken_over(&self, session_id: &str) -> bool {
        let s = self.lock();
        s.session.id() == session_id && s.session.phase() == Phase::Halted && s.halt_reason == Some("takeover")
    }

    /// A `takeover` line of the helper. Returns true when it halted the session.
    pub async fn takeover(&self, session_id: &str, kind: &str) -> bool {
        if !matches!(kind, "key" | "mouse" | "scroll") {
            return false;
        }
        let Some(store) = self.store() else { return false };
        let Ok(Ok(settings)) = tokio::task::spawn_blocking(move || store.computer_settings()).await else {
            return false;
        };
        if !(settings.enabled && settings.live_input) {
            self.end_live_by_switch().await;
            return false;
        }
        if settings.takeover_stop {
            let slot = self.0.live_cancel.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((id, cancel, true)) = slot.as_ref()
                && id == session_id
            {
                cancel.set();
            }
        }
        let armed = {
            let s = self.lock();
            s.takeover == "watching" && s.backend == Backend::Live && s.session.phase() == Phase::Active && s.session.id() == session_id
        };
        if !(armed && settings.enabled && settings.takeover_stop) {
            return false;
        }
        self.halt(Some(session_id), "takeover").await.is_ok_and(|v| v["halted"] == true)
    }

    /// After a live start: turn the watch on when the setting is on. A helper that cannot watch ends the live session with
    /// a clear status (`unavailable` and the helper's code). It never prompts. Returns the state and the code.
    pub(super) async fn arm_takeover(&self, session_id: &str, setting_on: bool, screen: Option<&Screen>) -> (&'static str, Option<String>) {
        let (state, code) = match (setting_on, screen) {
            (false, _) => ("off", None),
            (true, None) => ("unavailable", Some("helper_offline".to_owned())),
            (true, Some(screen)) => match screen.request(json!({"cmd": "takeover_watch", "on": true})).await {
                Ok(_) => ("watching", None),
                Err(e) => ("unavailable", Some(e.helper_code.unwrap_or_else(|| e.code.to_ascii_lowercase()))),
            },
        };
        let mut s = self.lock();
        if s.session.id() == session_id && matches!(s.session.phase(), Phase::Active) {
            if let Some((id, _, watching)) = self.0.live_cancel.lock().unwrap_or_else(|e| e.into_inner()).as_mut()
                && id == session_id
            {
                *watching = state == "watching";
            }
            s.takeover = state;
            s.takeover_code = code.clone();
        }
        (state, code)
    }
}

/// The sentence for the start answer when the helper cannot watch.
pub(super) fn unavailable_text(code: Option<&str>) -> &'static str {
    match code {
        Some("input_monitoring_missing") => {
            " Orbit cannot see when the owner touches the keyboard or mouse: the screen helper has no Input Monitoring access. Click Request Mac permissions in Settings. Halt still works."
        }
        _ => " Orbit cannot see when the owner touches the keyboard or mouse: the screen helper could not start the watch. Halt still works.",
    }
}
