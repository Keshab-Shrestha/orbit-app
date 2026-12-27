//! The built-in demo window (ADR-037). Stage 2a has no real driver: `look` shows this fixture, so a model can try the
//! tools. The window is made up. It is not a real app and every result says `dry_run`.
use orbit_computer::driver::{FakeApp, FakeElement, FakeSpec, FakeWindow};

/// Bundle id of the demo app. A session scope may name it or `Notes`.
pub const DEMO_BUNDLE: &str = "com.apple.Notes";

fn element(id: u32, role: &str, label: &str) -> FakeElement {
    FakeElement { id, role: role.into(), label: label.into(), frame: None }
}

/// A Notes-like window: a text area, `New Note`, `Delete`, a secure `Password` field and `Send`.
pub fn spec() -> FakeSpec {
    FakeSpec {
        apps: vec![FakeApp { bundle_id: Some(DEMO_BUNDLE.into()), name: "Notes".into(), pid: 100 }],
        windows: vec![FakeWindow {
            app: DEMO_BUNDLE.into(),
            window_id: 1,
            owner: None,
            elements: vec![
                element(1, "AXTextArea", "Note body"),
                element(2, "AXButton", "New Note"),
                element(3, "AXButton", "Delete"),
                element(4, "AXSecureTextField", "Password"),
                element(5, "AXButton", "Send"),
            ],
            focused: Some(1),
            title: String::new(),
            path: None,
            texts: vec![],
        }],
        script: vec![],
    }
}
