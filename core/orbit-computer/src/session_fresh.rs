//! ADR-060: the shared snapshot checks and the fresh look after an input. A child module of `session` so it reaches the private state.
use super::{Refresh, Session};
use crate::driver::{AppInfo, Driver, DriverError, Element, TextRow, WindowSnapshot};
use crate::policy::{self, Code};
use crate::root_guard;

impl Session {
    /// Every look runs these checks, the look action and the fresh look after an input alike: the owner of the window must be the
    /// app that was asked for, the window must not be a root directory, a taint app taints the session. A snapshot that passes
    /// replaces the old one, becomes the target and clears `uncertain`. A snapshot that fails is dropped.
    pub(super) fn accept_snapshot(&mut self, snap: WindowSnapshot, app: &AppInfo) -> Result<(Vec<Element>, Vec<TextRow>), Code> {
        let same_bundle = snap.app.bundle_id.as_deref().map(str::to_lowercase) == app.bundle_id.as_deref().map(str::to_lowercase);
        let same_pid = self.snapshots.get(&snap.window_id).is_none_or(|old| old.app.pid == snap.app.pid);
        if !(same_bundle && same_pid) {
            self.forget_window(snap.window_id);
            return Err(Code::OwnerChanged);
        }
        if root_guard::snapshot_is_root(&snap.title, &snap.paths) {
            self.forget_window(snap.window_id);
            return Err(Code::RootDir);
        }
        if snap.app.bundle_id.as_deref().is_some_and(policy::is_taint_bundle) {
            self.mark_tainted();
        }
        self.uncertain = false;
        let (elements, texts) = (snap.elements.clone(), snap.texts.clone());
        self.target = Some(snap.window_id);
        self.snapshots.insert(snap.window_id, snap);
        Ok((elements, texts))
    }

    fn forget_window(&mut self, window_id: u32) {
        self.snapshots.remove(&window_id);
        if self.target == Some(window_id) {
            self.target = None;
        }
    }

    /// One look of the window that got the input, with the same checks as any look. It sends no input and nothing is replayed.
    /// A refused look keeps `uncertain` as it was and gives the reason. A driver failure drops the old snapshots.
    pub(super) fn refresh_after_input(&mut self, driver: &mut dyn Driver) -> Option<(Vec<Element>, Vec<TextRow>, Refresh)> {
        let old = self.open_snapshot()?;
        let (app, window_id) = (old.app.clone(), old.window_id);
        let t0 = self.clock.now_ms();
        let looked = driver.look_window(&app, window_id, &self.cancel);
        self.add_driver_ms(t0);
        Some(match looked {
            Ok(snap) => match self.accept_snapshot(snap, &app) {
                Ok((elements, texts)) => (elements, texts, Refresh::Done),
                Err(code) => (vec![], vec![], Refresh::Failed(code.as_str())),
            },
            Err(DriverError::NoWindow) => {
                self.forget_window(window_id);
                (vec![], vec![], Refresh::Failed(Code::StaleSnapshot.as_str()))
            }
            Err(_) => {
                self.snapshots.clear();
                self.target = None;
                self.just_typed_in_search = false;
                (vec![], vec![], Refresh::Failed("DRIVER_FAILED"))
            }
        })
    }
}
