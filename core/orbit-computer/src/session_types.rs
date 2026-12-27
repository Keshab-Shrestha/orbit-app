//! The plain types of a session: the clocks, the config, the owner's answer, the cards and the step result.
//! They hold no logic of the state machine. `session.rs` re-exports every public item, so `crate::session::X` paths do not change.
use crate::driver::{Effect, Element, OtherWindow, TextRow};
use crate::policy::{Code, Limits};
use std::fmt;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use super::DEFAULT_HALT_CHORD;

pub trait Clock: Send {
    fn now_ms(&self) -> u64;
}

/// A clock that tests and the simulator move by hand. Clones share one time.
#[derive(Clone, Default)]
pub struct ManualClock(Arc<AtomicU64>);

impl ManualClock {
    pub fn advance(&self, ms: u64) {
        self.0.fetch_add(ms, Ordering::SeqCst);
    }
}

impl Clock for ManualClock {
    fn now_ms(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

pub struct SystemClock(Instant);

impl SystemClock {
    pub fn new() -> Self {
        Self(Instant::now())
    }
}

impl Default for SystemClock {
    fn default() -> Self {
        Self::new()
    }
}

impl Clock for SystemClock {
    fn now_ms(&self) -> u64 {
        self.0.elapsed().as_millis() as u64
    }
}

#[derive(Debug, Clone)]
pub struct Config {
    /// The owner's global switch. Off means every action is refused with COMPUTER_OFF.
    pub enabled: bool,
    pub limits: Limits,
    /// Stored only. No hotkey code exists in this crate.
    pub halt_chord: String,
    /// Stage 5 fixture lock (ADR-053): the only bundle ids that may be touched. `None` means no lock.
    pub target_lock: Option<Vec<String>>,
    /// Live input: every input action asks the owner (`LIVE_INPUT`).
    pub confirm_inputs: bool,
    /// ADR-055: the owner approved the chat and the backend is live. The hub sets it with `Session::approve_chat`, never from a command.
    pub chat_approved: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self { enabled: true, limits: Limits::default(), halt_chord: DEFAULT_HALT_CHORD.into(), target_lock: None, confirm_inputs: false, chat_approved: false }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    Allow,
    /// Honoured only when the card offered it (`allow_task`).
    AllowTask,
    Decline,
    /// No answer in time, a lost page, a lost helper or an abort. It counts as a decline.
    NoAnswer,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Card {
    pub code: Code,
    pub summary: String,
    pub allow_task: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartCard {
    pub code: Code,
    pub goal: String,
    pub scope: Vec<String>,
    pub max_steps: u32,
    pub max_minutes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionError {
    Disabled,
    BadPhase,
    EmptyScope,
    TooManyApps,
}

impl fmt::Display for SessionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Disabled => "computer control is off",
            Self::BadPhase => "a session is already open",
            Self::EmptyScope => "the session needs at least one app",
            Self::TooManyApps => "too many apps in the scope",
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Allowed,
    OwnerAllowed,
    OwnerDeclined,
    NoAnswer,
    Denied,
    DriverFailed,
}

impl Verdict {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Allowed => "allowed",
            Self::OwnerAllowed => "owner_allowed",
            Self::OwnerDeclined => "owner_declined",
            Self::NoAnswer => "no_answer",
            Self::Denied => "denied",
            Self::DriverFailed => "driver_failed",
        }
    }
}

/// ADR-060: what happened to the fresh look after an input.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Refresh {
    /// No look was tried (a look action, a refused step, or no snapshot).
    #[default]
    NotTried,
    /// The elements in the result are a fresh look of the window after the input.
    Done,
    /// The look failed or was refused. The reason is a code word. `uncertain` was not cleared by it.
    Failed(&'static str),
}

/// ADR-060: content-free timing of one step in milliseconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Timing {
    /// Time spent in driver calls (the input and the fresh look). None if no driver call ran.
    pub driver_ms: Option<u64>,
    pub step_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepResult {
    pub verdict: Verdict,
    /// A reason code word, or `ALLOW`.
    pub code: &'static str,
    pub effect: Option<Effect>,
    pub ended: bool,
    /// The numbered elements of a successful look, or of the fresh look after an input (ADR-060).
    pub elements: Vec<Element>,
    /// The read-only static text rows of that look (ADR-060).
    pub texts: Vec<TextRow>,
    /// ADR-074: the other on-screen windows of the app that a look found (a popup, a dialog). Empty for every other step.
    pub others: Vec<OtherWindow>,
    pub visible_change: bool,
    pub refresh: Refresh,
    pub timing: Timing,
}

/// ADR-070: a place for the pointer overlay. `x` and `y` are the centre of the element in points (top-left origin of the primary
/// screen). `kind` is `click`, `type`, `move` or `point`. `label` and `shape` are set only for `point`.
#[derive(Debug, Clone, PartialEq)]
pub struct PointerTarget {
    pub x: f64,
    pub y: f64,
    pub w: u32,
    pub h: u32,
    pub kind: &'static str,
    pub label: Option<String>,
    pub shape: Option<String>,
}

impl StepResult {
    pub(super) fn new(verdict: Verdict, code: &'static str, effect: Option<Effect>, ended: bool, elements: Vec<Element>) -> Self {
        Self { verdict, code, effect, ended, elements, texts: Vec::new(), others: Vec::new(), visible_change: false, refresh: Refresh::NotTried, timing: Timing::default() }
    }
}
