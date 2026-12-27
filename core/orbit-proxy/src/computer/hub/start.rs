//! `start` and `start_for_chat`: open a session and ask the owner for the start card.
use super::takeover::unavailable_text;
use super::{
    Backend, BusyGuard, ComputerHub, HubError, MAX_APP_NAME, backend_of, check_chat_id,
    check_session_id, config_of, grant, halt_locked, open_card, send, status_value,
};
use orbit_computer::{
    policy::Phase,
    session::{Answer, Session, SystemClock},
};
use orbit_store::ComputerAuditInput;
use serde_json::{Value, json};

impl ComputerHub {
    pub async fn start(
        &self,
        session_id: &str,
        goal: &str,
        apps: &[String],
    ) -> Result<Value, HubError> {
        self.start_for_chat(None, session_id, goal, apps).await
    }

    /// `chat` is the Orbit chat (thread) that the sidecar credential names. A chat that a halt stopped needs one native dialog. A start with no chat id never does.
    pub async fn planner_resolve(&self, name: &str) -> Result<Value, HubError> {
        self.gate().await?;
        if name.is_empty() || name.chars().count() > MAX_APP_NAME || name.chars().any(char::is_control) {
            return Err(HubError::new("BAD_REQUEST", "invalid application name"));
        }
        let screen = self.lock().screen.clone().ok_or_else(|| HubError::new("HELPER_OFFLINE", "screen helper unavailable"))?;
        let reply = screen.request(json!({"cmd":"resolve","app":name})).await?;
        let app = &reply["app"];
        let bundle = app["bundle_id"].as_str().filter(|b| !b.is_empty() && (b.eq_ignore_ascii_case(name)
            || app["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(name))))
            .ok_or_else(|| HubError::new("APP_NO_IDENTITY", "no unique running application"))?;
        Ok(json!({"ok":true,"cmd":"planner_resolve","bundle":bundle}))
    }

    pub async fn start_for_chat(
        &self,
        chat: Option<&str>,
        session_id: &str,
        goal: &str,
        apps: &[String],
    ) -> Result<Value, HubError> {
        let requested = orbit_store::time::now_ms();
        let settings = self.gate().await?;
        check_session_id(session_id)?;
        if let Some(c) = chat {
            check_chat_id(c)?;
        }
        if apps.iter().any(|a| a.chars().count() > MAX_APP_NAME) {
            return Err(HubError::new("BAD_REQUEST", "an app name is too long"));
        }
        let live = self.build_live_driver().await;
        let is_live = live.is_some();
        let (frame, screen, mut reservation, pre_approved, replaced) = {
            let mut g = self.lock();
            let s = &mut *g;
            if s.mac_plan.is_some() {
                return Err(HubError::new("BUSY", "A Mac workflow has control. Wait for it to finish."));
            }
            if s.busy {
                return Err(HubError::new("BUSY", "another call waits for the owner"));
            }
            // ADR-073: a session that waits for no step is replaced by the new one. That is how the owner does a second task in the same
            // chat, or in a new chat, with no Halt. A session that waits for the owner's start card stays (SESSION_OPEN).
            let mut replaced = Vec::new();
            match s.session.phase() {
                Phase::AwaitingStart => return Err(HubError::new("SESSION_OPEN", "a session is already open")),
                Phase::Active if s.backend == Backend::Live && !s.approvals.same_chat(chat) => {
                    return Err(HubError::new("SESSION_OPEN", "Another chat controls the Mac. Wait for it to finish or ask the owner to halt it."));
                }
                Phase::Active => replaced.extend(halt_locked(s, "superseded")),
                _ => {}
            }
            if is_live && s.approvals.recently_halted(chat) {
                return Err(HubError::new("OWNER_HALTED", "the owner stopped this chat a moment ago"));
            }
            s.session = Session::new(config_of(&settings), Box::new(SystemClock::new()));
            s.backend = match (live.is_some(), s.screen.is_some()) {
                (true, _) => Backend::Live,
                (false, true) => Backend::ReadOnly,
                (false, false) => Backend::DryRun,
            };
            s.driver = live.unwrap_or_else(|| {
                s.screen
                    .as_ref()
                    .map_or_else(|| (self.0.factory)(), |screen| screen.driver())
            });
            s.screen_armed = false;
            s.takeover = "idle";
            s.takeover_code = None;
            s.halt_reason = None;
            s.audited = 0;
            s.owner_goal = false;
            s.shortcuts = None;
            let pre_approved = is_live; // ADR-067: the switch is the consent, also after a halt
            s.approvals.begin_session(chat);
            let card = s
                .session
                .request_start(session_id, goal, apps)
                .map_err(|e| HubError::new("BAD_REQUEST", e.to_string()))?;
            *self.0.live_cancel.lock().unwrap_or_else(|e| e.into_inner()) =
                is_live.then(|| (session_id.to_owned(), s.session.cancel_handle(), false));
            let mut frame = json!({
                "type": "card", "kind": "start", "session_id": session_id, "code": card.code.as_str(), "goal": card.goal, "apps": card.scope,
                "max_steps": card.max_steps, "max_minutes": card.max_minutes, "expires_in_s": self.0.card_timeout.as_secs(), "dry_run": backend_of(s) == Backend::DryRun,
                "read_only": backend_of(s) == Backend::ReadOnly, "backend": backend_of(s).as_str(), "live": backend_of(s) == Backend::Live,
            });
            frame["resume"] = false.into(); // no dialog for a halted chat any more (ADR-067)
            s.busy = true;
            (
                frame,
                s.screen.clone(),
                BusyGuard::new(self.clone(), String::new()),
                pre_approved,
                replaced,
            )
        };
        let superseded = !replaced.is_empty();
        if superseded {
            self.persist(replaced).await; // the halt row of the session that the new one replaced
        }
        if let Some(screen) = &screen {
            if superseded {
                // The old session is armed in the helper until its next tick. The new arm must not meet it.
                let _ = screen.request(json!({"cmd": "disarm"})).await;
            }
            let armed = screen
                .request(
                    json!({"cmd":"arm","session_id":session_id,"halt_chord":settings.halt_chord}),
                )
                .await;
            match armed {
                Ok(reply)
                    if reply["session_id"].as_str() == Some(session_id)
                        && reply["haltReady"] == true
                        && reply["permissions"]["accessibility"] == true
                        && reply["permissions"]["screenRecording"] == true => {}
                result => {
                    let _ = self.halt(Some(session_id), "helper_not_ready").await;
                    return Err(result.err().unwrap_or_else(|| {
                        HubError::new(
                            "HELPER_NOT_READY",
                            "the helper did not register its halt key",
                        )
                    }));
                }
            }
        }
        let (id, rx) = {
            let mut s = self.lock();
            if s.session.phase() != Phase::AwaitingStart {
                return Err(HubError::new("HALTED", "the session was halted"));
            }
            s.screen_armed = screen.is_some();
            match (!pre_approved)
                .then(|| open_card(&mut s, frame, self.0.card_timeout))
                .flatten()
            {
                Some((id, rx)) => (Some(id), Some(rx)),
                None => (None, None),
            }
        };
        let answer = match (&id, rx) {
            _ if pre_approved => Answer::Allow, // ADR-059: the switch is the consent
            (Some(id), Some(rx)) => self.await_answer(id, rx).await,
            _ => Answer::NoAnswer,
        };
        let (mut out, rows) = {
            let mut g = self.lock();
            let s = &mut *g;
            s.busy = false;
            reservation.disarm();
            let phase = s.session.answer_start(answer);
            let started = phase == Phase::Active;
            if started && is_live {
                grant(s, chat);
            }
            let (decision, code) = match (started, answer) {
                (true, _) => ("owner_allowed", "SESSION_START"),
                (false, Answer::Decline) => ("owner_declined", "DECLINED"),
                (false, _) => ("no_answer", "NO_ANSWER"),
            };
            send(
                &s.client,
                json!({"type": "status", "status": status_value(s.last_enabled, s)}),
            );
            let row = ComputerAuditInput {
                session_id: session_id.to_owned(),
                step: 0,
                action_kind: "start".into(),
                app_name: None,
                verdict: decision.into(),
                code: code.into(),
                effect: None,
                driver_ms: None,
                step_ms: None,
            };
            let message = if started && backend_of(s) == Backend::Live {
                "The live session started. The owner must approve risky inputs. Stop if approval is declined. Password fields and system root folders are refused."
            } else if started && s.screen.is_some() {
                "The read-only session started. Mac input is disabled."
            } else if started {
                "The session started. This is a dry run."
            } else {
                "The owner did not allow the session."
            };
            let out = json!({"ok": true, "cmd": "start", "session_id": session_id, "started": started, "decision": decision, "code": code, "dry_run": backend_of(s) == Backend::DryRun, "read_only": backend_of(s) == Backend::ReadOnly, "backend": backend_of(s).as_str(), "live": backend_of(s) == Backend::Live, "chat_approved": pre_approved, "message": message});
            (out, vec![row])
        };
        drop(reservation);
        if out["started"] == true && out["live"] == true {
            // ADR-061: the watch starts after the owner's answer, so a click on the start dialog is never a takeover.
            let (state, code) = self.arm_takeover(session_id, settings.takeover_stop, screen.as_ref()).await;
            out["takeover"] = state.into();
            if state == "unavailable" {
                self.persist(rows).await;
                let _ = self.halt(Some(session_id), "takeover_unavailable").await;
                return Err(HubError::new("TAKEOVER_UNAVAILABLE", unavailable_text(code.as_deref())));
            }
        }
        self.persist(rows).await;
        if out["started"] == true && is_live && let Some(store) = self.store() {
            let id = session_id.to_owned();
            let thread = chat.map(str::to_owned);
            let _ = tokio::task::spawn_blocking(move || store.monitor_start(&id, thread.as_deref(), requested)).await;
        }
        // ADR-071: for one app, the first look comes in the same reply.
        if out["started"] == true && out["live"] == true && let [app] = apps {
            self.start_look(session_id, app, &mut out).await;
            self.learn_from_reply(Some(app), Some(goal), None, &out);
        }
        if out["started"] == true {
            let learned = self.recall_learned_screen(apps).await;
            if !learned.is_empty() {
                out["learned_screen"] = serde_json::to_value(&learned).unwrap_or(Value::Null);
            }
        }
        Ok(out)
    }
}
