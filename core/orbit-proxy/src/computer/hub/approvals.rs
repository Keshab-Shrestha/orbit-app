//! ADR-059 (was ADR-055): the "Allow Orbit to control apps" switch is the consent. Memory only: a restart clears the set.
//!
//! A live start opens no card and no dialog (ADR-067). A chat that a halt stopped cannot start a session again for a short time
//! (`HALT_COOLDOWN`). That stops the agent from starting over at once after Halt. After the cooldown the next start goes ahead.
//! The chat id comes from the sidecar MCP credential of the calling thread, never from model text.
//! A halt of any kind, a lost page or a lost helper marks the chat of the session as halted.
use super::{HubError, State};
use std::collections::HashMap;
use std::time::{Duration, Instant};

pub(super) const MAX_CHAT_ID: usize = 128;
/// How long a halted chat cannot start a live session.
pub(super) const HALT_COOLDOWN: Duration = Duration::from_secs(30);

pub(super) struct ChatApprovals {
    /// The chats that the owner stopped with a halt, and when.
    halted: HashMap<String, Instant>,
    /// The chat of the open or last session. A halt marks this one.
    session_chat: Option<String>,
    cooldown: Duration,
}

impl Default for ChatApprovals {
    fn default() -> Self {
        Self { halted: HashMap::new(), session_chat: None, cooldown: HALT_COOLDOWN }
    }
}

impl ChatApprovals {
    /// The owner halted this chat less than the cooldown ago: a live start is refused for now.
    pub(super) fn recently_halted(&self, chat: Option<&str>) -> bool {
        chat.and_then(|c| self.halted.get(c)).is_some_and(|at| at.elapsed() < self.cooldown)
    }

    pub(super) fn set_cooldown(&mut self, cooldown: Duration) {
        self.cooldown = cooldown;
    }

    pub(super) fn same_chat(&self, chat: Option<&str>) -> bool {
        chat.is_some() && chat == self.session_chat.as_deref()
    }

    pub(super) fn begin_session(&mut self, chat: Option<&str>) {
        self.session_chat = chat.map(str::to_owned);
    }

    pub(super) fn mark_session_chat_halted(&mut self) {
        if let Some(c) = self.session_chat.clone() {
            self.halted.insert(c, Instant::now());
        }
    }
}

/// A live start went ahead: the chat is no longer halted.
pub(super) fn grant(s: &mut State, chat: Option<&str>) {
    s.session.approve_chat();
    if let Some(c) = chat {
        s.approvals.halted.remove(c);
    }
}

/// A chat id is 1 to 128 letters, digits and `- _ : .`.
pub(super) fn check_chat_id(id: &str) -> Result<(), HubError> {
    let ok = !id.is_empty() && id.len() <= MAX_CHAT_ID && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b':' | b'.'));
    if ok { Ok(()) } else { Err(HubError::new("BAD_REQUEST", "chat_id needs 1 to 128 letters, digits, - _ : or .")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_ids_are_checked() {
        assert!(check_chat_id("3f2c9a1e-77d0-4b6e-8a3d-1c0b9e8f7a6d").is_ok());
        for bad in ["", "a b", "a/b", &"x".repeat(129), "é"] {
            assert!(check_chat_id(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_halt_marks_the_session_chat_only() {
        let mut a = ChatApprovals::default();
        assert!(!a.recently_halted(Some("c1")) && !a.recently_halted(None));
        a.begin_session(Some("c1"));
        a.mark_session_chat_halted();
        assert!(a.recently_halted(Some("c1")) && !a.recently_halted(Some("c2")) && !a.recently_halted(None));
    }

    #[test]
    fn a_halted_chat_may_start_again_after_the_cooldown() {
        let mut a = ChatApprovals::default();
        a.begin_session(Some("c1"));
        a.mark_session_chat_halted();
        assert!(a.recently_halted(Some("c1")), "right after the halt");
        a.set_cooldown(Duration::ZERO);
        assert!(!a.recently_halted(Some("c1")), "after the cooldown");
    }
}
