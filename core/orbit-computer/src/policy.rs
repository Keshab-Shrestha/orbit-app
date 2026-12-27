//! The pure policy (ADR-036). `decide(facts, action)` reads plain facts and answers Allow, Ask or Deny with a reason code.
//! It does no I/O, reads no clock and never trusts text from a model. The same inputs give the same answer.
//!
//! Order: the first DENY wins. If no DENY applies, an ASK applies. The facts flag `full_access` is ignored on purpose.
use crate::action::Action;
use serde::Serialize;
use std::collections::BTreeSet;

#[path = "policy_labels.rs"]
mod labels;
pub use labels::*;
#[path = "policy_keys.rs"]
mod keys;
pub use keys::*;

/// ADR-058: the owner wants no tight text limit. One typed or set text may hold up to 200 000 characters. The parse bound of
/// `action::MAX_PARSE_TEXT_CHARS` (1 000 000) only protects memory.
pub const MAX_TEXT_CHARS: usize = 200_000;
pub const CARD_TEXT_CHARS: usize = 120;
/// Config default for the per-task allow. Nothing in this crate sets it to true outside tests.
pub const TASK_ALLOW_DEFAULT: bool = false;

macro_rules! codes {
    ($($variant:ident => $word:literal),+ $(,)?) => {
        /// A reason code. The words are stable: logs, tests and the simulator print them.
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
        pub enum Code { $(#[serde(rename = $word)] $variant),+ }
        impl Code {
            pub const ALL: &'static [Code] = &[$(Code::$variant),+];
            pub fn as_str(self) -> &'static str { match self { $(Self::$variant => $word),+ } }
        }
    };
}

codes!(
    // session and caps
    ComputerOff => "COMPUTER_OFF", NoSession => "NO_SESSION", SessionStart => "SESSION_START", Halted => "HALTED",
    StepCap => "STEP_CAP", TimeCap => "TIME_CAP", DeclineLimit => "DECLINE_LIMIT", RepeatStop => "REPEAT_STOP", DuplicateWrite => "DUPLICATE_WRITE",
    CycleStop => "CYCLE_STOP",
    // apps
    AppNoIdentity => "APP_NO_IDENTITY", AppBlocked => "APP_BLOCKED", AppNotInScope => "APP_NOT_IN_SCOPE", BrowserDenied => "BROWSER_DENIED",
    TargetLocked => "TARGET_LOCKED", LiveInput => "LIVE_INPUT", RootDir => "ROOT_DIR",
    // elements and fields
    StaleSnapshot => "STALE_SNAPSHOT", NoWindow => "NO_WINDOW", OwnerChanged => "OWNER_CHANGED", SecretField => "SECRET_FIELD", RiskyLabel => "RISKY_LABEL",
    UnnamedControl => "UNNAMED_CONTROL", MixedScriptLabel => "MIXED_SCRIPT_LABEL", DeleteRefused => "DELETE_REFUSED",
    // keys and text
    KeyDeleteChord => "KEY_DELETE_CHORD", KeySessionEnd => "KEY_SESSION_END", KeyLauncher => "KEY_LAUNCHER", RiskyKey => "RISKY_KEY",
    KeyPaste => "KEY_PASTE", KeyUnknownChord => "KEY_UNKNOWN_CHORD", SecretFocus => "SECRET_FOCUS", MultilineText => "MULTILINE_TEXT",
    TextTooLong => "TEXT_TOO_LONG", TextControlChars => "TEXT_CONTROL_CHARS", TextLooksSecret => "TEXT_LOOKS_SECRET",
    TypedText => "TYPED_TEXT", TaintedInput => "TAINTED_INPUT",
    // uncertainty, answers, binding
    UncertainOutcome => "UNCERTAIN_OUTCOME", GenerationChanged => "GENERATION_CHANGED", PayloadChanged => "PAYLOAD_CHANGED",
    Declined => "DECLINED", NoAnswer => "NO_ANSWER", BadAction => "BAD_ACTION",
);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Phase {
    Idle,
    AwaitingStart,
    Active,
    Halted,
    Ended,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Allow,
    /// `summary` is for the owner's card only. Audit rows never hold it. `allow_task` is true only when the config allows it.
    Ask { code: Code, summary: String, allow_task: bool },
    Deny { code: Code },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// Input steps for one session. 0 means no limit (ADR-058).
    pub max_steps: u32,
    /// Session time in milliseconds. 0 means no limit (ADR-058).
    pub max_session_ms: u64,
    /// Owner declines of a start or dry-run card before the session ends. An owner action, not a cap on the agent.
    pub max_declines: u32,
    pub task_allow: bool,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_steps: 0,
            max_session_ms: 0,
            max_declines: 3,
            task_allow: TASK_ALLOW_DEFAULT,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppFact {
    pub bundle_id: Option<String>,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ElementFact {
    pub role: String,
    pub label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnapState {
    None,
    GenerationChanged,
    Fresh,
}

#[derive(Debug, Clone)]
pub struct Facts {
    pub computer_enabled: bool,
    /// The runtime mode of the chat. Ignored: computer tools ask in every mode.
    pub full_access: bool,
    pub phase: Phase,
    pub limits: Limits,
    pub steps_used: u32,
    pub elapsed_ms: u64,
    pub declines: u32,
    pub uncertain: bool,
    pub tainted: bool,
    /// Lowercase bundle ids that this session may touch.
    pub scope: Vec<String>,
    /// The app that the action targets (resolved for look and open, the target window's owner otherwise).
    pub app: Option<AppFact>,
    pub snapshot: SnapState,
    /// The element that the action names (or the focused one for typing without a name). None if there is none.
    pub element: Option<ElementFact>,
    /// The action names an element that the last look does not hold.
    pub element_missing: bool,
    pub focused_secret: bool,
    pub just_typed_in_search: bool,
    /// An earlier owner answer allowed this app and chord for the task. Honoured only if `limits.task_allow` and not tainted.
    pub task_allowed: bool,
    /// Stage 5 fixture lock (ADR-053). While set, every app whose bundle id is not in the list is denied with `TARGET_LOCKED`
    /// before any ask. Lowercase bundle ids. `None` means no lock.
    pub target_lock: Option<Vec<String>>,
    /// Live input: every input action asks the owner, even when no other rule asks (`LIVE_INPUT`). Never covered by a task allow.
    pub confirm_inputs: bool,
    /// ADR-055: the owner approved this chat and the backend is live. Every ask is skipped, a delete label runs, a browser or a
    /// relaxed-list app is allowed. Hard denials stay (root directory, secure field, secret text, hard-blocked app, session caps).
    pub chat_approved: bool,
    /// ADR-055: the window of the open snapshot is a root directory target (`root_guard`).
    pub root_dir: bool,
    /// ADR-063: the repeating-cycle guard is in force. The next input is refused with `CYCLE_STOP`. A look is still allowed.
    pub cycle_stop: bool,
}

impl Default for Facts {
    fn default() -> Self {
        Self {
            computer_enabled: true,
            full_access: false,
            phase: Phase::Active,
            limits: Limits::default(),
            steps_used: 0,
            elapsed_ms: 0,
            declines: 0,
            uncertain: false,
            tainted: false,
            scope: Vec::new(),
            app: None,
            snapshot: SnapState::Fresh,
            element: None,
            element_missing: false,
            focused_secret: false,
            just_typed_in_search: false,
            task_allowed: false,
            target_lock: None,
            confirm_inputs: false,
            chat_approved: false,
            root_dir: false,
            cycle_stop: false,
        }
    }
}

// ---------- tables ----------

// ---------- decide ----------

fn session_deny(f: &Facts, a: &Action) -> Option<Code> {
    if !f.computer_enabled {
        return Some(Code::ComputerOff);
    }
    match f.phase {
        Phase::Active => {}
        Phase::Halted => return Some(Code::Halted),
        Phase::Idle | Phase::AwaitingStart | Phase::Ended => return Some(Code::NoSession),
    }
    if a.is_input() && f.limits.max_steps > 0 && f.steps_used >= f.limits.max_steps {
        return Some(Code::StepCap);
    }
    if f.limits.max_session_ms > 0 && f.elapsed_ms > f.limits.max_session_ms {
        return Some(Code::TimeCap);
    }
    if a.is_input() && f.cycle_stop {
        return Some(Code::CycleStop);
    }
    (f.declines >= f.limits.max_declines).then_some(Code::DeclineLimit)
}

fn app_deny(f: &Facts, a: &Action) -> Option<Code> {
    let Some(app) = &f.app else {
        return match a {
            // ADR-059: an app that is not running has no identity yet. A live, approved chat may launch it if the name is not hard-blocked.
            Action::Open { app } if f.chat_approved => crate::cua_launch::open_target_blocked(app).then_some(Code::AppBlocked),
            Action::Look { .. } | Action::Open { .. } => Some(Code::AppNoIdentity),
            _ => None,
        };
    };
    let Some(bundle) = app.bundle_id.as_deref().filter(|b| !b.trim().is_empty()) else { return Some(Code::AppNoIdentity) };
    if is_blocked_bundle(bundle) || (is_relaxed_blocked_bundle(bundle) && !f.chat_approved) {
        return Some(Code::AppBlocked);
    }
    if is_browser_bundle(bundle) && !f.chat_approved {
        return Some(Code::BrowserDenied);
    }
    let locked = f.target_lock.as_ref().is_some_and(|lock| !lock.iter().any(|b| b.eq_ignore_ascii_case(bundle.trim())));
    locked.then_some(Code::TargetLocked)
}

fn snapshot_deny(f: &Facts, a: &Action) -> Option<Code> {
    if f.uncertain && a.is_input() {
        return Some(Code::UncertainOutcome);
    }
    if matches!(a, Action::Look { .. } | Action::Open { .. }) {
        return None;
    }
    match f.snapshot {
        SnapState::None => Some(Code::StaleSnapshot),
        SnapState::GenerationChanged => Some(Code::GenerationChanged),
        SnapState::Fresh => f.element_missing.then_some(Code::StaleSnapshot),
    }
}

/// Typed text: refusals first (deny), then asks. `asks` collects in priority order.
fn text_rules(f: &Facts, text: &str, asks: &mut Vec<Code>) -> Option<Code> {
    if text.chars().count() > MAX_TEXT_CHARS {
        return Some(Code::TextTooLong);
    }
    if has_bad_control(text) {
        return Some(Code::TextControlChars);
    }
    if looks_secret(text) {
        return Some(Code::TextLooksSecret);
    }
    if crate::root_guard::typed_text_is_root_command(text) {
        return Some(Code::RootDir);
    }
    if text.contains(['\n', '\r']) {
        asks.push(Code::MultilineText);
    }
    asks.push(if f.tainted { Code::TaintedInput } else { Code::TypedText });
    None
}

/// All asks for the action, in priority order. `Err` is the first deny.
pub(crate) fn evaluate(f: &Facts, a: &Action) -> Result<Vec<Code>, Code> {
    if let Some(c) = session_deny(f, a) {
        return Err(c);
    }
    if let Some(c) = app_deny(f, a) {
        return Err(c);
    }
    if f.root_dir && !matches!(a, Action::Look { .. } | Action::Open { .. }) {
        return Err(Code::RootDir);
    }
    let mut asks = Vec::new();
    if let Some(bundle) = f.app.as_ref().and_then(|x| x.bundle_id.as_deref())
        && !f.scope.iter().any(|s| s.eq_ignore_ascii_case(bundle.trim()))
    {
        asks.push(Code::AppNotInScope);
    }
    if let Some(c) = snapshot_deny(f, a) {
        return Err(c);
    }
    let el = f.element.as_ref();
    if let (Action::Click { .. } | Action::SetValue { .. }, Some(e)) = (a, el) {
        if delete_label(&e.role, &e.label) {
            if !f.chat_approved { return Err(Code::DeleteRefused); }
            asks.push(Code::RiskyLabel);
        }
        asks.extend(label_ask(&e.role, &e.label));
    }
    match a {
        Action::Type { text, .. } | Action::SetValue { value: text, .. } => {
            if el.is_some_and(|e| is_secret_field(&e.role, &e.label)) {
                return Err(Code::SecretField);
            }
            // ADR-060: no named element and no focused one is known, but the window has a secret field: refuse.
            if matches!(a, Action::Type { element: None, .. }) && f.focused_secret {
                return Err(Code::SecretFocus);
            }
            if let Some(c) = text_rules(f, text, &mut asks) {
                return Err(c);
            }
        }
        Action::Key { keys } => match key_rule(f, &Chord::parse(keys)) {
            KeyRule::Deny(c) => return Err(c),
            KeyRule::Ask(c) => asks.push(c),
            KeyRule::Free => {}
        },
        _ => {}
    }
    Ok(asks)
}

/// Codes that a per-task allow may cover, and only for the same app and chord (or the same app for line breaks).
fn task_eligible(code: Code) -> bool {
    matches!(code, Code::RiskyKey | Code::MultilineText)
}

/// An ask set that a task allow can cover: at least one eligible code, and nothing else but plain typed-text confirmation.
fn task_coverable(asks: &[Code]) -> bool {
    asks.iter().any(|c| task_eligible(*c)) && asks.iter().all(|c| task_eligible(*c) || *c == Code::TypedText)
}

/// The key that a task allow is stored under: app and chord, or app and line-break text.
pub fn task_key(a: &Action, bundle: &str) -> Option<String> {
    let b = bundle.to_lowercase();
    match a {
        Action::Key { keys } => Some(format!("{b}|{}", Chord::parse(keys).name())),
        Action::Type { text, .. } | Action::SetValue { value: text, .. } if text.contains(['\n', '\r']) => Some(format!("{b}|linebreak")),
        _ => None,
    }
}

pub fn decide(f: &Facts, a: &Action) -> Decision {
    let mut asks = match evaluate(f, a) {
        Err(code) => return Decision::Deny { code },
        Ok(asks) => asks,
    };
    // `full_access` is read here on purpose and changes nothing.
    let _ignored = f.full_access;
    if f.chat_approved {
        if a.is_input() && let Some(&code) = asks.iter().find(|code| matches!(code,
            Code::RiskyLabel | Code::RiskyKey | Code::KeyPaste | Code::KeyUnknownChord |
            Code::MixedScriptLabel | Code::TaintedInput | Code::MultilineText
        )) {
            return Decision::Ask { code, summary: summarize(f, a), allow_task: false };
        }
        return Decision::Allow;
    }
    if f.confirm_inputs && a.is_input() {
        asks.push(Code::LiveInput);
    }
    if asks.is_empty() {
        return Decision::Allow;
    }
    // A per-task allow covers only eligible asks, only when the config allows it, and never after taint.
    let task_ok = f.limits.task_allow && !f.tainted && task_coverable(&asks);
    if task_ok && f.task_allowed {
        return Decision::Allow;
    }
    Decision::Ask { code: asks[0], summary: summarize(f, a), allow_task: task_ok }
}

fn preview(text: &str) -> String {
    truncate(&text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect::<String>(), CARD_TEXT_CHARS)
}

/// The words on the owner's card. It is the only place that holds typed text. Audit rows never take it.
pub fn summarize(f: &Facts, a: &Action) -> String {
    let app = f.app.as_ref().map_or("an app", |x| x.name.as_str());
    let el = f
        .element
        .as_ref()
        .map(|e| format!("{} \"{}\"", e.role.trim_start_matches("AX"), truncate(&normalize_label(&e.label), 40)))
        .unwrap_or_else(|| "the focused field".into());
    match a {
        Action::Look { .. } => format!("Look at {app}"),
        Action::Open { .. } => format!("Open {app}"),
        Action::Click { .. } => format!("Click {el} in {app}"),
        Action::Type { text, .. } => format!("Type {} characters in {app}: \"{}\"", text.chars().count(), preview(text)),
        Action::SetValue { value, .. } => format!("Set {el} in {app} to \"{}\" ({} characters)", preview(value), value.chars().count()),
        Action::Key { keys } => format!("Press {} in {app}", Chord::parse(keys).name()),
        Action::Scroll { dy, .. } => format!("Scroll {dy} in {app}"),
        Action::Point { .. } => format!("Point at {el} in {app}"),
    }
}
