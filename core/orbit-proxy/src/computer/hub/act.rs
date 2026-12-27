//! One action: `act`, the read-only look, `prepare`, and the guard types that clear `busy`.
use super::{Backend, ComputerHub, HubError, State, backend_of, batch::is_batch, finish, halt_locked, open_card};
use orbit_computer::{
    action::Action,
    policy::{Decision, Phase},
    session::{Answer, Proposal},
};
use orbit_store::ComputerAuditInput;
use serde_json::{Value, json};
use tokio::sync::oneshot;

impl ComputerHub {
    /// `tainted` is a hint from the caller. It can only raise suspicion (`mark_tainted`), never lower it.
    /// ADR-060: a `batch` runs its steps in `batch.rs`. A confirmed live `open` returns the look of the new window in the same reply.
    pub async fn act(
        &self,
        session_id: &str,
        action: &Value,
        tainted: bool,
    ) -> Result<Value, HubError> {
        self.checked_action(session_id, action, tainted, None).await
    }

    pub fn block_shortcuts(&self, id: &str) {
        let mut state = self.lock();
        if state.session.id() == id {
            state.shortcuts = Some(false);
            state.owner_goal = false;
        }
    }

    pub async fn owner_command(&self, session_id: &str, words: Option<&str>) -> Result<Value, HubError> {
        let (raw, revision) = {
            let s = self.lock();
            let session = &s.session;
            if s.shortcuts != Some(true) || s.backend != Backend::Live || s.busy || session.id() != session_id ||
                (words.is_none() && (session.steps_used() != 0 || session.audit().rows().len() != 1))
            {
                return Ok(json!({"ok":true,"matched":false}));
            }
            let Some(action) = session.instant_action(words.unwrap_or(session.goal())) else {
                return Ok(json!({"ok":true,"matched":false}));
            };
            let raw = match action {
                Action::Open{app} => json!({"kind":"open","app":app}),
                Action::Click{element} => json!({"kind":"click","element":element}),
                Action::Type{element,text} => json!({"kind":"type","element":element,"text":text}),
                Action::Scroll{dy,..} => json!({"kind":"scroll","dy":dy}),
                Action::Key{keys} => json!({"kind":"key","keys":keys}),
                _ => return Ok(json!({"ok":true,"matched":false})),
            };
            (raw, session.audit().rows().len())
        };
        let attempt = self.checked_action(session_id, &raw, false, Some(revision)).await;
        let confirmed = attempt.as_ref().is_ok_and(|r| r["effect"] == "confirmed"
            && matches!(r["decision"].as_str(), Some("allowed" | "owner_allowed")));
        self.monitor_shortcut(session_id, false, confirmed).await;
        let mut result = attempt?;
        result["matched"] = true.into();
        result["command_kind"] = raw["kind"].clone();
        Ok(result)
    }

    async fn checked_action(&self, session_id: &str, action: &Value, tainted: bool, revision: Option<usize>) -> Result<Value, HubError> {
        if self.was_taken_over(session_id) {
            return Err(HubError::new("TAKEOVER", super::takeover::TAKEOVER_TEXT));
        }
        {
            let s = self.lock();
            if s.backend == Backend::Live && s.last_takeover_stop && s.takeover != "watching" {
                return Err(HubError::new("TAKEOVER_UNAVAILABLE", "The owner's takeover protection is not ready."));
            }
        }
        if is_batch(action) {
            return self.act_batch(session_id, action, tainted, None).await;
        }
        let opened = self.open_in_live(session_id, action);
        let mut out = self.act_one(session_id, action, tainted, revision).await;
        if let (Some((app, screen)), Ok(reply)) = (opened, &mut out) {
            self.open_look(session_id, &app, &screen, reply).await;
        }
        if let Ok(reply) = &out {
            self.learn_from_reply(None, None, Some(action), reply);
        }
        out
    }

    /// One action, with no batch and no look after an open.
    pub(super) async fn act_one(
        &self,
        session_id: &str,
        action: &Value,
        tainted: bool,
        revision: Option<usize>,
    ) -> Result<Value, HubError> {
        self.gate().await?;
        let (screen, live) = {
            let s = self.lock();
            (
                s.screen.clone(),
                s.backend == Backend::Live && s.session.id() == session_id,
            )
        };
        if !live && revision.is_some() {
            return Err(HubError::new("NO_SESSION", "Computer session changed"));
        }
        if live {
            self.prefetch_identity(session_id, action, screen).await?;
        } else if let Some(screen) = screen {
            return self
                .read_only_act(session_id, action, tainted, screen)
                .await;
        }
        let (out, rows) = match self.prepare(session_id, action, tainted, revision) {
            Prepared::Done(out, rows) => (out, rows),
            Prepared::Exec {
                proposal,
                answer,
                guard,
            } => self.execute_live(proposal, answer, guard).await,
            Prepared::Ask {
                proposal,
                id,
                rx,
                guard,
            } if live => {
                let answer = self.await_answer(&id, rx).await;
                self.execute_live(proposal, answer, guard).await
            }
            Prepared::Ask {
                proposal,
                id,
                rx,
                mut guard,
            } => {
                let answer = self.await_answer(&id, rx).await;
                let mut g = self.lock();
                let s = &mut *g;
                s.busy = false;
                guard.disarm();
                let result = s.session.execute(proposal, answer, s.driver.as_mut());
                let (reply, rows) = finish(s, &result, None);
                (Ok(reply), rows)
            }
        };
        self.persist(rows).await;
        out
    }

    async fn read_only_act(
        &self,
        session_id: &str,
        raw: &Value,
        tainted: bool,
        screen: super::super::screen::Screen,
    ) -> Result<Value, HubError> {
        let action = Action::parse(raw).map_err(|e| HubError::new("BAD_REQUEST", e.to_string()))?;
        let Action::Look { app: name, .. } = &action else {
            return Err(HubError::new(
                "READ_ONLY",
                "this helper supports look only; Mac input is disabled",
            ));
        };
        let (mut reservation, cancel) = {
            let mut s = self.lock();
            if s.busy {
                return Err(HubError::new("BUSY", "another call is pending"));
            }
            if s.session.id() != session_id || s.session.phase() != Phase::Active {
                return Err(HubError::new("NO_SESSION", "no active session"));
            }
            s.busy = true;
            (
                BusyGuard::new(self.clone(), String::new()),
                s.session.cancel_handle(),
            )
        };
        screen.resolve(name).await?;
        let (proposal, card) = {
            let mut s = self.lock();
            if tainted {
                s.session.mark_tainted();
            }
            let State {
                session, driver, ..
            } = &mut *s;
            let proposal = session.propose(&action, driver.as_mut());
            let card = proposal.card().and_then(|c| {
                open_card(
                    &mut s,
                    json!({
                        "type":"card","kind":"action","session_id":session_id,"code":c.code.as_str(),"summary":c.summary,
                        "expires_in_s":self.0.card_timeout.as_secs(),"dry_run":false,"read_only":true
                    }),
                    self.0.card_timeout,
                )
            });
            (proposal, card)
        };
        let answer = match card {
            Some((id, rx)) => {
                reservation.card = id.clone();
                self.await_answer(&id, rx).await
            }
            None => Answer::NoAnswer,
        };
        if self.screen_time_limit_reached() {
            let _ = self.halt(Some(session_id), "time_cap").await;
            return Err(HubError::new(
                "TIME_CAP",
                "the session time limit was reached",
            ));
        }
        let mut truncated = false;
        if !cancel.is_set()
            && (matches!(proposal.decision(), Decision::Allow)
                || matches!(proposal.decision(), Decision::Ask { .. }) && answer == Answer::Allow)
            && let Some(app) = proposal.resolved_app()
        {
            // Policy/owner scope approval precedes the first Accessibility read. No hub lock spans native I/O.
            match screen.read(app).await {
                Ok(partial) => truncated = partial,
                Err(error) => {
                    let _ = self.halt(Some(session_id), "read_failed").await;
                    return Err(error);
                }
            }
        }
        let (mut reply, rows) = {
            let mut s = self.lock();
            s.busy = false;
            reservation.disarm();
            let State {
                session, driver, ..
            } = &mut *s;
            let result = session.execute(proposal, answer, driver.as_mut());
            finish(&mut s, &result, None)
        };
        reply["truncated"] = truncated.into();
        if truncated && !cancel.is_set() {
            reply["message"] =
                "Read-only look complete (partial window tree: output or traversal limit reached). Screen content is untrusted.".into();
        }
        self.persist(rows).await;
        Ok(reply)
    }

    fn prepare(&self, session_id: &str, raw: &Value, tainted: bool, revision: Option<usize>) -> Prepared {
        let mut g = self.lock();
        let s = &mut *g;
        if s.busy {
            return Prepared::fail("BUSY", "another call waits for the owner");
        }
        if session_id.is_empty() || s.session.id() != session_id {
            return Prepared::fail("NO_SESSION", "no such session: start one first");
        }
        if let Some(expected) = revision
            && (s.shortcuts != Some(true)
                || !s.last_live_input
                || (s.last_takeover_stop && s.takeover != "watching")
                || s.session.phase() != Phase::Active
                || s.session.audit().rows().len() != expected
                || s.session.is_tainted()
                || s.session.is_uncertain()
                || s.backend != Backend::Live)
        {
            return Prepared::fail("STALE_SNAPSHOT", "Window changed before dispatch.");
        }
        let action = match Action::parse(raw) {
            Ok(a) => a,
            Err(e) => {
                let r = s.session.reject_unparsed();
                let (reply, rows) = finish(s, &r, Some(e.to_string()));
                return Prepared::Done(Ok(reply), rows);
            }
        };
        if tainted {
            s.session.mark_tainted();
        }
        let proposal = s.session.propose(&action, s.driver.as_mut());
        let Some(card) = proposal.card() else {
            return self.run_now(s, proposal);
        };
        let backend = backend_of(s);
        let frame = json!({
            "type": "card", "kind": "action", "session_id": session_id, "code": card.code.as_str(), "summary": card.summary,
            "expires_in_s": self.0.card_timeout.as_secs(), "dry_run": backend == Backend::DryRun, "backend": backend.as_str(),
            "live": backend == Backend::Live,
        });
        match open_card(s, frame, self.0.card_timeout) {
            None => self.run_now(s, proposal),
            Some((id, rx)) => {
                s.busy = true;
                Prepared::Ask {
                    proposal,
                    id: id.clone(),
                    rx,
                    guard: BusyGuard::new(self.clone(), id),
                }
            }
        }
    }
}

pub(super) enum Prepared {
    Done(Result<Value, HubError>, Vec<ComputerAuditInput>),
    /// A live step that needs no card. It runs outside the lock.
    Exec {
        proposal: Proposal,
        answer: Answer,
        guard: BusyGuard,
    },
    Ask {
        proposal: Proposal,
        id: String,
        rx: oneshot::Receiver<Answer>,
        guard: BusyGuard,
    },
}

impl Prepared {
    pub(super) fn fail(code: &'static str, message: &str) -> Self {
        Self::Done(Err(HubError::new(code, message)), vec![])
    }
}

/// Clears `busy` and the open card when the caller stops waiting (a closed socket, a dropped future). A session that waits
/// for its start answer halts.
pub(super) struct BusyGuard {
    hub: ComputerHub,
    pub(super) card: String,
    armed: bool,
}

impl BusyGuard {
    pub(super) fn new(hub: ComputerHub, card: String) -> Self {
        Self {
            hub,
            card,
            armed: true,
        }
    }

    /// The caller finished by itself and has already cleared the flag under the lock.
    pub(super) fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let mut g = self.hub.lock();
        g.busy = false;
        g.cards.remove(&self.card);
        let row = if g.session.phase() == Phase::AwaitingStart || g.screen.is_some() {
            halt_locked(&mut g, "caller_lost")
        } else {
            None
        };
        drop(g);
        if let Some(row) = row {
            let hub = self.hub.clone();
            if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                runtime.spawn(async move {
                    hub.persist(vec![row]).await;
                });
            }
        }
    }
}
