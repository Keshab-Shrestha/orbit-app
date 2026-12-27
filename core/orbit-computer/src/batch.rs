//! ADR-060: the checked batch. One or more steps of click, type, key or set_value, run one after the other in one call.
//!
//! The batch is a loop over the normal session path. It is a child module of `session`, so it reaches the private state.
//! - Every step is `propose` (fresh facts from the newest snapshot) and `execute`. The batch pre-approves nothing.
//! - A step that would need the owner (a card) is not run: the batch stops there. No card opens from a batch.
//! - The input is never replayed. Each step gets the fresh look of ADR-060 (`refresh_after_input`).
//! - The batch stops on: a refusal, an ended session, a no-op, a failed fresh look, a failed `expect`, a changed window,
//!   a halt (checked between steps), or a consequential step (it ran, so the model sees the result before it goes on).
use super::{Answer, Refresh, Session, StepResult, Verdict};
use crate::action::{Action, ParseError};
use crate::driver::{Driver, Effect, Element, TextRow};
use crate::policy::{self, Code, Phase};
use serde_json::Value;
use std::collections::HashMap;

const BATCH_YIELD_MS: u64 = 30_000;
const MAX_EXPECT_CHARS: usize = 80;

/// A check after a step: a static text row of the fresh window has this label and this value (letters in any case, spaces trimmed).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExpectText {
    pub label: String,
    pub value: String,
}

/// ADR-072: a step may name its target by label instead of by element number. Orbit finds the element in the window at the moment
/// the step runs (after the earlier steps), so the model can plan several steps at once. The match is exact (letters in any case,
/// spaces trimmed). `role` narrows it (`button` or `AXButton`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LabelTarget {
    pub label: String,
    pub role: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BatchStep {
    pub action: Action,
    pub expect: Option<ExpectText>,
    /// Set when the step names its target by label. The element number inside `action` is then a placeholder.
    pub target: Option<LabelTarget>,
}

const MAX_LABEL_CHARS: usize = 80;
const MAX_ROLE_CHARS: usize = 30;

/// Take `label` and `role` out of a click, type or set_value step. Any other kind keeps them, so `Action::parse` refuses them.
fn take_target(obj: &mut serde_json::Map<String, Value>) -> Result<Option<LabelTarget>, ParseError> {
    let by_label_kind = matches!(obj.get("kind").and_then(Value::as_str), Some("click" | "type" | "set_value"));
    if !by_label_kind || !(obj.contains_key("label") || obj.contains_key("role")) {
        return Ok(None);
    }
    let text = |v: Value, name: &'static str, max: usize| -> Result<String, ParseError> {
        let s = v.as_str().ok_or(ParseError::WrongType(name))?;
        if s.chars().count() > max {
            return Err(ParseError::TooLong(name));
        }
        if s.chars().any(char::is_control) {
            return Err(ParseError::BadChars(name));
        }
        Ok(s.trim().to_owned())
    };
    if obj.get("element").is_some_and(|v| !v.is_null()) {
        return Err(ParseError::BadTarget);
    }
    let label = text(obj.remove("label").ok_or(ParseError::Missing("label"))?, "label", MAX_LABEL_CHARS)?;
    if label.is_empty() {
        return Err(ParseError::Missing("label"));
    }
    let role = obj.remove("role").filter(|v| !v.is_null()).map(|v| text(v, "role", MAX_ROLE_CHARS)).transpose()?.filter(|r| !r.is_empty());
    obj.insert("element".into(), Value::from(0));
    Ok(Some(LabelTarget { label, role }))
}

/// `AXButton` and `button` are the same role word.
fn role_word(role: &str) -> String {
    let r = role.trim().to_lowercase();
    r.strip_prefix("ax").map_or(r.clone(), str::to_owned)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BatchSpec {
    screen_guard: bool,
    replay: bool,
    planner_window: Option<String>,
    pub steps: Vec<BatchStep>,
}

fn expect_field(v: &Value, name: &'static str) -> Result<String, ParseError> {
    let s = v.get(name).ok_or(ParseError::Missing(name))?.as_str().ok_or(ParseError::WrongType(name))?;
    if s.chars().count() > MAX_EXPECT_CHARS {
        return Err(ParseError::TooLong(name));
    }
    if s.chars().any(char::is_control) {
        return Err(ParseError::BadChars(name));
    }
    Ok(s.trim().to_owned())
}

fn parse_expect(v: &Value) -> Result<ExpectText, ParseError> {
    let obj = v.as_object().ok_or(ParseError::WrongType("expect"))?;
    if let Some(extra) = obj.keys().find(|k| !matches!(k.as_str(), "label" | "value")) {
        return Err(ParseError::UnknownField(extra.chars().take(32).collect()));
    }
    Ok(ExpectText { label: expect_field(v, "label")?, value: expect_field(v, "value")? })
}

impl BatchSpec {
    /// `{"kind":"batch","steps":[{"kind":"click","element":3,"expect":{"label":"Result","value":"84"}}, ...]}`.
    /// A step is an action object with an optional `expect`. Every step is parsed by `Action::parse`.
    pub fn parse(value: &Value) -> Result<BatchSpec, ParseError> {
        let obj = value.as_object().ok_or(ParseError::NotObject)?;
        if let Some(extra) = obj.keys().find(|k| !matches!(k.as_str(), "kind" | "steps" | "screen_guard" | "planner_window")) {
            return Err(ParseError::UnknownField(extra.chars().take(32).collect()));
        }
        let rows = obj.get("steps").ok_or(ParseError::Missing("steps"))?.as_array().ok_or(ParseError::WrongType("steps"))?;
        if rows.is_empty() {
            return Err(ParseError::Missing("steps"));
        }
        let steps = rows
            .iter()
            .map(|row| {
                let mut obj = row.as_object().ok_or(ParseError::WrongType("steps"))?.clone();
                let expect = obj.remove("expect").filter(|v| !v.is_null()).map(|v| parse_expect(&v)).transpose()?;
                let target = take_target(&mut obj)?;
                let action = Action::parse(&Value::Object(obj))?;
                if !matches!(action, Action::Click { .. } | Action::Type { .. } | Action::Key { .. } | Action::SetValue { .. }) {
                    return Err(ParseError::BatchKind);
                }
                Ok(BatchStep { action, expect, target })
            })
            .collect::<Result<Vec<_>, ParseError>>()?;
        let screen_guard = match obj.get("screen_guard") {
            None => false,
            Some(Value::Bool(on)) => *on,
            Some(_) => return Err(ParseError::WrongType("screen_guard")),
        };
        let planner_window = obj.get("planner_window").map(|v| v.as_str().map(str::to_owned).ok_or(ParseError::BadTarget)).transpose()?;
        Ok(BatchSpec { steps, screen_guard, replay: false, planner_window })
    }
}

/// The same action with the element that a label step resolved to.
fn with_element(action: Action, id: u32) -> Action {
    match action {
        Action::Click { .. } => Action::Click { element: id },
        Action::Type { text, .. } => Action::Type { element: Some(id), text },
        Action::SetValue { value, .. } => Action::SetValue { element: id, value },
        other => other,
    }
}

/// What happened to one step. No text, no label.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepReport {
    pub kind: &'static str,
    pub decision: &'static str,
    pub code: &'static str,
    pub effect: Option<&'static str>,
    /// None when the step had no `expect`.
    pub expect_ok: Option<bool>,
    pub visible_change: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BatchResult {
    pub reports: Vec<StepReport>,
    /// None when every step ran. Otherwise a reason word: refused, ended, noop, no_fresh_look, expect_failed, window_changed,
    /// halt, consequential, needs_owner.
    pub stopped: Option<&'static str>,
    /// The last executed step (or a denial when no step ran). It has the verdict, the code and the effect of the reply.
    pub last: StepResult,
    /// The final window as the session holds it now.
    pub elements: Vec<Element>,
    pub texts: Vec<TextRow>,
}

/// The window as it was before the batch. Later steps may name only elements that still look the same.
struct Baseline {
    window_id: u32,
    pid: u32,
    elements: HashMap<u32, (String, String)>,
}

fn norm(s: &str) -> String {
    s.trim().to_lowercase()
}

impl Session {
    fn baseline(&self) -> Option<Baseline> {
        let s = self.open_snapshot()?;
        Some(Baseline { window_id: s.window_id, pid: s.app.pid, elements: s.elements.iter().map(|e| (e.id, (e.role.clone(), e.label.clone()))).collect() })
    }

    /// The window is the one the batch began with, and the element that the step names looks as it did.
    fn window_unchanged(&self, base: &Baseline, action: &Action) -> bool {
        let Some(s) = self.open_snapshot() else { return false };
        if s.window_id != base.window_id || s.app.pid != base.pid {
            return false;
        }
        action.element().is_none_or(|id| {
            let now = s.elements.iter().find(|e| e.id == id).map(|e| (&e.role, &e.label));
            match (base.elements.get(&id), now) {
                (Some((br, bl)), Some((r, l))) => br == r && bl == l,
                // The model never saw this number. The policy refuses it, unless the window grew a new element with that number.
                (None, now) => now.is_none(),
                (Some(_), None) => false,
            }
        })
    }

    /// ADR-072: the window is still the one the batch began with (the same process and window). Label steps check only this: they
    /// find their element in the fresh window, so the element numbers of the first look do not matter.
    fn window_same(&self, base: &Baseline) -> bool {
        self.open_snapshot().is_some_and(|s| s.window_id == base.window_id && s.app.pid == base.pid)
    }

    /// ADR-072: the one element of the newest window that has this label (and role). `Err` is the stop word: `no_match` when there is
    /// none, `ambiguous` when there are several. Orbit never picks between several.
    fn resolve_label(&self, target: &LabelTarget) -> Result<u32, &'static str> {
        let snap = self.open_snapshot().ok_or("no_match")?;
        let want = norm(&target.label);
        let role = target.role.as_deref().map(role_word);
        let mut hits = snap.elements.iter().filter(|e| norm(&e.label) == want && role.as_ref().is_none_or(|r| role_word(&e.role) == *r));
        match (hits.next(), hits.next()) {
            (Some(e), None) => Ok(e.id),
            (Some(_), Some(_)) => Err("ambiguous"),
            (None, _) => Err("no_match"),
        }
    }

    fn text_matches(&self, e: &ExpectText) -> bool {
        self.open_snapshot().is_some_and(|s| s.texts.iter().any(|t| norm(&t.label) == norm(&e.label) && norm(&t.value) == norm(&e.value)))
    }

    /// A delete, pay or send label, a risky key, a paste or a line break. Allowed in an approved chat, but the batch stops after it.
    fn is_consequential(&self, action: &Action, driver: &dyn Driver) -> bool {
        let f = self.facts(action, &None, driver.generation());
        let delete = matches!(action, Action::Click { .. } | Action::SetValue { .. }) && f.element.as_ref().is_some_and(|e| policy::delete_label(&e.role, &e.label));
        delete
            || policy::evaluate(&f, action).is_ok_and(|asks| {
                asks.iter().any(|c| {
                    matches!(c, Code::RiskyLabel | Code::UnnamedControl | Code::MixedScriptLabel | Code::RiskyKey | Code::KeyPaste | Code::KeyUnknownChord | Code::MultilineText)
                })
            })
    }

    pub fn prepare_replay(&self, spec: &mut BatchSpec) -> bool {
        if spec.steps.len() < 2
            || self.audit().rows().first().is_none_or(|row| row.kind != "look")
            || self.phase != Phase::Active
            || self.cancel.is_set()
            || !self.cfg.chat_approved
            || self.tainted
            || self.uncertain
            || !self.open_snapshot().is_some_and(|snap| snap.safe_for_shortcuts())
            || self.steps_used != 0
            || self.audit().rows().len() != 1
        {
            return false;
        }
        for step in &spec.steps {
            let Some(target) = &step.target else { return false };
            if !matches!(step.action, Action::Click { .. })
                || self.resolve_label(target).is_err()
                || self.resolve_label(&LabelTarget { label: target.label.clone(), role: None }).is_err()
            {
                return false;
            }
        }
        spec.replay = true;
        true
    }

    /// Run the steps. See the module text for the rules.
    pub fn run_batch(&mut self, spec: &BatchSpec, driver: &mut dyn Driver) -> BatchResult {
        let started = self.clock.now_ms();
        let base = self.baseline();
        let (mut reports, mut last, mut stopped) = (Vec::new(), None, None);
        for (i, step) in spec.steps.iter().enumerate() {
            if self.cancel.is_set() || self.phase != Phase::Active {
                stopped = Some("halt");
                break;
            }
            if spec.screen_guard && i == 8 {
                stopped = Some("yield");
                break;
            }
            let elapsed = self.clock.now_ms().saturating_sub(started);
            if i > 0 && (elapsed >= BATCH_YIELD_MS || elapsed.saturating_add(elapsed / i as u64) > 2_400) {
                stopped = Some("yield");
                break;
            }
            // ADR-072: a label step finds its element in the fresh window. A step with no snapshot goes on as it is: `propose` refuses it.
            let mut action = step.action.clone();
            if let Some(target) = &step.target {
                if i > 0 && base.as_ref().is_some_and(|b| !self.window_same(b)) {
                    stopped = Some("window_changed");
                    break;
                }
                if spec.replay && (!self.open_snapshot().is_some_and(|snap| snap.safe_for_shortcuts())
                    || self.resolve_label(&LabelTarget { label: target.label.clone(), role: None }).is_err()) {
                    stopped = Some("window_changed");
                    break;
                }
                if self.open_snapshot().is_some() {
                    match self.resolve_label(target) {
                        Ok(id) => action = with_element(action, id),
                        Err(why) => {
                            stopped = Some(why);
                            break;
                        }
                    }
                }
            } else if i > 0 && base.as_ref().is_some_and(|b| !self.window_unchanged(b, &action)) {
                stopped = Some("window_changed");
                break;
            }
            if let Some(key) = &spec.planner_window {
                if !self.open_snapshot().is_some_and(|s| s.safe_for_shortcuts()) {
                    stopped = Some("incomplete_window");
                    break;
                }
                if self.window_key().as_ref() != Some(key) {
                    stopped = Some("window_changed");
                    break;
                }
                let valid = !self.is_tainted()
                    && self.cfg.chat_approved && self.scope.len() == 1
                    && self.active_bundle_id().is_some_and(|id| id.eq_ignore_ascii_case(&self.scope[0]))
                    && step.expect.as_ref().is_none_or(|e| self.open_snapshot().is_some_and(|s|
                        s.texts.len() < crate::cua_text::MAX_TEXT_ROWS && !s.texts.iter().any(|t| norm(&t.value) == norm(&e.value))))
                    && matches!(action, Action::Click { .. })
                    && step.target.as_ref().is_some_and(|t| self.open_snapshot().is_some_and(|s| {
                        s.elements.iter().any(|e| Some(e.id) == action.element()
                            && e.label == t.label && role_word(&e.role) == "button")
                    }));
                if !valid || self.is_consequential(&action, driver) {
                    stopped = Some("needs_owner");
                    break;
                }
            }
            let proposal = self.propose(&action, driver);
            if proposal.card().is_some() {
                stopped = Some("needs_owner");
                break;
            }
            let consequential = self.is_consequential(&action, driver);
            let r = self.execute(proposal, Answer::NoAnswer, driver);
            let expect_ok = step.expect.as_ref().map(|e| r.refresh == Refresh::Done && self.text_matches(e));
            reports.push(StepReport { kind: action.kind(), decision: r.verdict.as_str(), code: r.code, effect: r.effect.map(Effect::as_str), visible_change: r.visible_change, expect_ok });
            let ran = matches!(r.verdict, Verdict::Allowed | Verdict::OwnerAllowed);
            stopped = if !ran {
                Some(if r.ended { "ended" } else { "refused" })
            } else if r.ended {
                Some("ended")
            } else if matches!(r.effect, Some(Effect::SuspectedNoop | Effect::Refused)) {
                Some("noop")
            } else if r.refresh != Refresh::Done {
                Some("no_fresh_look")
            } else if (spec.planner_window.is_some()
                && !matches!(r.effect, Some(Effect::Confirmed | Effect::Unverifiable)))
                || (spec.replay && r.effect != Some(Effect::Confirmed))
            {
                Some("unverified")
            } else if expect_ok == Some(false) {
                Some("expect_failed")
            } else if consequential && i + 1 < spec.steps.len() {
                Some("consequential")
            } else {
                None
            };
            last = Some(r);
            if stopped.is_some() {
                break;
            }
        }
        let last = last.unwrap_or_else(|| {
            let code = if stopped == Some("needs_owner") { "NEEDS_OWNER" } else { Code::Halted.as_str() };
            StepResult::new(Verdict::Denied, code, None, false, vec![])
        });
        let (elements, texts) = self.open_snapshot().map_or((vec![], vec![]), |s| (s.elements.clone(), s.texts.clone()));
        BatchResult { reports, stopped, last, elements, texts }
    }
}
