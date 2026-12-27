//! Stage 5 (ADR-053): `CuaDriver` is the live `Driver`. It speaks to the cua driver through `LiveClient`.
//!
//! - A look runs `list_windows` and `get_window_state` and keeps the element tokens of that snapshot.
//! - An input is built from the validated `Action` and those tokens (`cua_args`). Model JSON never passes through.
//! - A timeout or a crash gives an error and no result. The session then treats the outcome as unknown and never replays.
//! - The driver names no bundle id, so the host gives a resolver (the screen helper identity) for `resolve_app`.
//!
//! The field names that Orbit reads from the driver answers follow `cua-driver describe` (0.51.5). A shape that does not
//! parse gives `NoWindow` or `Refused`, never a guess. The first owner-run look checks the shapes against the real driver.
use crate::action::Action;
use crate::cua_args::{FINDER_BUNDLE, ToolCall, WindowCtx, call_for_action, finder_window_call, launch_call, list_windows_call, look_call};
use crate::cua_launch::{AppRef, classify};
use crate::cua_link::Link;
use crate::cua_live::{LiveClient, LiveError, Reply};
use crate::cua_warm::WarmPool;
use crate::cua_expect::Expect;
use crate::cua_parse::{Fresh, fresh_of, other_windows, parse_snapshot, pick_window, window_listed};
use crate::driver::{AppInfo, Cancel, Driver, DriverError, Effect, Target, WindowSnapshot};
use crate::policy::is_blocked_bundle;
use serde_json::Value;
use std::path::Path;

/// Gives the process identity of an app name (the bundle id comes from the screen helper, not from the driver).
pub type Resolver = Box<dyn FnMut(&str) -> Option<AppInfo> + Send>;

pub struct CuaDriver {
    client: Link,
    /// The epoch of the child that `generation` and `ctx` belong to.
    epoch_seen: u64,
    resolve: Resolver,
    generation: u64,
    ctx: Option<WindowCtx>,
    /// ADR-060: the window that the read-back just read. The fresh look after the same input reuses it (one driver call less).
    fresh: Option<Fresh>,
    /// Stored when read-back sees shifted elements so direct `act` still refuses until `look_window`,
    /// while `look_window` restores `ctx` without issuing a duplicate `get_window_state` call.
    pending_ctx: Option<WindowCtx>,
    /// ADR-060: the pid whose launch answer listed an on-screen window. `windows_ready` answers from it once.
    launched_ready: Option<u32>,
}

impl CuaDriver {
    pub fn new(client: LiveClient, resolve: Resolver) -> Self {
        Self::with_link(Link::Owned(client), resolve)
    }

    /// ADR-060: a driver on the warm pool. It starts nothing itself: the pool starts the child when the first call needs it.
    pub fn with_pool(pool: WarmPool, resolve: Resolver) -> Self {
        Self::with_link(Link::Pool(pool), resolve)
    }

    fn with_link(client: Link, resolve: Resolver) -> Self {
        let epoch_seen = client.epoch();
        Self { client, epoch_seen, resolve, generation: 1, ctx: None, fresh: None, pending_ctx: None, launched_ready: None }
    }

    /// Telemetry off, start the child, check the tools.
    pub fn start(bin: &Path, home: &Path, resolve: Resolver) -> Result<Self, LiveError> {
        Ok(Self::new(LiveClient::start(bin, home)?, resolve))
    }

    pub fn is_alive(&self) -> bool {
        self.client.is_alive()
    }

    /// A child that stopped or restarted since the last call makes every snapshot and token stale.
    fn sync_epoch(&mut self) {
        let now = self.client.epoch();
        if now != self.epoch_seen {
            self.generation += now.abs_diff(self.epoch_seen).max(1);
            self.epoch_seen = now;
            self.ctx = None;
            self.fresh = None;
            self.pending_ctx = None;
            self.launched_ready = None;
        }
    }

    /// Start the warm child if it is not running, then sync. A start that fails is a failed call.
    fn prepare(&mut self, cancel: &Cancel) -> Result<(), DriverError> {
        if let Link::Pool(p) = &self.client
            && !cancel.is_set()
            && p.ensure_started().is_err()
        {
            return Err(self.failed(DriverError::Crash));
        }
        self.sync_epoch();
        Ok(())
    }

    fn measured<T>(stage: &'static str, run: impl FnOnce() -> T) -> T {
        static PROFILE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        if !*PROFILE.get_or_init(|| std::env::var("ORBIT_CUA_PROFILE").as_deref() == Ok("1")) {
            return run();
        }
        let start = std::time::Instant::now();
        let result = run();
        eprintln!("orbit.cua {stage} {} us", start.elapsed().as_micros());
        result
    }

    /// A call that may start the child again (a look, a window list, a launch).
    fn call(&mut self, call: &ToolCall, cancel: &Cancel) -> Result<Reply, DriverError> {
        self.prepare(cancel)?;
        self.client.call(call, cancel, None)
    }

    /// A call that uses the tokens of the current snapshot. It goes only to the child that gave them.
    fn call_pinned(&mut self, call: &ToolCall, cancel: &Cancel) -> Result<Reply, DriverError> {
        self.client.call(call, cancel, Some(self.epoch_seen))
    }

    /// After any failed call the child is dead. Every earlier snapshot is stale.
    fn failed(&mut self, e: DriverError) -> DriverError {
        self.generation += 1;
        self.ctx = None;
        self.fresh = None;
        self.pending_ctx = None;
        e
    }

    /// One `get_window_state` of a window. The tokens and the values replace the old ones.
    fn snapshot_window(&mut self, app: &AppInfo, window_id: u32, cancel: &Cancel) -> Result<WindowSnapshot, DriverError> {
        let state = self.call(&look_call(app.pid, window_id), cancel).map_err(|e| self.failed(e))?;
        if state.is_error {
            return Err(DriverError::NoWindow);
        }
        let (elements, ctx) = parse_snapshot(&state.structured, app.pid, window_id).ok_or(DriverError::NoWindow)?;
        let fresh = fresh_of(&state.structured, app.pid, window_id, elements, &ctx);
        self.ctx = Some(ctx);
        Ok(self.snapshot_of(app, fresh))
    }

    fn snapshot_of(&self, app: &AppInfo, f: Fresh) -> WindowSnapshot {
        WindowSnapshot {
            complete: f.complete,
            app: app.clone(),
            window_id: f.window_id,
            generation: self.generation,
            elements: f.elements,
            focused: f.focused,
            title: f.title,
            paths: f.paths,
            texts: f.texts,
            frames: f.frames,
            others: Vec::new(),
        }
    }
}

/// The effect word of an input answer. No evidence means `Unverifiable`: Orbit never claims `confirmed` without it.
fn effect_of(reply: &Reply) -> Effect {
    if reply.rpc_error {
        return Effect::Refused; // the driver refused the request itself: nothing ran
    }
    let word = reply.structured.get("effect").and_then(Value::as_str);
    match word {
        Some("confirmed") if !reply.is_error => Effect::Confirmed,
        Some("partial") if !reply.is_error => Effect::Partial,
        Some("suspected_noop") => Effect::SuspectedNoop,
        Some("refused") => Effect::Refused,
        _ => Effect::Unverifiable,
    }
}

impl Driver for CuaDriver {
    /// The failures and the child changes so far. A child that stopped after the last call counts too.
    fn generation(&self) -> u64 {
        self.generation + self.client.epoch().abs_diff(self.epoch_seen)
    }

    fn resolve_app(&mut self, name: &str) -> Option<AppInfo> {
        (self.resolve)(name)
    }

    fn look(&mut self, app: &AppInfo, cancel: &Cancel) -> Result<WindowSnapshot, DriverError> {
        if cancel.is_set() {
            self.client.kill();
            return Err(self.failed(DriverError::Cancelled));
        }
        self.fresh = None;
        self.pending_ctx = None;
        let listed = self.call(&list_windows_call(app.pid), cancel).map_err(|e| self.failed(e))?;
        if listed.is_error {
            return Err(DriverError::NoWindow);
        }
        let window_id = pick_window(&listed.structured, app.pid).ok_or(DriverError::NoWindow)?;
        let mut snap = self.snapshot_window(app, window_id, cancel)?;
        snap.others = other_windows(&listed.structured, app.pid, window_id); // ADR-074: a popup is named, not read
        Ok(snap)
    }

    /// ADR-074: exactly this window of the app, for a popup that the agent chose. The window must belong to the process and be on
    /// screen. There is no fallback to another window: a gone popup is `NoWindow`.
    fn look_exact(&mut self, app: &AppInfo, window_id: u32, cancel: &Cancel) -> Result<WindowSnapshot, DriverError> {
        if cancel.is_set() {
            self.client.kill();
            return Err(self.failed(DriverError::Cancelled));
        }
        self.fresh = None;
        self.pending_ctx = None;
        let listed = self.call(&list_windows_call(app.pid), cancel).map_err(|e| self.failed(e))?;
        if listed.is_error || !window_listed(&listed.structured, app.pid, window_id) {
            return Err(DriverError::NoWindow);
        }
        let mut snap = self.snapshot_window(app, window_id, cancel)?;
        snap.others = other_windows(&listed.structured, app.pid, window_id);
        Ok(snap)
    }

    /// ADR-060: the same window again, with no `list_windows` call. The read-back answer is reused when it is there. If the window
    /// cannot be read (it closed, or another process owns it now) the normal look picks the best window of the app.
    fn look_window(&mut self, app: &AppInfo, window_id: u32, cancel: &Cancel) -> Result<WindowSnapshot, DriverError> {
        if cancel.is_set() {
            self.client.kill();
            return Err(self.failed(DriverError::Cancelled));
        }
        self.sync_epoch();
        if let Some(f) = self.fresh.take().filter(|f| f.pid == app.pid && f.window_id == window_id) {
            if let Some(ctx) = self.pending_ctx.take().filter(|c| c.pid == app.pid && c.window_id == window_id) {
                self.ctx = Some(ctx);
            }
            return Ok(Self::measured("reuse", || self.snapshot_of(app, f)));
        }
        Self::measured("fresh", || match self.snapshot_window(app, window_id, cancel) {
            Err(DriverError::NoWindow) => self.look(app, cancel),
            other => other,
        })
    }

    /// ADR-060: an on-screen window of the app exists. The launch answer lists the windows, so it answers once with no call.
    fn windows_ready(&mut self, app: &AppInfo, cancel: &Cancel) -> bool {
        if self.launched_ready.take() == Some(app.pid) {
            return true;
        }
        match self.call(&list_windows_call(app.pid), cancel) {
            Ok(r) if !r.is_error => pick_window(&r.structured, app.pid).is_some(),
            Ok(_) => false,
            Err(e) => {
                self.failed(e);
                false
            }
        }
    }

    fn act(&mut self, target: &Target, action: &Action, cancel: &Cancel) -> Result<Effect, DriverError> {
        if let Action::Open { app } = action {
            return self.launch(target, app, cancel);
        }
        self.sync_epoch();
        let Some(ctx) = self.ctx.as_ref().filter(|c| Some(c.window_id) == target.window_id && c.pid == target.app.pid) else {
            return Ok(Effect::Refused);
        };
        let Ok(call) = call_for_action(action, ctx) else { return Ok(Effect::Refused) };
        let expect = Expect::of(action, ctx);
        self.fresh = None;
        self.pending_ctx = None;
        match Self::measured(call.tool().name(), || self.call_pinned(&call, cancel)) {
            Ok(reply) => {
                let effect = effect_of(&reply);
                match expect {
                    Some(expect) if effect == Effect::Unverifiable && !reply.is_error => Self::measured("read_back", || self.read_back(&expect, cancel)),
                    _ => Ok(effect),
                }
            }
            Err(e) => Err(self.failed(e)),
        }
    }
}

impl CuaDriver {
    /// ADR-059: `launch_app` by bundle id (the resolved one, or the one the agent gave) or by name. A launch changes no snapshot.
    /// `Confirmed` needs a pid in the answer. An error answer is `Refused`. A launched app that turns out to be hard-blocked is
    /// `Refused` too: the policy refuses every later action on it.
    fn launch(&mut self, target: &Target, app: &str, cancel: &Cancel) -> Result<Effect, DriverError> {
        let Some(asked) = classify(app) else { return Ok(Effect::Refused) };
        let by_id = target.app.bundle_id.as_deref().and_then(|b| classify(b).filter(|r| matches!(r, AppRef::BundleId(_))));
        let Some(app_ref) = Some(by_id.unwrap_or(asked)) else { return Ok(Effect::Refused) };
        match self.call(&launch_call(app_ref), cancel) {
            Err(e) => Err(self.failed(e)),
            Ok(reply) if reply.rpc_error || reply.is_error => Ok(Effect::Refused),
            Ok(reply) => {
                self.launched_ready = None;
                let blocked = reply.structured.get("bundle_id").and_then(Value::as_str).is_some_and(is_blocked_bundle);
                let pid = reply.structured.get("pid").and_then(Value::as_u64).unwrap_or(0);
                self.launched_ready = u32::try_from(pid).ok().filter(|p| *p > 0 && pick_window(&reply.structured, *p).is_some());
                let is_finder = matches!(app_ref, AppRef::BundleId(b) if b == FINDER_BUNDLE)
                    || reply.structured.get("bundle_id").and_then(Value::as_str) == Some(FINDER_BUNDLE);
                if !blocked && pid > 0 && is_finder && self.launched_ready.is_none() {
                    self.open_finder_window(cancel);
                }
                Ok(if blocked { Effect::Refused } else if pid > 0 { Effect::Confirmed } else { Effect::Unverifiable })
            }
        }
    }
}

impl CuaDriver {
    /// ADR-067: Finder runs but shows no window, and a Finder launch does not open one. One more `launch_app` with the owner's
    /// home folder makes the driver open a Finder window there. Best effort: a failure leaves the plain `open` answer as it is,
    /// and the later look says `NO_WINDOW`.
    fn open_finder_window(&mut self, cancel: &Cancel) {
        let Some(call) = std::env::var("HOME").ok().and_then(|home| finder_window_call(&home)) else { return };
        if let Ok(reply) = self.call(&call, cancel)
            && !reply.is_error
            && !reply.rpc_error
        {
            let pid = reply.structured.get("pid").and_then(Value::as_u64).and_then(|p| u32::try_from(p).ok()).filter(|p| *p > 0);
            self.launched_ready = pid.filter(|p| pick_window(&reply.structured, *p).is_some());
        }
    }
}

impl CuaDriver {
    /// Look at the same window again and compare the value of the element that got the input. This is the allowed
    /// `get_window_state` and nothing else. A new snapshot makes the old tokens stale, so the new tokens replace them only when the
    /// element list did not move. Otherwise no snapshot is kept and the next input is refused until a new look.
    fn read_back(&mut self, expect: &Expect, cancel: &Cancel) -> Result<Effect, DriverError> {
        let Some(old) = self.ctx.take() else { return Ok(Effect::Unverifiable) };
        let call = look_call(old.pid, old.window_id);
        let state = self.call_pinned(&call, cancel).map_err(|e| self.failed(e))?;
        if state.is_error {
            return Ok(Effect::Unverifiable);
        }
        let Some((elements, fresh)) = parse_snapshot(&state.structured, old.pid, old.window_id) else { return Ok(Effect::Unverifiable) };
        if elements != old.elements {
            let recycled = fresh_of(&state.structured, old.pid, old.window_id, elements, &fresh);
            self.fresh = Some(recycled);
            self.pending_ctx = Some(fresh);
            return Ok(Effect::Unverifiable);
        }
        let effect = expect.judge(fresh.values.get(&expect.id).map(String::as_str));
        self.fresh = Some(fresh_of(&state.structured, old.pid, old.window_id, elements, &fresh));
        self.pending_ctx = None;
        self.ctx = Some(fresh);
        Ok(effect)
    }
}
