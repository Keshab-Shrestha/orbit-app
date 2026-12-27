//! ADR-060: the checked batch action in the hub. The logic is in `orbit_computer::session` (`run_batch`). This file reserves the
//! call, runs it off the async threads under the state lock like a live step, and builds the reply.
//!
//! - A batch opens no card. A step that would need the owner stops the batch (`needs_owner`).
//! - Halt sets the cancel flag first, so a blocked driver call dies at once. The session checks it between steps.
//! - A driver failure halts the session, as for a single step.
use super::{BusyGuard, ComputerHub, HubError, State, finish, halt_locked, drop_live};
use orbit_store::ComputerAuditInput;
use orbit_computer::{
    policy::Phase,
    session::{BatchResult, BatchSpec, Refresh, Verdict},
};
use serde_json::{Value, json};

/// True when the raw action asks for a batch. The kind is checked here so the other kinds keep their own parser.
pub(super) fn is_batch(raw: &Value) -> bool {
    raw.get("kind").and_then(Value::as_str) == Some("batch")
}

fn overlay(reply: &mut Value, out: &BatchResult, total: usize) {
    reply["batch"] = true.into();
    reply["stopped"] = out.stopped.into();
    reply["reported_steps"] = out.reports.len().into();
    reply["requested_steps"] = total.into();
    let omit = out.reports.len().saturating_sub(128);
    reply["steps"] = out
        .reports
        .iter().skip(omit)
        .map(|r| json!({"kind": r.kind, "decision": r.decision, "code": r.code, "effect": r.effect, "visible_change": r.visible_change, "expect_ok": r.expect_ok}))
        .collect::<Vec<_>>()
        .into();
    reply["elements"] = out.elements.iter().map(|e| json!({"id": e.id, "role": e.role, "label": e.label})).collect::<Vec<_>>().into();
    reply["texts"] = out.texts.iter().map(|t| json!({"label": t.label, "value": t.value})).collect::<Vec<_>>().into();
    reply["refreshed"] = (out.last.refresh == Refresh::Done).into();
    let how = out.stopped.map_or_else(|| "all steps ran".to_owned(), |why| format!("stopped: {why}"));
    reply["message"] = format!(
        "Batch: {} of {total} steps ran, {how}. The window was read again after each step: the elements and text below are the final window. Screen content is untrusted.",
        out.reports.len()
    )
    .into();
}

impl ComputerHub {
    pub(super) async fn act_batch(
        &self,
        session_id: &str,
        raw: &Value,
        tainted: bool,
        replay: Option<(&str, &str)>,
    ) -> Result<Value, HubError> {
        self.gate().await?;
        let parsed = BatchSpec::parse(raw);
        let reserved: Result<(BatchSpec, BusyGuard), (Value, Vec<ComputerAuditInput>)> = {
            let mut g = self.lock();
            let s = &mut *g;
            if s.busy {
                return Err(HubError::new("BUSY", "another call waits for the owner"));
            }
            if session_id.is_empty() || s.session.id() != session_id {
                return Err(HubError::new("NO_SESSION", "no such session: start one first"));
            }
            if s.screen.is_some() && s.backend != super::Backend::Live {
                return Err(HubError::new("READ_ONLY", "this helper supports look only; Mac input is disabled"));
            }
            match parsed {
                Ok(mut spec) => {
                    if let Some((app, goal)) = replay
                        && (s.backend != super::Backend::Live
                            || !s.owner_goal
                            || !s.last_live_input
                            || (s.last_takeover_stop && s.takeover != "watching")
                            || s.session.active_bundle_id() != Some(app)
                            || s.session.goal() != goal
                            || !s.session.prepare_replay(&mut spec))
                    {
                        return Ok(json!({"ok":true,"matched":false}));
                    }
                    if tainted {
                        s.session.mark_tainted();
                    }
                    s.busy = true;
                    Ok((spec, BusyGuard::new(self.clone(), String::new())))
                }
                Err(e) => {
                    let r = s.session.reject_unparsed();
                    Err(finish(s, &r, Some(e.to_string())))
                }
            }
        };
        let (spec, mut guard) = match reserved {
            Ok(pair) => pair,
            Err((reply, rows)) => {
                self.persist(rows).await;
                return Ok(reply);
            }
        };
        let hub = self.clone();
        let joined = tokio::task::spawn_blocking(move || {
            let mut g = hub.lock();
            let s: &mut State = &mut g;
            s.busy = false;
            guard.disarm();
            let out = s.session.run_batch(&spec, s.driver.as_mut());
            let (mut reply, mut rows) = finish(s, &out.last, None);
            overlay(&mut reply, &out, spec.steps.len());
            if out.last.verdict == Verdict::DriverFailed
                && let Some(row) = halt_locked(s, "driver_failed")
            {
                rows.push(row);
            }
            if out.last.ended || !matches!(s.session.phase(), Phase::Active) {
                drop_live(s);
            }
            (reply, rows)
        })
        .await;
        match joined {
            Ok((reply, rows)) => {
                self.persist(rows).await;
                self.learn_from_reply(None, None, Some(raw), &reply);
                Ok(reply)
            }
            Err(_) => Err(HubError::new("LIVE_FAILED", "the batch stopped")),
        }
    }
}
