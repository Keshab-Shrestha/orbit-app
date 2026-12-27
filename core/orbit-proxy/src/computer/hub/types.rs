//! Plain data types of the hub: the error, the page client, the card records, the state and the shared cell.
use super::super::gates::Backend;
use super::super::screen::Screen;
use super::approvals::ChatApprovals;
use orbit_computer::{
    cua_warm::WarmPool,
    driver::{Cancel, Driver},
    session::{Answer, Session},
};
use orbit_store::Store;
use serde_json::Value;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, atomic::AtomicU64},
    time::Duration,
};
use tokio::sync::{mpsc, oneshot};

pub type DriverFactory = Arc<dyn Fn() -> Box<dyn Driver> + Send + Sync>;

/// A refusal at the protocol level: a stable code and a short message that never holds input text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HubError {
    pub code: &'static str,
    pub message: String,
    /// ADR-059: the stable code of the native helper for `HELPER_REFUSED` (for example `no_window`). It holds no window text.
    pub helper_code: Option<String>,
}

impl HubError {
    pub(crate) fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            helper_code: None,
        }
    }

    /// A helper refusal. Only a short lowercase code is kept. Any other text becomes `read_failed`.
    pub(crate) fn helper_refused(code: Option<&str>) -> Self {
        let ok = |c: &&str| !c.is_empty() && c.len() <= 40 && c.bytes().all(|b| b.is_ascii_lowercase() || b == b'_');
        let code = code.filter(ok).unwrap_or("read_failed").to_owned();
        Self { code: "HELPER_REFUSED", message: format!("the screen helper refused the request: {code}"), helper_code: Some(code) }
    }
}

pub(super) struct Client {
    pub(super) id: u64,
    pub(super) tx: mpsc::Sender<String>,
}

/// Delivered only in-process to the native host. Never accepted over a socket or HTTP.
pub struct HostCard {
    pub client: u64,
    pub card_id: String,
    pub frame: Value,
}

pub(super) struct Pending {
    pub(super) client: u64,
    pub(super) tx: oneshot::Sender<Answer>,
    pub(super) expires: std::time::Instant,
}

pub(super) struct State {
    pub(super) session: Session,
    pub(super) owner_goal: bool,
    pub(super) shortcuts: Option<bool>,
    pub(super) driver: Box<dyn Driver>,
    /// How many session audit rows are already written to the store.
    pub(super) audited: usize,
    pub(super) busy: bool,
    pub(super) mac_plan: Option<Arc<std::sync::atomic::AtomicBool>>,
    pub(super) cards: HashMap<String, Pending>,
    pub(super) client: Option<Client>,
    pub(super) next_client: u64,
    /// The `enabled` flag as the last store read saw it. Only for status frames.
    pub(super) last_enabled: bool,
    pub(super) approver: Option<mpsc::Sender<HostCard>>,
    pub(super) screen: Option<Screen>,
    pub(super) screen_armed: bool,
    /// The installed and verified driver (stage 5). Set by the host only. Without it live input stays off.
    pub(super) live: Option<LiveSpec>,
    /// ADR-060: the warm driver child for the installed driver. Made with `live`, shared by every live session, stopped after 120 s
    /// idle, killed by a halt.
    pub(super) warm: Option<WarmPool>,
    /// The backend of the open session. For an idle hub the status computes it from the gates.
    pub(super) backend: Backend,
    /// The `liveInput` setting as the last store read saw it.
    pub(super) last_live_input: bool,
    /// ADR-055: the chats that the owner approved. Memory only.
    pub(super) approvals: ChatApprovals,
    /// ADR-061: the takeover watch of the open session: `idle`, `off` (the setting), `watching` or `unavailable`.
    pub(super) takeover: &'static str,
    /// The helper's refusal code when the state is `unavailable` (for example `input_monitoring_missing`).
    pub(super) takeover_code: Option<String>,
    /// The `takeoverStop` setting as the last store read saw it. On until the owner turns it off.
    pub(super) last_takeover_stop: bool,
    /// Why the last session halted. Only for the plain refusal text after a takeover.
    pub(super) halt_reason: Option<&'static str>,
    /// ADR-073: when the session last started or ran a step. An idle session ends by itself (`IDLE_END`).
    pub(super) last_activity: std::time::Instant,
}

/// An installed driver that passed the signature check and the stage 4 probe. The host builds it. The hub trusts it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveSpec {
    /// The `cua-driver` binary in `<app data>/driver/<version>/`.
    pub bin: PathBuf,
    /// The private HOME of the driver child.
    pub home: PathBuf,
}

pub(super) struct Shared {
    pub(super) lease: Mutex<Option<(String, bool)>>,
    /// The cancel flag of the open live session. Halt sets it without the state lock, so a blocked driver call dies at once.
    pub(super) live_cancel: Mutex<Option<(String, Cancel, bool)>>,
    /// The id of the registered page, for the cancel on page loss. 0 means no page.
    pub(super) client_id: AtomicU64,
    pub(super) state: Mutex<State>,
    pub(super) store: Mutex<Option<Arc<Store>>>,
    pub(super) skill_home: Mutex<Option<std::path::PathBuf>>,
    pub(super) factory: DriverFactory,
    pub(super) card_timeout: Duration,
}

#[cfg(test)]
mod tests {
    use super::HubError;

    #[test]
    fn a_helper_refusal_keeps_a_short_lowercase_code_and_nothing_else() {
        let e = HubError::helper_refused(Some("no_window"));
        assert_eq!((e.code, e.helper_code.as_deref()), ("HELPER_REFUSED", Some("no_window")));
        for bad in [Some("Secret Window Title"), Some(""), Some("x\ny"), Some(&"a".repeat(41)[..]), None] {
            assert_eq!(HubError::helper_refused(bad).helper_code.as_deref(), Some("read_failed"), "{bad:?}");
        }
    }
}
