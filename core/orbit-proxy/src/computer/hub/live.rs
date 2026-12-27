//! Stage 5c (ADR-053): the live backend of the hub. It is a child of `hub` so it can reach the private state.
//!
//! - The live backend runs only when every gate holds (`gates.rs`). A session starts with the live driver or with the read-only helper.
//! - A live step never holds the state lock across a driver call on the async runtime: it runs in `spawn_blocking`. Halt sets the
//!   cancel flag first, without the state lock, so a blocked call dies at once.
//! - A failed live call (timeout, crash, cancel) halts the session. The outcome is unknown and Orbit never replays it.
use super::takeover::note_agent_input;
use super::{
    Backend, BusyGuard, ComputerHub, HubError, LiveGates, Prepared, State, finish, halt_locked, plan_backend,
};
use orbit_computer::{
    action::Action,
    cua_driver::CuaDriver,
    driver::Driver,
    policy::Phase,
    session::{Answer, Proposal, Verdict},
};
use orbit_store::ComputerAuditInput;
use serde_json::Value;

/// The longest element side that the helper accepts (`pointer` fields `w` and `h`).
const MAX_POINTER_SIDE: u32 = 4000;

/// ADR-070: tell the screen helper where to draw the pointer for this step. Fire and forget: the step never waits for it and a
/// dropped or refused command changes nothing. A refused, unanswered or frameless action sends nothing (`pointer_for`).
fn send_pointer(s: &State, proposal: &Proposal, answer: Answer) {
    let (Some(screen), Some(target)) = (&s.screen, s.session.pointer_for(proposal, answer)) else { return };
    let mut command = serde_json::json!({
        "cmd": "pointer", "x": target.x, "y": target.y, "w": target.w.min(MAX_POINTER_SIDE), "h": target.h.min(MAX_POINTER_SIDE),
        "kind": target.kind,
    });
    if let Some(label) = target.label {
        command["label"] = label.into();
    }
    if let Some(shape) = target.shape {
        command["shape"] = shape.into();
    }
    screen.send_nowait(command);
}

impl State {
    /// The gates as the status and the planner see them.
    pub(super) fn live_gates(&self) -> LiveGates {
        let status = self.screen.as_ref().map(super::super::screen::Screen::status);
        let flag = |v: Option<&Value>| v.and_then(Value::as_bool) == Some(true);
        let perm = |k: &str| status.as_ref().is_some_and(|s| flag(s["permissions"].get(k)));
        LiveGates {
            setting_on: self.last_live_input,
            driver_ready: self.live.is_some(),
            helper_connected: status.as_ref().is_some_and(|s| flag(s.get("available"))),
            accessibility: perm("accessibility"),
            screen_recording: perm("screenRecording"),
        }
    }

    pub(super) fn planned_backend(&self) -> Backend {
        plan_backend(self.screen.is_some(), &self.live_gates())
    }
}

/// Back to the read-only or dry-run backend. Dropping the live driver kills its child.
pub(super) fn drop_live(s: &mut State) {
    if s.backend == Backend::Live {
        s.backend = if s.screen.is_some() { Backend::ReadOnly } else { Backend::DryRun };
        s.driver = super::demo_driver();
    }
}

impl ComputerHub {
    /// A live driver only if every gate holds now. If the driver does not start, the session runs read-only.
    pub(super) async fn build_live_driver(&self) -> Option<Box<dyn Driver>> {
        let (pool, screen) = {
            let s = self.lock();
            if s.planned_backend() != Backend::Live {
                return None;
            }
            (s.warm.clone()?, s.screen.clone()?)
        };
        // ADR-060: the child is started once and kept. A session on a running child starts nothing. A start that fails (bad
        // handshake, missing tool, telemetry not confirmed off) keeps the session read-only, as before.
        let started = tokio::task::spawn_blocking(move || {
            let mut resolver = screen;
            pool.ensure_started().map(|()| CuaDriver::with_pool(pool, Box::new(move |name| resolver.resolve_app(name))))
        })
        .await;
        match started {
            Ok(Ok(driver)) => Some(Box::new(driver)),
            Ok(Err(error)) => {
                tracing::error!(error = %error, "computer: the live driver did not start, the session runs read-only");
                None
            }
            Err(_) => None,
        }
    }

    /// A look names an app. The helper gives its identity (pid and bundle id) before the policy runs. Nothing is read here.
    pub(super) async fn prefetch_identity(&self, session_id: &str, raw: &Value, screen: Option<super::super::screen::Screen>) -> Result<(), HubError> {
        let Some(screen) = screen else { return Err(HubError::new("HELPER_OFFLINE", "the screen helper is unavailable")) };
        match Action::parse(raw) {
            Ok(Action::Look { app, .. }) if self.lock().session.id() == session_id => screen.resolve(&app).await,
            // ADR-059: an app that is not running is launched by name. Any other helper refusal still stops the step.
            Ok(Action::Open { app }) if self.lock().session.id() == session_id => match screen.resolve(&app).await {
                Err(e) if e.helper_code.as_deref() == Some("app_not_running") => Ok(()),
                other => other,
            },
            _ => Ok(()),
        }
    }

    /// A step with no card (a look that the policy allows). On the live backend it runs outside the lock.
    pub(super) fn run_now(&self, s: &mut State, proposal: Proposal) -> Prepared {
        if s.backend == Backend::Live {
            s.busy = true;
            return Prepared::Exec { proposal, answer: Answer::NoAnswer, guard: BusyGuard::new(self.clone(), String::new()) };
        }
        let r = s.session.execute(proposal, Answer::NoAnswer, s.driver.as_mut());
        let (reply, rows) = finish(s, &r, None);
        Prepared::Done(Ok(reply), rows)
    }

    /// Run one step on the live driver, off the async threads. A driver failure halts the session.
    pub(super) async fn execute_live(
        &self,
        proposal: Proposal,
        answer: Answer,
        mut guard: BusyGuard,
    ) -> (Result<Value, HubError>, Vec<ComputerAuditInput>) {
        let hub = self.clone();
        let joined = tokio::task::spawn_blocking(move || {
            let mut g = hub.lock();
            let s = &mut *g;
            s.busy = false;
            guard.disarm();
            send_pointer(s, &proposal, answer); // ADR-070: the pointer flies to the element while the input runs
            note_agent_input(s); // ADR-061: grace window before and after an input of the agent
            let result = s.session.execute(proposal, answer, s.driver.as_mut());
            note_agent_input(s);
            let (reply, mut rows) = finish(s, &result, None);
            if result.verdict == Verdict::DriverFailed && let Some(row) = halt_locked(s, "driver_failed") {
                rows.push(row);
            }
            if result.ended || !matches!(s.session.phase(), Phase::Active) {
                drop_live(s);
            }
            (reply, rows)
        })
        .await;
        match joined {
            Ok((reply, rows)) => (Ok(reply), rows),
            Err(_) => (Err(HubError::new("LIVE_FAILED", "the live step stopped")), vec![]),
        }
    }
}
