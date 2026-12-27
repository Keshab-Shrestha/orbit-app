//! The session state machine: Idle -> AwaitingStart -> Active -> Halted or Ended. It holds the caps, the snapshots, the flags
//! and the counters, builds the facts for `policy::decide`, asks the owner through a callback and calls the driver.
//! It reads time only through the injected `Clock`. No async runtime.
use crate::action::Action;
use crate::audit::{AuditLog, AuditRow, clean_app_name};
use crate::driver::{AppInfo, Cancel, Driver, DriverError, Effect, Element, Target, WindowSnapshot};
use crate::progress_guard::{self, ProgressGuard};
use crate::root_guard;
use crate::policy::{self, AppFact, Code, Decision, ElementFact, Facts, Phase, SnapState};
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};

#[path = "session_types.rs"]
mod types;
pub use types::*;
#[path = "session_facts.rs"]
mod facts_impl;
#[path = "session_run.rs"]
mod run_impl;
#[path = "session_fresh.rs"]
mod fresh;
#[path = "batch.rs"]
mod batch;
pub use batch::{BatchResult, BatchSpec, BatchStep, ExpectText, StepReport};

pub const MAX_GOAL_CHARS: usize = 500;
pub const MAX_SCOPE_APPS: usize = 10;
const MINUTE_MS: u64 = 60_000;
pub const DEFAULT_HALT_CHORD: &str = "ctrl+opt+esc";

/// A decided action that waits for the owner's answer. The hash binds the answer to what the owner saw.
#[derive(Debug, Clone)]
pub struct Proposal {
    action: Action,
    decision: Decision,
    resolved: Option<AppInfo>,
    hash: u64,
}

impl Proposal {
    /// Resolved process identity for a host read after the policy decision.
    pub fn resolved_app(&self) -> Option<&AppInfo> { self.resolved.as_ref() }

    pub fn decision(&self) -> &Decision {
        &self.decision
    }

    pub fn action(&self) -> &Action {
        &self.action
    }

    pub fn card(&self) -> Option<Card> {
        match &self.decision {
            Decision::Ask { code, summary, allow_task } => Some(Card { code: *code, summary: summary.clone(), allow_task: *allow_task }),
            _ => None,
        }
    }
}

pub struct Session {
    cfg: Config,
    clock: Box<dyn Clock>,
    phase: Phase,
    id: String,
    goal: String,
    scope: Vec<String>,
    started_ms: u64,
    cancel: Cancel,
    full_access: bool,
    steps_used: u32,
    previous_action: Option<u64>,
    uncertain_write: Option<u64>,
    repeated_actions: u32,
    declines: u32,
    uncertain: bool,
    tainted: bool,
    task_allows: HashSet<String>,
    snapshots: HashMap<u32, WindowSnapshot>,
    target: Option<u32>,
    just_typed_in_search: bool,
    last_refusal: Option<Code>,
    noop_streak: u32,
    guard: ProgressGuard,
    step_no: u32,
    audit: AuditLog,
    step_start_ms: u64,
    driver_ms: Option<u64>,
}

impl Session {
    pub fn new(cfg: Config, clock: Box<dyn Clock>) -> Self {
        Self {
            cfg,
            clock,
            phase: Phase::Idle,
            id: String::new(),
            goal: String::new(),
            scope: Vec::new(),
            started_ms: 0,
            cancel: Cancel::default(),
            full_access: false,
            steps_used: 0,
            previous_action: None,
            uncertain_write: None,
            repeated_actions: 0,
            declines: 0,
            uncertain: false,
            tainted: false,
            task_allows: HashSet::new(),
            snapshots: HashMap::new(),
            target: None,
            just_typed_in_search: false,
            last_refusal: None,
            noop_streak: 0,
            guard: ProgressGuard::default(),
            step_no: 0,
            audit: AuditLog::default(),
            step_start_ms: 0,
            driver_ms: None,
        }
    }

    // ----- lifecycle -----

    /// Idle, Halted or Ended -> AwaitingStart. The caller shows the card. The id comes from the caller (no randomness here).
    pub fn request_start(&mut self, id: &str, goal: &str, scope: &[String]) -> Result<StartCard, SessionError> {
        if !self.cfg.enabled {
            return Err(SessionError::Disabled);
        }
        if matches!(self.phase, Phase::AwaitingStart | Phase::Active) {
            return Err(SessionError::BadPhase);
        }
        let scope: Vec<String> = scope.iter().map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()).collect();
        if scope.is_empty() {
            return Err(SessionError::EmptyScope);
        }
        if scope.len() > MAX_SCOPE_APPS {
            return Err(SessionError::TooManyApps);
        }
        self.reset();
        self.id = id.chars().take(64).collect();
        self.goal = goal.chars().filter(|c| !c.is_control()).take(MAX_GOAL_CHARS).collect();
        self.scope = scope;
        self.phase = Phase::AwaitingStart;
        Ok(StartCard {
            code: Code::SessionStart,
            goal: self.goal.clone(),
            scope: self.scope.clone(),
            max_steps: self.cfg.limits.max_steps,
            max_minutes: self.cfg.limits.max_session_ms / MINUTE_MS,
        })
    }

    /// The owner answers the start card. Only `Allow` opens the session. Anything else returns to Idle.
    pub fn answer_start(&mut self, answer: Answer) -> Phase {
        if self.phase != Phase::AwaitingStart {
            return self.phase;
        }
        if matches!(answer, Answer::Allow | Answer::AllowTask) {
            self.started_ms = self.clock.now_ms();
            self.phase = Phase::Active;
        } else {
            self.phase = Phase::Idle;
        }
        self.phase
    }

    /// The halt chord, the Stop button and a lost indicator all call this. It sets the cancel flag and refuses everything after.
    pub fn halt(&mut self) {
        if matches!(self.phase, Phase::Active | Phase::AwaitingStart) {
            self.phase = Phase::Halted;
        }
        self.cancel.set();
    }

    pub fn end(&mut self) {
        if matches!(self.phase, Phase::Active | Phase::AwaitingStart | Phase::Halted) {
            self.phase = Phase::Ended;
        }
    }

    /// Escalate only: the flag never goes back to false inside a session. Taint revokes every task allow.
    pub fn mark_tainted(&mut self) {
        self.tainted = true;
        self.task_allows.clear();
    }

    /// ADR-055: from now on this session asks nothing (hard denials stay). The hub calls it for a live session of an approved chat.
    pub fn approve_chat(&mut self) {
        self.cfg.chat_approved = true;
    }

    pub fn set_enabled(&mut self, enabled: bool) {
        self.cfg.enabled = enabled;
    }

    /// The chat's runtime mode. It is stored and ignored.
    pub fn set_full_access(&mut self, full_access: bool) {
        self.full_access = full_access;
    }

    /// Rechecked by the async host before a native read and by execution after an owner wait.
    pub fn time_limit_reached(&self) -> bool {
        self.phase == Phase::Active && self.cfg.limits.max_session_ms > 0 && self.clock.now_ms().saturating_sub(self.started_ms) > self.cfg.limits.max_session_ms
    }

    pub fn cancel_handle(&self) -> Cancel {
        self.cancel.clone()
    }

    /// Clear the counters, snapshots and flags of the last session. The audit log, the step number and the config stay.
    fn reset(&mut self) {
        self.phase = Phase::Idle;
        self.cancel = Cancel::default();
        self.steps_used = 0;
        self.previous_action = None;
        self.uncertain_write = None;
        self.repeated_actions = 0;
        self.declines = 0;
        self.uncertain = false;
        self.tainted = false;
        self.task_allows.clear();
        self.snapshots.clear();
        self.target = None;
        self.just_typed_in_search = false;
        self.last_refusal = None;
        self.noop_streak = 0;
        self.guard = ProgressGuard::default();
    }

    // ----- getters -----

    pub fn phase(&self) -> Phase {
        self.phase
    }
    pub fn id(&self) -> &str {
        &self.id
    }
    pub fn goal(&self) -> &str {
        &self.goal
    }
    pub fn instant_action(&self, words: &str) -> Option<Action> {
        if self.phase != Phase::Active || !self.cfg.chat_approved || self.tainted || self.uncertain || self.cancel.is_set() {
            return None;
        }
        crate::reflex::resolve(words, self.open_snapshot()?)
    }

    pub fn window_key(&self) -> Option<String> {
        self.open_snapshot().map(|s| format!("{}:{}:{}", s.app.pid, s.window_id, s.generation))
    }

    pub fn active_bundle_id(&self) -> Option<&str> {
        self.open_snapshot().and_then(|s| s.app.bundle_id.as_deref())
    }
    pub fn audit(&self) -> &AuditLog {
        &self.audit
    }
    pub fn repeated_actions(&self) -> u32 {
        self.repeated_actions
    }

    pub fn steps_used(&self) -> u32 {
        self.steps_used
    }
    pub fn declines(&self) -> u32 {
        self.declines
    }
    pub fn is_uncertain(&self) -> bool {
        self.uncertain
    }
    pub fn is_tainted(&self) -> bool {
        self.tainted
    }
    pub fn halt_chord(&self) -> &str {
        &self.cfg.halt_chord
    }

    // ----- one action -----

    /// Propose, ask through `approve`, execute. The callback runs only for an Ask.
    pub fn step(&mut self, action: &Action, driver: &mut dyn Driver, approve: &mut dyn FnMut(&Card) -> Answer) -> StepResult {
        let proposal = self.propose(action, driver);
        let answer = proposal.card().map_or(Answer::NoAnswer, |c| approve(&c));
        self.execute(proposal, answer, driver)
    }

    /// An action that did not parse. It is logged with a code and never reaches the policy.
    pub fn reject_unparsed(&mut self) -> StepResult {
        self.previous_action = None;
        self.step_no += 1;
        self.begin_timing();
        let result = StepResult::new(Verdict::Denied, Code::BadAction.as_str(), None, false, vec![]);
        self.record("unknown", "-".into(), &result);
        result
    }

    pub fn propose(&mut self, action: &Action, driver: &mut dyn Driver) -> Proposal {
        let resolved = match action {
            Action::Look { app, .. } | Action::Open { app } => driver.resolve_app(app),
            _ => None,
        };
        let facts = self.facts(action, &resolved, driver.generation());
        let mut decision = policy::decide(&facts, action);
        let hash = self.payload_hash(action, &resolved);
        if self.uncertain_write == Some(hash) && !matches!(decision, Decision::Deny { .. }) {
            decision = Decision::Deny { code: Code::DuplicateWrite };
        }
        Proposal { action: action.clone(), decision, resolved, hash }
    }

    pub fn execute(&mut self, p: Proposal, answer: Answer, driver: &mut dyn Driver) -> StepResult {
        self.step_no += 1;
        if self.previous_action.replace(p.hash) == Some(p.hash) {
            self.repeated_actions = self.repeated_actions.saturating_add(1);
        }
        self.begin_timing();
        match p.decision.clone() {
            Decision::Deny { code } => self.refuse(&p, Verdict::Denied, code, code),
            Decision::Allow => self.run(&p, driver, None),
            Decision::Ask { code, allow_task, .. } => match answer {
                Answer::Allow => self.run(&p, driver, Some(code)),
                Answer::AllowTask => {
                    if allow_task && self.cfg.limits.task_allow && !self.tainted && let Some(key) = self.task_key_for(&p) {
                        self.task_allows.insert(key);
                    }
                    self.run(&p, driver, Some(code))
                }
                Answer::Decline => self.refuse(&p, Verdict::OwnerDeclined, Code::Declined, code),
                Answer::NoAnswer => self.refuse(&p, Verdict::NoAnswer, Code::NoAnswer, code),
            },
        }
    }

    fn task_key_for(&self, p: &Proposal) -> Option<String> {
        let bundle = self.open_snapshot()?.app.bundle_id.clone()?;
        policy::task_key(&p.action, &bundle)
    }

    fn app_name(&self, p: &Proposal) -> String {
        let info = p.resolved.as_ref().or_else(|| self.open_snapshot().map(|s| &s.app));
        info.map_or_else(|| "-".into(), |a| clean_app_name(&a.name))
    }

    fn begin_timing(&mut self) {
        self.step_start_ms = self.clock.now_ms();
        self.driver_ms = None;
    }

    fn add_driver_ms(&mut self, from_ms: u64) {
        let spent = self.clock.now_ms().saturating_sub(from_ms);
        self.driver_ms = Some(self.driver_ms.unwrap_or(0) + spent);
    }

    fn timing(&self) -> Timing {
        Timing { driver_ms: self.driver_ms, step_ms: self.clock.now_ms().saturating_sub(self.step_start_ms) }
    }

    fn record(&mut self, kind: &'static str, app: String, r: &StepResult) {
        self.audit.push(AuditRow {
            step: self.step_no,
            kind,
            app,
            verdict: r.verdict.as_str(),
            code: r.code,
            effect: r.effect.map(Effect::as_str),
            driver_ms: r.timing.driver_ms,
            step_ms: Some(r.timing.step_ms),
        });
    }

    /// A refusal. `shown` is the code in the result; `key` is the code that the repeat guard compares.
    fn refuse(&mut self, p: &Proposal, verdict: Verdict, shown: Code, key: Code) -> StepResult {
        let by_owner = matches!(verdict, Verdict::OwnerDeclined | Verdict::NoAnswer);
        if by_owner {
            self.declines += 1;
        }
        // ADR-071: `NO_WINDOW` can be mended at once (the owner opens a window, or the first look of the start came before it).
        let repeatable = !matches!(key, Code::ComputerOff | Code::NoSession | Code::Halted | Code::StepCap | Code::TimeCap | Code::DeclineLimit | Code::RepeatStop | Code::CycleStop | Code::NoWindow);
        let (mut code, mut ended) = (shown, false);
        if repeatable {
            if self.last_refusal == Some(key) {
                (code, ended) = (Code::RepeatStop, true);
            }
            self.last_refusal = Some(key);
        }
        if key == Code::CycleStop && self.guard.strike() {
            (code, ended) = (Code::RepeatStop, true); // ADR-063: the model repeated the cycle 2 more times
        }
        if !ended && matches!(key, Code::StepCap | Code::TimeCap | Code::DeclineLimit) {
            ended = true;
        }
        if !ended && by_owner && self.declines >= self.cfg.limits.max_declines {
            (code, ended) = (Code::DeclineLimit, true);
        }
        if ended && self.phase == Phase::Active {
            self.phase = Phase::Ended;
        }
        let mut result = StepResult::new(verdict, code.as_str(), None, ended, vec![]);
        result.timing = self.timing();
        let app = self.app_name(p);
        self.record(p.action.kind(), app, &result);
        result
    }

    fn allowed(&mut self, p: &Proposal, asked: Option<Code>, effect: Option<Effect>, elements: Vec<Element>) -> StepResult {
        self.last_refusal = None;
        let (verdict, code) = asked.map_or((Verdict::Allowed, "ALLOW"), |c| (Verdict::OwnerAllowed, c.as_str()));
        let mut result = StepResult::new(verdict, code, effect, false, elements);
        result.timing = self.timing();
        let app = self.app_name(p);
        self.record(p.action.kind(), app, &result);
        result
    }

    fn driver_failed(&mut self, p: &Proposal, code: Code) -> StepResult {
        // After a transport failure the old target is dropped: no element number survives.
        self.snapshots.clear();
        self.target = None;
        self.just_typed_in_search = false;
        let mut result = StepResult::new(Verdict::DriverFailed, code.as_str(), None, false, vec![]);
        result.timing = self.timing();
        let app = self.app_name(p);
        self.record(p.action.kind(), app, &result);
        result
    }

}
