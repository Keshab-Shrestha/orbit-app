//! The computer hub (ADR-037): it owns the session and the driver, and it is the only place that opens an approval card.
//!
//! - Without a screen helper this uses the demo dry run. An attached helper allows policy-approved text reads only; all input is refused.
//! - A card is answered only by the native host over an in-process channel. A card has an unguessable single-use id and lives 60 s.
//!   No answer, a lost page, a replaced page, a halt or a dropped caller all mean `NoAnswer`. With no page connected a card is
//!   `NoAnswer` at once.
//! - Nothing here reads a runtime mode or a full-access flag. The session ignores both and no command can set them.
//! - One session at a time, and one open card at a time (`BUSY` for a second call).
//! - The audit rows hold no typed text and no label: they come from the session, which holds none.
use super::demo;
use super::gates::{Backend, LiveGates, plan_backend};
use orbit_computer::{
    cua_warm::WarmPool,
    driver::{Driver, DryRun, FakeDriver},
    policy::Phase,
    session::{Answer, Config, Session, SystemClock},
};
use orbit_store::{ComputerAuditInput, ComputerSettings, Store, time::now_ms};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::sync::{mpsc, oneshot};

struct StateGuard<'a>(MutexGuard<'a, State>, &'a Shared);

impl std::ops::Deref for StateGuard<'_> {
    type Target = State;
    fn deref(&self) -> &State { &self.0 }
}
impl std::ops::DerefMut for StateGuard<'_> {
    fn deref_mut(&mut self) -> &mut State { &mut self.0 }
}
impl Drop for StateGuard<'_> {
    fn drop(&mut self) {
        let s = &self.0;
        *self.1.lease.lock().unwrap_or_else(|e| e.into_inner()) =
            matches!(s.session.phase(), Phase::AwaitingStart | Phase::Active)
                .then(|| (s.session.id().to_owned(), s.screen_armed));
    }
}

mod act;
mod agents;
mod apps;
mod approvals;
mod batch;
mod client;
mod helpers;
mod improve;
mod learn;
mod live;
mod memory;
mod open;
mod refusal;
mod plugins;
mod replies;
mod start;
mod switch;
mod takeover;
mod types;
mod workflows;
pub use agents::AgentCall;
pub use apps::AppCall;
pub use improve::ImproveCall;
pub use memory::RememberCall;
pub use replies::ReplyDraftCall;
pub use workflows::WorkflowCall;
use act::{BusyGuard, Prepared};
use approvals::{ChatApprovals, check_chat_id, grant};
use helpers::{
    backend_of, check_session_id, close_cards, config_of, finish, halt_locked, lose_channel,
    open_card, send, status_value,
};
use live::drop_live;
use types::{Client, Pending, Shared, State};
pub use types::{DriverFactory, HostCard, HubError, LiveSpec};

pub const CARD_TIMEOUT: Duration = Duration::from_secs(60);
/// ADR-073: a session that ran nothing for this long ends by itself. A model turn between two steps takes 8 to 17 seconds, so this is
/// well above it.
pub const IDLE_END: Duration = Duration::from_secs(120);
pub const MAX_SESSION_ID: usize = 64;
const MAX_APP_NAME: usize = 200;
const CLIENT_QUEUE: usize = 64;
const MINUTE_MS: u64 = 60_000;

/// Shared by the socket, the web channel and the REST routes. Cheap to clone.
#[derive(Clone)]
pub struct ComputerHub(Arc<Shared>);

impl Default for ComputerHub {
    fn default() -> Self {
        Self::new()
    }
}

fn demo_driver() -> Box<dyn Driver> {
    Box::new(DryRun::new(FakeDriver::plain(demo::spec())))
}

fn idle_session() -> Session {
    Session::new(Config::default(), Box::new(SystemClock::new()))
}

impl ComputerHub {
    pub fn new() -> Self {
        Self::custom(Arc::new(demo_driver), CARD_TIMEOUT)
    }

    /// How long a chat that the owner halted cannot start a live session (default 30 s). For tests.
    pub fn set_halt_cooldown(&self, cooldown: Duration) {
        self.lock().approvals.set_cooldown(cooldown);
    }

    /// A hub with its own driver factory and card timeout. For tests: the real app uses [`ComputerHub::new`].
    pub fn custom(factory: DriverFactory, card_timeout: Duration) -> Self {
        let state = State {
            session: idle_session(),
            owner_goal: false,
            shortcuts: None,
            driver: factory(),
            audited: 0,
            busy: false,
            mac_plan: None,
            cards: HashMap::new(),
            client: None,
            next_client: 0,
            last_enabled: false,
            approver: None,
            screen: None,
            screen_armed: false,
            live: None,
            warm: None,
            backend: Backend::DryRun,
            last_live_input: false,
            approvals: ChatApprovals::default(),
            takeover: "idle",
            takeover_code: None,
            last_takeover_stop: false,
            halt_reason: None,
            last_activity: std::time::Instant::now(),
        };
        Self(Arc::new(Shared {
            lease: Mutex::new(None),
            live_cancel: Mutex::new(None),
            client_id: AtomicU64::new(0),
            state: Mutex::new(state),
            store: Mutex::new(None),
            skill_home: Mutex::new(None),
            factory,
            card_timeout,
        }))
    }

    /// Give the hub the store for the settings and the audit. Without a store computer control stays off.
    pub fn attach_store(&self, store: Arc<Store>) {
        *self.0.store.lock().unwrap_or_else(|e| e.into_inner()) = Some(store);
    }

    pub(crate) fn set_skill_home(&self, home: Option<std::path::PathBuf>) {
        *self.0.skill_home.lock().unwrap_or_else(|e| e.into_inner()) = home;
    }

    /// Attach the native approval surface. With no host (CLI/web mode), every ask fails closed.
    pub fn attach_approver(&self) -> mpsc::Receiver<HostCard> {
        let (tx, rx) = mpsc::channel(CLIENT_QUEUE);
        let mut state = self.lock();
        close_cards(&mut state, "approver_replaced");
        state.approver = Some(tx);
        rx
    }

    /// Desktop host only. Attaching a native helper ends any previous session.
    pub fn attach_screen(&self, screen: super::screen::Screen) {
        let mut s = self.lock();
        if matches!(s.session.phase(), Phase::Active | Phase::AwaitingStart) {
            s.approvals.mark_session_chat_halted(); // ADR-059: a lost helper is a halt of that chat
            s.session.halt();
            close_cards(&mut s, "helper_attached");
        }
        drop_live(&mut s);
        s.screen = Some(screen);
        s.screen_armed = false;
    }

    /// Desktop host only: the driver is installed, its signature checks out and the probe passed. This is one gate for live
    /// input. It does not turn live input on. `None` removes the driver.
    pub fn attach_live_driver(&self, spec: Option<LiveSpec>) {
        self.cancel_live(None);
        let row = {
            let mut s = self.lock();
            let row = halt_locked(&mut s, "driver_changed");
            s.warm = spec.as_ref().map(|l| WarmPool::new(&l.bin, &l.home)); // the old pool drops here and kills its child
            s.live = spec;
            row
        };
        if let Some(row) = row
            && let Ok(runtime) = tokio::runtime::Handle::try_current()
        {
            let hub = self.clone();
            runtime.spawn(async move { hub.persist(vec![row]).await });
        }
    }

    fn cancel_live(&self, session_id: Option<&str>) {
        let slot = self.0.live_cancel.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((id, cancel, _)) = slot.as_ref()
            && session_id.is_none_or(|want| want == id)
        {
            cancel.set();
        }
    }

    pub fn screen_session(&self) -> Option<(String, bool)> {
        let s = self.lock();
        matches!(s.session.phase(), Phase::AwaitingStart | Phase::Active)
            .then(|| (s.session.id().to_owned(), s.screen_armed))
    }

    pub fn screen_time_limit_reached(&self) -> bool {
        self.lock().session.time_limit_reached()
    }

    /// ADR-073: an open session that ran nothing for `idle` and waits for no step and no card. The supervisor ends it.
    pub fn session_idle_for(&self, idle: Duration) -> bool {
        let s = self.lock();
        s.session.phase() == Phase::Active && !s.busy && s.last_activity.elapsed() > idle
    }

    pub async fn request_screen_permissions(&self) -> Result<Value, HubError> {
        let screen =
            self.lock().screen.clone().ok_or_else(|| {
                HubError::new("HELPER_OFFLINE", "the screen helper is not installed")
            })?;
        screen.request(json!({"cmd":"requestPermissions"})).await?;
        Ok(self.status().await)
    }

    pub fn card_pending(&self, client: u64, card_id: &str) -> bool {
        self.lock().cards.get(card_id).is_some_and(|p| {
            p.client == client && !p.tx.is_closed() && std::time::Instant::now() < p.expires
        })
    }

    fn lock(&self) -> StateGuard<'_> {
        StateGuard(self.0.state.lock().unwrap_or_else(|e| e.into_inner()), &self.0)
    }

    pub(super) fn helper_lease(&self) -> Option<(String, bool)> {
        self.0.lease.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub(super) fn helper_expiry(&self) -> Option<(String, &'static str)> {
        let s = self.0.state.try_lock().ok()?;
        let reason = if s.session.time_limit_reached() {
            "time_cap"
        } else if s.session.phase() == Phase::Active && !s.busy && s.last_activity.elapsed() > IDLE_END {
            "idle"
        } else {
            return None;
        };
        Some((s.session.id().to_owned(), reason))
    }

    fn store(&self) -> Option<Arc<Store>> {
        self.0
            .store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    // ----- settings, audit -----

    async fn settings(&self) -> Option<ComputerSettings> {
        let store = self.store()?;
        match tokio::task::spawn_blocking(move || store.computer_settings()).await {
            Ok(Ok(s)) => {
                {
                    let mut state = self.lock();
                    state.last_enabled = s.enabled;
                    state.last_live_input = s.live_input;
                    state.last_takeover_stop = s.takeover_stop;
                }
                if !(s.enabled && s.live_input) {
                    self.end_live_by_switch().await; // ADR-059: the master switches end a live session
                }
                Some(s)
            }
            Ok(Err(err)) => {
                tracing::error!(error = %err, "computer: the settings did not load");
                None
            }
            Err(_) => None,
        }
    }

    /// Off unless the store is open and the owner turned control on.
    pub async fn enabled(&self) -> bool {
        self.settings().await.is_some_and(|s| s.enabled)
    }

    async fn gate(&self) -> Result<ComputerSettings, HubError> {
        self.settings()
            .await
            .filter(|s| s.enabled)
            .ok_or_else(|| HubError::new("COMPUTER_OFF", "computer control is off"))
    }

    async fn monitor_shortcut(&self, id: &str, recipe: bool, success: bool) {
        if let Some(store) = self.store() {
            let id = id.to_owned();
            let _ = tokio::task::spawn_blocking(move || store.monitor_shortcut(&id, recipe, success)).await;
        }
    }

    async fn persist(&self, rows: Vec<ComputerAuditInput>) {
        let Some(store) = self.store().filter(|_| !rows.is_empty()) else {
            return;
        };
        let at = now_ms();
        let repeat = {
            let state = self.lock();
            let count = state.session.repeated_actions();
            (count > 0 && rows.iter().any(|r| r.session_id == state.session.id()))
                .then(|| (state.session.id().to_owned(), count))
        };
        match tokio::task::spawn_blocking(move || {
            let result = store.append_computer_audit(&rows, at);
            if let Some((id, count)) = repeat {
                store.monitor_repeats(&id, count);
            }
            result
        })
            .await
        {
            Ok(Ok(())) => {}
            Ok(Err(err)) => tracing::error!(error = %err, "computer: the audit did not write"),
            Err(_) => tracing::error!("computer: the audit write stopped"),
        }
    }

    // ----- status -----

    pub async fn status(&self) -> Value {
        let enabled = self.enabled().await;
        status_value(enabled, &self.lock())
    }

    // ----- web channel -----

    /// An error frame for one page.
    pub(crate) fn send_error(&self, client: u64, code: &'static str) {
        let s = self.lock();
        if s.client.as_ref().is_some_and(|c| c.id == client) {
            send(&s.client, json!({"type": "error", "code": code}));
        }
    }

    /// Resolve a native dialog result. This method has no network or IPC command.
    pub fn answer_host(&self, card: &HostCard, allowed: bool) -> Result<(), &'static str> {
        self.answer(
            card.client,
            &card.card_id,
            if allowed {
                Answer::Allow
            } else {
                Answer::Decline
            },
        )
    }

    /// Native host only: the owner answers a card. Only `Allow` and `Decline` exist here. An unknown, used, expired or foreign card is refused.
    pub fn answer(&self, client: u64, card_id: &str, answer: Answer) -> Result<(), &'static str> {
        if !matches!(answer, Answer::Allow | Answer::Decline) {
            return Err("bad_message");
        }
        let mut g = self.lock();
        let s = &mut *g;
        match s.cards.get(card_id) {
            Some(p)
                if p.client == client
                    && !p.tx.is_closed()
                    && std::time::Instant::now() < p.expires => {}
            _ => return Err("unknown_card"),
        }
        let Some(p) = s.cards.remove(card_id) else {
            return Err("unknown_card");
        };
        if p.tx.send(answer).is_err() {
            return Err("unknown_card"); // the caller stopped waiting
        }
        send(
            &s.client,
            json!({"type": "card_closed", "card_id": card_id, "reason": "answered"}),
        );
        Ok(())
    }

    pub fn reserve_mac_plan(&self) -> Option<MacPlanLease> {
        let mut s = self.lock();
        if s.busy || s.mac_plan.is_some() || matches!(s.session.phase(), Phase::Active | Phase::AwaitingStart) {
            return None;
        }
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        s.mac_plan = Some(stop.clone());
        Some(MacPlanLease(self.clone(), stop))
    }

    // ----- halt -----

    /// Halt the open session. `session_id` must match when it is given. The Stop button, the halt message of the socket, a lost page
    /// and the off switch all end here.
    pub async fn halt(
        &self,
        session_id: Option<&str>,
        reason: &'static str,
    ) -> Result<Value, HubError> {
        self.cancel_live(session_id); // first, without the state lock: a blocked driver call dies at once
        let (halted, rows) = {
            let mut g = self.lock();
            let s = &mut *g;
            if session_id.is_some_and(|id| id.is_empty() || s.session.id() != id) {
                return Err(HubError::new("NO_SESSION", "no such session"));
            }
            if session_id.is_none() && let Some(stop) = &s.mac_plan {
                stop.store(true, Ordering::Release);
                return Ok(json!({"ok": true, "cmd": "halt", "halted": true}));
            }
            match halt_locked(s, reason) {
                Some(row) => (true, vec![row]),
                None => (false, vec![]),
            }
        };
        self.persist(rows).await;
        Ok(json!({"ok": true, "cmd": "halt", "halted": halted}))
    }

    async fn await_answer(&self, id: &str, rx: oneshot::Receiver<Answer>) -> Answer {
        match tokio::time::timeout(self.0.card_timeout, rx).await {
            Ok(Ok(answer)) => answer,
            Ok(Err(_)) => Answer::NoAnswer, // halted, lost page or replaced page
            Err(_) => {
                let mut g = self.lock();
                if g.cards.remove(id).is_some() {
                    send(
                        &g.client,
                        json!({"type": "card_closed", "card_id": id, "reason": "timeout"}),
                    );
                }
                Answer::NoAnswer
            }
        }
    }
}

pub struct MacPlanLease(ComputerHub, Arc<std::sync::atomic::AtomicBool>);

impl MacPlanLease {
    pub fn stopped(&self) -> bool {
        self.1.load(Ordering::Acquire)
    }
}

impl Drop for MacPlanLease {
    fn drop(&mut self) {
        self.0.lock().mac_plan = None;
    }
}
