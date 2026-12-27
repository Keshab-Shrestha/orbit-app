//! Stage 5c (ADR-053): which backend runs, and the gates for live input. All gates must hold. Any missing gate keeps
//! the read-only backend. ADR-055 removed the fixture lock gate.
use serde_json::{Value, json};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Backend {
    DryRun,
    ReadOnly,
    Live,
}

impl Backend {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::DryRun => "dry_run",
            Self::ReadOnly => "read_only",
            Self::Live => "live",
        }
    }
}

/// The gates, as plain facts. The hub fills them from the settings, the driver slot and the helper status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct LiveGates {
    /// The setting `computer.live_input`. Off by default.
    pub setting_on: bool,
    /// The driver passed the install and the signature check, and the host attached it.
    pub driver_ready: bool,
    pub helper_connected: bool,
    pub accessibility: bool,
    pub screen_recording: bool,
}

impl LiveGates {
    pub fn all(&self) -> bool {
        self.first_missing().is_none()
    }

    /// The first gate that does not hold, as a stable word.
    pub fn first_missing(&self) -> Option<&'static str> {
        [
            (self.setting_on, "setting_off"),
            (self.driver_ready, "driver_missing"),
            (self.helper_connected, "helper_offline"),
            (self.accessibility && self.screen_recording, "permissions_missing"),
        ]
        .into_iter()
        .find_map(|(ok, word)| (!ok).then_some(word))
    }

    pub fn to_json(&self) -> Value {
        json!({
            "setting": self.setting_on, "driver": self.driver_ready, "helper": self.helper_connected,
            "permissions": self.accessibility && self.screen_recording,
        })
    }
}

/// The backend that a new session would use. Without a helper there is only the dry run.
pub fn plan_backend(has_helper: bool, gates: &LiveGates) -> Backend {
    match (has_helper, gates.all()) {
        (false, _) => Backend::DryRun,
        (true, true) => Backend::Live,
        (true, false) => Backend::ReadOnly,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all_on() -> LiveGates {
        LiveGates { setting_on: true, driver_ready: true, helper_connected: true, accessibility: true, screen_recording: true }
    }

    #[test]
    fn all_gates_give_live() {
        assert_eq!(plan_backend(true, &all_on()), Backend::Live);
        assert_eq!(all_on().first_missing(), None);
    }

    #[test]
    fn each_missing_gate_keeps_read_only() {
        let cases: [(LiveGates, &str); 5] = [
            (LiveGates { setting_on: false, ..all_on() }, "setting_off"),
            (LiveGates { driver_ready: false, ..all_on() }, "driver_missing"),
            (LiveGates { helper_connected: false, ..all_on() }, "helper_offline"),
            (LiveGates { accessibility: false, ..all_on() }, "permissions_missing"),
            (LiveGates { screen_recording: false, ..all_on() }, "permissions_missing"),
        ];
        for (g, word) in cases {
            assert_eq!(plan_backend(true, &g), Backend::ReadOnly, "{word}");
            assert_eq!(g.first_missing(), Some(word));
        }
    }

    #[test]
    fn no_helper_is_a_dry_run_even_with_every_other_gate() {
        assert_eq!(plan_backend(false, &all_on()), Backend::DryRun);
    }

    #[test]
    fn the_default_gates_are_closed() {
        assert_eq!(plan_backend(true, &LiveGates::default()), Backend::ReadOnly);
    }
}
