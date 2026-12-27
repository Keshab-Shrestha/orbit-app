//! The facts of a session for `policy::decide`: the open snapshot, the named element, the secret-field check, the facts and the payload hash.
//! A second `impl Session` block. Private fields of `Session` stay visible here because this is a child module of `session`.

use super::*;

impl Session {
    pub(super) fn open_snapshot(&self) -> Option<&WindowSnapshot> {
        self.target.and_then(|w| self.snapshots.get(&w))
    }

    pub(super) fn named_element<'a>(snap: &'a WindowSnapshot, action: &Action) -> Option<&'a Element> {
        let id = match (action.element(), action) {
            (Some(id), _) => Some(id),
            (None, Action::Type { .. }) => snap.focused,
            _ => None,
        }?;
        snap.elements.iter().find(|e| e.id == id)
    }

    /// The focused element is a secret field. ADR-060: if the snapshot names no focused element and the action goes to the focused
    /// element (a key, or a type with no element), a secret field in the window may hold the focus unseen, so it counts as secret.
    /// A focused element that the look dropped (not in `elements`, see `parse_snapshot`) is unseen too: it counts as secret.
    pub(super) fn focus_is_secret(snap: &WindowSnapshot, action: &Action) -> bool {
        // ADR-068: only a field that takes typed text can be a secret focus. A "Wallet" button of a browser is not one.
        let secret = |e: &Element| policy::is_secret_input(&e.role, &e.label);
        let to_focus = matches!(action, Action::Key { .. } | Action::Type { element: None, .. });
        match snap.focused {
            Some(id) => snap.elements.iter().find(|e| e.id == id).map_or(to_focus, secret),
            None => to_focus && snap.elements.iter().any(secret),
        }
    }

    pub(super) fn facts(&self, action: &Action, resolved: &Option<AppInfo>, generation: u64) -> Facts {
        let now = self.clock.now_ms();
        let snap = self.open_snapshot();
        let by_target = !matches!(action, Action::Look { .. } | Action::Open { .. });
        let app_info = if by_target { snap.map(|s| &s.app) } else { resolved.as_ref() };
        let (mut element, mut element_missing) = (None, false);
        if by_target && let Some(s) = snap {
            match Self::named_element(s, action) {
                Some(e) => element = Some(ElementFact { role: e.role.clone(), label: e.label.clone() }),
                None => element_missing = action.element().is_some(),
            }
        }
        let snapshot = match snap {
            _ if !by_target => SnapState::Fresh,
            None => SnapState::None,
            Some(s) if s.generation != generation => SnapState::GenerationChanged,
            Some(_) => SnapState::Fresh,
        };
        let bundle = app_info.and_then(|a| a.bundle_id.clone());
        Facts {
            computer_enabled: self.cfg.enabled,
            full_access: self.full_access,
            phase: self.phase,
            limits: self.cfg.limits,
            steps_used: self.steps_used,
            elapsed_ms: now.saturating_sub(self.started_ms),
            declines: self.declines,
            uncertain: self.uncertain,
            tainted: self.tainted,
            scope: self.scope.clone(),
            app: app_info.map(|a| AppFact { bundle_id: a.bundle_id.clone(), name: clean_app_name(&a.name) }),
            snapshot,
            element,
            element_missing,
            focused_secret: by_target && snap.is_some_and(|s| Self::focus_is_secret(s, action)),
            just_typed_in_search: self.just_typed_in_search,
            task_allowed: bundle.is_some_and(|b| policy::task_key(action, &b).is_some_and(|k| self.task_allows.contains(&k))),
            target_lock: self.cfg.target_lock.as_ref().map(|l| l.iter().map(|b| b.trim().to_lowercase()).collect()),
            confirm_inputs: self.cfg.confirm_inputs,
            chat_approved: self.cfg.chat_approved,
            root_dir: by_target && snap.is_some_and(|s| root_guard::snapshot_is_root(&s.title, &s.paths)),
            cycle_stop: self.guard.is_tripped(),
        }
    }

    /// What the owner sees and what the answer binds to: the action, the app, the window, the generation and the element.
    pub(super) fn payload_hash(&self, action: &Action, resolved: &Option<AppInfo>) -> u64 {
        let mut h = DefaultHasher::new(); // fixed keys: the same input gives the same hash. It binds within one process; it is not a MAC.
        format!("{action:?}").hash(&mut h);
        if let Some(a) = resolved {
            (&a.bundle_id, a.pid).hash(&mut h);
        }
        if let Some(s) = self.open_snapshot() {
            (s.window_id, s.app.pid, &s.app.bundle_id, s.generation).hash(&mut h);
            if let Some(e) = Self::named_element(s, action) {
                (e.id, &e.role, &e.label).hash(&mut h);
            }
        }
        h.finish()
    }
}
