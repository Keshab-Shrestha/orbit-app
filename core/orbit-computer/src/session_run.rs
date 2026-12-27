//! Running a decided step: `run`, the pointer target, the look and the act. A second `impl Session` block (see `session_facts.rs`).

use super::*;

impl Session {
    /// Re-verify after the answer, then call the driver. Nothing here retries an input.
    pub(super) fn run(&mut self, p: &Proposal, driver: &mut dyn Driver, asked: Option<Code>) -> StepResult {
        match self.phase {
            Phase::Active => {}
            Phase::Halted => return self.refuse(p, Verdict::Denied, Code::Halted, Code::Halted),
            _ => return self.refuse(p, Verdict::Denied, Code::NoSession, Code::NoSession),
        }
        if self.time_limit_reached() {
            return self.refuse(p, Verdict::Denied, Code::TimeCap, Code::TimeCap);
        }
        if self.cancel.is_set() {
            return self.refuse(p, Verdict::Denied, Code::Halted, Code::Halted);
        }
        if p.action.is_input() && self.uncertain {
            return self.refuse(p, Verdict::Denied, Code::UncertainOutcome, Code::UncertainOutcome);
        }
        let by_target = !matches!(p.action, Action::Look { .. } | Action::Open { .. });
        if by_target && self.open_snapshot().is_some_and(|s| s.generation != driver.generation()) {
            return self.refuse(p, Verdict::Denied, Code::GenerationChanged, Code::GenerationChanged);
        }
        if self.payload_hash(&p.action, &p.resolved) != p.hash {
            return self.refuse(p, Verdict::Denied, Code::PayloadChanged, Code::PayloadChanged);
        }
        match p.action {
            Action::Look { .. } => self.do_look(p, driver, asked),
            // ADR-070: a `point` sends nothing to the Mac. The host moves the pointer overlay. The step is only a recorded, allowed row.
            Action::Point { .. } => self.allowed(p, asked, None, vec![]),
            _ => self.do_act(p, driver, asked),
        }
    }

    /// ADR-070: where the pointer overlay goes for this proposal, if it may go at all. A refused or unanswered action gets none.
    /// The place comes from the `frame` of the element in the open snapshot. No frame means no pointer: Orbit never guesses.
    pub fn pointer_for(&self, p: &Proposal, answer: Answer) -> Option<PointerTarget> {
        let go = match p.decision() {
            Decision::Allow => true,
            Decision::Ask { .. } => matches!(answer, Answer::Allow | Answer::AllowTask),
            Decision::Deny { .. } => false,
        };
        if !go {
            return None;
        }
        let snap = self.open_snapshot()?;
        let (id, kind, label, shape) = match &p.action {
            Action::Click { element } => (Some(*element), "click", None, None),
            Action::Type { element, .. } => (element.or(snap.focused), "type", None, None),
            Action::SetValue { element, .. } => (Some(*element), "type", None, None),
            Action::Scroll { element, .. } => (element.or(snap.focused), "move", None, None),
            Action::Point { element, label, shape } => (Some(*element), "point", label.clone(), shape.clone()),
            Action::Look { .. } | Action::Open { .. } | Action::Key { .. } => return None,
        };
        let frame = snap.frames.get(&id?)?;
        let (x, y) = frame.centre();
        Some(PointerTarget { x, y, w: frame.w, h: frame.h, kind, label, shape })
    }

    pub(super) fn do_look(&mut self, p: &Proposal, driver: &mut dyn Driver, asked: Option<Code>) -> StepResult {
        let Some(app) = p.resolved.clone() else { return self.refuse(p, Verdict::Denied, Code::AppNoIdentity, Code::AppNoIdentity) };
        let t0 = self.clock.now_ms();
        // ADR-074: a look may name a window (a popup that the last look listed). It reads exactly that window.
        let chosen = match &p.action {
            Action::Look { window_id, .. } => *window_id,
            _ => None,
        };
        let looked = match chosen {
            Some(id) => driver.look_exact(&app, id, &self.cancel),
            None => driver.look(&app, &self.cancel),
        };
        self.add_driver_ms(t0);
        match looked {
            Ok(snap) => match self.accept_snapshot(snap, &app) {
                Ok((elements, texts)) => {
                    self.just_typed_in_search = false;
                    self.guard.acknowledge_look();
                    self.uncertain_write = None;
                    let mut r = self.allowed(p, asked, None, elements);
                    r.texts = texts;
                    r.others = self.open_snapshot().map(|s| s.others.clone()).unwrap_or_default();
                    r
                }
                Err(code) => self.refuse(p, Verdict::Denied, code, code),
            },
            // The app has no window that Orbit can read. This is not a stale snapshot: the reply must say so.
            Err(DriverError::NoWindow) => self.refuse(p, Verdict::Denied, Code::NoWindow, Code::NoWindow),
            Err(_) => self.driver_failed(p, Code::StaleSnapshot),
        }
    }

    pub(super) fn do_act(&mut self, p: &Proposal, driver: &mut dyn Driver, asked: Option<Code>) -> StepResult {
        let snap = self.open_snapshot().cloned();
        let target = match (&p.action, &p.resolved, &snap) {
            (Action::Open { .. }, Some(app), _) => Target { app: app.clone(), window_id: None },
            // ADR-059: the app is not running. The driver launches it by name. The hub resolves the identity after the launch.
            (Action::Open { app }, None, _) => Target { app: AppInfo { pid: 0, bundle_id: None, name: app.clone() }, window_id: None },
            (_, _, Some(s)) => Target { app: s.app.clone(), window_id: Some(s.window_id) },
            _ => return self.refuse(p, Verdict::Denied, Code::StaleSnapshot, Code::StaleSnapshot),
        };
        let search_typed = matches!(p.action, Action::Type { .. }) && snap.as_ref().and_then(|s| Self::named_element(s, &p.action)).is_some_and(|e| policy::is_search_field(&e.role, &e.label));
        let label = snap.as_ref().and_then(|s| Self::named_element(s, &p.action)).map(|e| e.label.clone());
        self.steps_used += 1;
        let t0 = self.clock.now_ms();
        self.uncertain_write = matches!(p.action, Action::Type { .. } | Action::SetValue { .. }).then_some(p.hash);
        let done = driver.act(&target, &p.action, &self.cancel);
        self.add_driver_ms(t0);
        match done {
            Err(_) => {
                self.uncertain = true;
                self.driver_failed(p, Code::UncertainOutcome)
            }
            Ok(effect) => {
                if matches!(effect, Effect::Confirmed | Effect::DryRun | Effect::Refused) {
                    self.uncertain_write = None;
                }
                if matches!(effect, Effect::Unverifiable | Effect::SuspectedNoop) {
                    self.uncertain = true;
                }
                self.noop_streak = if matches!(effect, Effect::SuspectedNoop | Effect::Refused) { self.noop_streak + 1 } else { 0 };
                self.just_typed_in_search = search_typed && matches!(effect, Effect::Confirmed | Effect::Partial | Effect::DryRun);
                let stop = self.noop_streak >= 2;
                // ADR-060: one fresh look of the same window goes in the same reply. It never replays the input.
                let fresh = if stop || effect == Effect::Refused || matches!(p.action, Action::Open { .. }) { None } else { self.refresh_after_input(driver) };
                let (elements, texts, refresh) = fresh.unwrap_or_default();
                if !stop {
                    let state = if refresh == Refresh::Done { self.open_snapshot().map(progress_guard::state_hash) } else { None };
                    let (window, kind) = (target.window_id, p.action.kind());
                    self.guard.record(progress_guard::Fingerprint::new(kind, p.action.element(), label.as_deref(), window, effect.as_str(), state));
                }
                let mut result = self.allowed(p, asked, Some(effect), elements);
                result.visible_change = effect == Effect::Unverifiable && refresh == Refresh::Done
                    && matches!(p.action, Action::Click { .. })
                    && snap.as_ref().zip(self.open_snapshot()).is_some_and(|(before, after)| {
                        before.app.pid == after.app.pid && before.app.bundle_id == after.app.bundle_id && before.window_id == after.window_id
                            && before.generation == after.generation
                            && after.texts.iter().any(|line| !line.value.trim().is_empty() && !before.texts.contains(line))
                    });
                result.texts = texts;
                result.refresh = refresh;
                if stop {
                    // The same no-effect twice: stop and tell the owner.
                    result.code = Code::RepeatStop.as_str();
                    result.ended = true;
                    self.phase = Phase::Ended;
                    if let Some(row) = self.audit.last_mut() {
                        row.code = Code::RepeatStop.as_str();
                    }
                }
                result
            }
        }
    }
}
