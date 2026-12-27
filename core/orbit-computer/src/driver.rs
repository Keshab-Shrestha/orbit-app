//! The driver seam. A driver reads windows and acts on them. This stage has two: `FakeDriver` (scripted from JSON) and `DryRun`
//! (records, posts nothing). Neither can post input to the Mac. A real driver is a later stage.
use crate::action::Action;
use serde::Deserialize;
use serde_json::Value;
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppInfo {
    pub bundle_id: Option<String>,
    pub name: String,
    pub pid: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Element {
    pub id: u32,
    pub role: String,
    pub label: String,
}

/// ADR-070: the place of an element on the screen, in whole points. The origin is the top-left of the primary screen (the driver `frame`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Frame {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

impl Frame {
    /// The centre of the frame, in points.
    pub fn centre(self) -> (f64, f64) {
        (f64::from(self.x) + f64::from(self.w) / 2.0, f64::from(self.y) + f64::from(self.h) / 2.0)
    }
}

/// ADR-074: another window of the same app that is on screen (a popup, a permission bubble, a dialog). The look names it so the
/// agent can read it with `look {app, window_id}`. Sizes are in whole points. No title and no text: only the owner of the window
/// is read, and only when the agent asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OtherWindow {
    pub id: u32,
    pub w: u32,
    pub h: u32,
    pub layer: i32,
}

/// One read-only text line of a window (ADR-060): static text that has no element number. It is never a click target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextRow {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowSnapshot {
    pub complete: bool,
    /// The owner that the driver reports for the window.
    pub app: AppInfo,
    pub window_id: u32,
    pub generation: u64,
    pub elements: Vec<Element>,
    /// May name an element that is not in `elements` (a row the look dropped): the focus is then unseen and counts as secret.
    pub focused: Option<u32>,
    /// The window title as the driver reports it. Empty if unknown (ADR-055, root guard).
    pub title: String,
    /// Document or address attributes of the window and a focused path value, if the tree gave any (ADR-055).
    pub paths: Vec<String>,
    /// Read-only static text rows (ADR-060). At most 20 rows of 80 characters. Empty if the driver gave none.
    pub texts: Vec<TextRow>,
    /// ADR-070: the screen place of each element that the driver gave a valid `frame` for. Only the pointer reads it.
    pub frames: std::collections::BTreeMap<u32, Frame>,
    /// ADR-074: the other on-screen windows of the same app, at most 6. Empty for a read of one chosen window after an input.
    pub others: Vec<OtherWindow>,
}

impl WindowSnapshot {
    pub fn safe_for_shortcuts(&self) -> bool {
        let mut ids = std::collections::HashSet::new();
        self.complete && self.elements.iter().all(|e| e.id != 0 && ids.insert(e.id))
    }
}

/// Where an input goes. `window_id` is None for `open`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub app: AppInfo,
    pub window_id: Option<u32>,
}

/// The result field of the driver (`effect`). `DryRun` is Orbit's own value for a recorded action.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Effect {
    Confirmed,
    Partial,
    Unverifiable,
    SuspectedNoop,
    Refused,
    DryRun,
}

impl Effect {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Confirmed => "confirmed",
            Self::Partial => "partial",
            Self::Unverifiable => "unverifiable",
            Self::SuspectedNoop => "suspected_noop",
            Self::Refused => "refused",
            Self::DryRun => "dry_run",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DriverError {
    Timeout,
    Crash,
    Cancelled,
    /// The look found no window. Nothing ran.
    NoWindow,
}

/// One flag that stops the running driver call. The session hands a clone to whoever may halt it.
#[derive(Debug, Clone, Default)]
pub struct Cancel(Arc<AtomicBool>);

impl Cancel {
    pub fn set(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
    pub fn is_set(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

pub trait Driver: Send {
    /// Counts driver starts. A restart changes it, and every snapshot of an older number is stale.
    fn generation(&self) -> u64;
    fn resolve_app(&mut self, name: &str) -> Option<AppInfo>;
    fn look(&mut self, app: &AppInfo, cancel: &Cancel) -> Result<WindowSnapshot, DriverError>;
    /// ADR-060: read the window that just got an input. A driver that can read one window by id does so and falls back to `look`.
    fn look_window(&mut self, app: &AppInfo, _window_id: u32, cancel: &Cancel) -> Result<WindowSnapshot, DriverError> {
        self.look(app, cancel)
    }
    /// ADR-074: read exactly this window of the app (a popup the agent chose). It never falls back to another window. A window that
    /// is gone, off screen or owned by another process is `NoWindow`. The default is `NoWindow`.
    fn look_exact(&mut self, _app: &AppInfo, _window_id: u32, _cancel: &Cancel) -> Result<WindowSnapshot, DriverError> {
        Err(DriverError::NoWindow)
    }
    /// ADR-060: true when the app has an on-screen window to read (for the wait after `open`). A read only. The default is true.
    fn windows_ready(&mut self, _app: &AppInfo, _cancel: &Cancel) -> bool {
        true
    }
    /// A driver must never retry an input by itself. The session never replays one either.
    fn act(&mut self, target: &Target, action: &Action, cancel: &Cancel) -> Result<Effect, DriverError>;
}

// ---------- FakeDriver ----------

#[derive(Debug, Clone, Deserialize)]
pub struct FakeApp {
    pub bundle_id: Option<String>,
    pub name: String,
    pub pid: u32,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FakeElement {
    pub id: u32,
    pub role: String,
    #[serde(default)]
    pub label: String,
    /// `[x, y, w, h]` in points, for the pointer tests (ADR-070).
    #[serde(default)]
    pub frame: Option<[i32; 4]>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FakeWindow {
    /// Bundle id or name of the app that this window belongs to.
    pub app: String,
    pub window_id: u32,
    /// A different owner bundle id that the driver reports (tests the owner check).
    #[serde(default)]
    pub owner: Option<String>,
    pub elements: Vec<FakeElement>,
    #[serde(default)]
    pub focused: Option<u32>,
    #[serde(default)]
    pub title: String,
    /// A document or path attribute of the window.
    #[serde(default)]
    pub path: Option<String>,
    /// Static text rows (ADR-060).
    #[serde(default)]
    pub texts: Vec<FakeText>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FakeText {
    #[serde(default)]
    pub label: String,
    pub value: String,
}

/// The scripted driver fixture: apps, windows and a queue of results for the input calls. An empty queue gives `confirmed`.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct FakeSpec {
    #[serde(default)]
    pub apps: Vec<FakeApp>,
    #[serde(default)]
    pub windows: Vec<FakeWindow>,
    /// Each item is an effect word (`"confirmed"`, `"partial"`, ...) or `{"error": "timeout" | "crash" | "cancelled"}`.
    #[serde(default)]
    pub script: Vec<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Step {
    Effect(Effect),
    Error(DriverError),
}

pub struct FakeDriver {
    spec: FakeSpec,
    script: VecDeque<Step>,
    generation: u64,
    input_calls: u32,
    look_calls: u32,
    look_errors: VecDeque<DriverError>,
    changes: VecDeque<Change>,
}

/// A change of the fake windows that happens right after one successful input (a window that reacts to a click).
type Change = Box<dyn FnOnce(&mut FakeSpec) + Send>;

impl FakeDriver {
    pub fn new(spec: FakeSpec) -> Result<Self, String> {
        let script = spec.script.iter().map(parse_step).collect::<Result<VecDeque<_>, _>>()?;
        Ok(Self { spec, script, generation: 1, input_calls: 0, look_calls: 0, look_errors: VecDeque::new(), changes: VecDeque::new() })
    }

    /// A driver with a fixed window fixture and no scripted results (every input is `confirmed`). It cannot fail.
    pub fn plain(mut spec: FakeSpec) -> Self {
        spec.script.clear();
        Self { spec, script: VecDeque::new(), generation: 1, input_calls: 0, look_calls: 0, look_errors: VecDeque::new(), changes: VecDeque::new() }
    }

    pub fn from_json(value: &Value) -> Result<Self, String> {
        Self::new(serde_json::from_value(value.clone()).map_err(|e| format!("bad driver fixture: {e}"))?)
    }

    /// Queue one more scripted result.
    pub fn push_effect(&mut self, effect: Effect) {
        self.script.push_back(Step::Effect(effect));
    }

    pub fn push_error(&mut self, error: DriverError) {
        self.script.push_back(Step::Error(error));
    }

    /// A driver restart: the generation changes.
    pub fn restart(&mut self) {
        self.generation += 1;
    }

    /// The snapshot of one scripted window. The other windows of the same app are named in `others` (ADR-074).
    fn snapshot_for(&self, owner: AppInfo, window: &FakeWindow) -> WindowSnapshot {
        let same_app = |w: &FakeWindow| w.app.eq_ignore_ascii_case(&window.app);
        WindowSnapshot {
            complete: true,
            app: owner,
            window_id: window.window_id,
            generation: self.generation,
            elements: window.elements.iter().map(|e| Element { id: e.id, role: e.role.clone(), label: e.label.clone() }).collect(),
            focused: window.focused,
            title: window.title.clone(),
            paths: window.path.iter().cloned().collect(),
            texts: window.texts.iter().map(|t| TextRow { label: t.label.clone(), value: t.value.clone() }).collect(),
            frames: window
                .elements
                .iter()
                .filter_map(|e| e.frame.map(|[x, y, w, h]| (e.id, Frame { x, y, w: w.max(0) as u32, h: h.max(0) as u32 })))
                .collect(),
            others: self
                .spec
                .windows
                .iter()
                .filter(|w| same_app(w) && w.window_id != window.window_id)
                .map(|w| OtherWindow { id: w.window_id, w: 300, h: 200, layer: 0 })
                .collect(),
        }
    }

    /// Replace the label of one element (a page that changes between the ask and the answer).
    pub fn set_label(&mut self, window_id: u32, element: u32, label: &str) {
        for w in self.spec.windows.iter_mut().filter(|w| w.window_id == window_id) {
            for e in w.elements.iter_mut().filter(|e| e.id == element) {
                e.label = label.to_string();
            }
        }
    }

    /// How many input calls reached the driver. A timeout or crash must never raise it a second time.
    pub fn input_calls(&self) -> u32 {
        self.input_calls
    }

    /// Queue a change of the windows that runs right after the next successful input.
    pub fn push_change(&mut self, change: impl FnOnce(&mut FakeSpec) + Send + 'static) {
        self.changes.push_back(Box::new(change));
    }

    /// Queue one error for the next `look`. A look that reads the window again after an input uses it too.
    pub fn push_look_error(&mut self, error: DriverError) {
        self.look_errors.push_back(error);
    }

    /// Replace the title of one window (a window that turns into another place between two looks).
    pub fn set_title(&mut self, window_id: u32, title: &str) {
        for w in self.spec.windows.iter_mut().filter(|w| w.window_id == window_id) {
            w.title = title.to_string();
        }
    }

    /// Replace the static text rows of one window.
    pub fn set_texts(&mut self, window_id: u32, texts: &[(&str, &str)]) {
        for w in self.spec.windows.iter_mut().filter(|w| w.window_id == window_id) {
            w.texts = texts.iter().map(|(l, v)| FakeText { label: (*l).into(), value: (*v).into() }).collect();
        }
    }

    pub fn look_calls(&self) -> u32 {
        self.look_calls
    }
}

fn parse_step(v: &Value) -> Result<Step, String> {
    if let Some(word) = v.as_str() {
        return serde_json::from_value(Value::String(word.into())).map(Step::Effect).map_err(|_| format!("unknown effect `{word}`"));
    }
    match v.get("error").and_then(Value::as_str) {
        Some("timeout") => Ok(Step::Error(DriverError::Timeout)),
        Some("crash") => Ok(Step::Error(DriverError::Crash)),
        Some("cancelled") => Ok(Step::Error(DriverError::Cancelled)),
        _ => Err("unknown script item".into()),
    }
}

fn app_matches(app: &FakeApp, name: &str) -> bool {
    let n = name.trim();
    app.bundle_id.as_deref().is_some_and(|b| b.eq_ignore_ascii_case(n)) || app.name.eq_ignore_ascii_case(n)
}

impl Driver for FakeDriver {
    fn generation(&self) -> u64 {
        self.generation
    }

    fn resolve_app(&mut self, name: &str) -> Option<AppInfo> {
        self.spec.apps.iter().find(|a| app_matches(a, name)).map(|a| AppInfo { bundle_id: a.bundle_id.clone(), name: a.name.clone(), pid: a.pid })
    }

    fn look(&mut self, app: &AppInfo, cancel: &Cancel) -> Result<WindowSnapshot, DriverError> {
        self.look_calls += 1;
        if cancel.is_set() {
            return Err(DriverError::Cancelled);
        }
        if let Some(e) = self.look_errors.pop_front() {
            return Err(e);
        }
        let window = self
            .spec
            .windows
            .iter()
            .find(|w| {
                app.bundle_id.as_deref().is_some_and(|b| b.eq_ignore_ascii_case(&w.app)) || app.name.eq_ignore_ascii_case(&w.app)
            })
            .ok_or(DriverError::NoWindow)?;
        let owner = match &window.owner {
            Some(b) => AppInfo { bundle_id: Some(b.clone()), name: app.name.clone(), pid: app.pid },
            None => app.clone(),
        };
        Ok(self.snapshot_for(owner, window))
    }

    /// ADR-074: exactly the window with this id, for this app. Never another window.
    fn look_exact(&mut self, app: &AppInfo, window_id: u32, cancel: &Cancel) -> Result<WindowSnapshot, DriverError> {
        self.look_calls += 1;
        if cancel.is_set() {
            return Err(DriverError::Cancelled);
        }
        let window = self
            .spec
            .windows
            .iter()
            .find(|w| {
                w.window_id == window_id
                    && (app.bundle_id.as_deref().is_some_and(|b| b.eq_ignore_ascii_case(&w.app)) || app.name.eq_ignore_ascii_case(&w.app))
            })
            .ok_or(DriverError::NoWindow)?;
        let owner = match &window.owner {
            Some(b) => AppInfo { bundle_id: Some(b.clone()), name: app.name.clone(), pid: app.pid },
            None => app.clone(),
        };
        Ok(self.snapshot_for(owner, window))
    }

    fn act(&mut self, _target: &Target, _action: &Action, cancel: &Cancel) -> Result<Effect, DriverError> {
        self.input_calls += 1;
        if cancel.is_set() {
            return Err(DriverError::Cancelled);
        }
        let done = match self.script.pop_front() {
            None => Ok(Effect::Confirmed),
            Some(Step::Effect(e)) => Ok(e),
            Some(Step::Error(err)) => {
                if err == DriverError::Crash {
                    self.restart();
                }
                Err(err)
            }
        };
        if done.is_ok() && let Some(change) = self.changes.pop_front() {
            change(&mut self.spec);
        }
        done
    }
}

// ---------- DryRun ----------

/// Reads through the inner driver and records every input without posting it. The inner driver's `act` is never called.
pub struct DryRun<D: Driver> {
    inner: D,
    recorded: Vec<String>,
}

impl<D: Driver> DryRun<D> {
    pub fn new(inner: D) -> Self {
        Self { inner, recorded: Vec::new() }
    }

    /// Action kinds only (no text, no labels).
    pub fn recorded(&self) -> &[String] {
        &self.recorded
    }

    pub fn inner(&self) -> &D {
        &self.inner
    }
}

impl<D: Driver> Driver for DryRun<D> {
    fn generation(&self) -> u64 {
        self.inner.generation()
    }

    fn resolve_app(&mut self, name: &str) -> Option<AppInfo> {
        self.inner.resolve_app(name)
    }

    fn look(&mut self, app: &AppInfo, cancel: &Cancel) -> Result<WindowSnapshot, DriverError> {
        self.inner.look(app, cancel)
    }

    fn look_window(&mut self, app: &AppInfo, window_id: u32, cancel: &Cancel) -> Result<WindowSnapshot, DriverError> {
        self.inner.look_window(app, window_id, cancel)
    }

    fn look_exact(&mut self, app: &AppInfo, window_id: u32, cancel: &Cancel) -> Result<WindowSnapshot, DriverError> {
        self.inner.look_exact(app, window_id, cancel)
    }

    fn windows_ready(&mut self, app: &AppInfo, cancel: &Cancel) -> bool {
        self.inner.windows_ready(app, cancel)
    }

    fn act(&mut self, _target: &Target, action: &Action, _cancel: &Cancel) -> Result<Effect, DriverError> {
        self.recorded.push(action.kind().to_string());
        Ok(Effect::DryRun)
    }
}
