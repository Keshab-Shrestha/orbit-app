//! ADR-060 tests: the fresh look after every input, the static text rows and the checked batch. Fake driver only. No input reaches the Mac.
use crate::action::Action;
use crate::driver::{DriverError, Effect, FakeDriver, FakeSpec};
use crate::policy::Phase;
use crate::session::*;
use serde_json::{Value, json};

pub(crate) fn spec() -> FakeSpec {
    serde_json::from_value(json!({
        "apps": [{"bundle_id": "com.apple.calculator", "name": "Calculator", "pid": 100}],
        "windows": [
            {"app": "com.apple.calculator", "window_id": 1, "focused": 1, "title": "Calculator",
             "texts": [{"label": "Result", "value": "0"}],
             "elements": [
                {"id": 1, "role": "AXButton", "label": "7"},
                {"id": 2, "role": "AXButton", "label": "Multiply"},
                {"id": 3, "role": "AXButton", "label": "Equals"},
                {"id": 4, "role": "AXSecureTextField", "label": "Pass"},
                {"id": 5, "role": "AXButton", "label": "Delete"},
                {"id": 6, "role": "AXTextField", "label": "Name"}]}
        ]
    }))
    .unwrap()
}

pub(crate) struct Rig {
    pub s: Session,
    pub d: FakeDriver,
    pub clock: ManualClock,
}

impl Rig {
    pub fn new() -> Self {
        Self::with_spec(spec())
    }

    pub fn with_spec(fixture: FakeSpec) -> Self {
        let clock = ManualClock::default();
        let mut s = Session::new(Config::default(), Box::new(clock.clone()));
        s.request_start("t1", "goal", &["com.apple.calculator".into()]).unwrap();
        s.answer_start(Answer::Allow);
        s.approve_chat(); // a live session of the owner's switch, like the hub makes it
        let mut r = Self { s, d: FakeDriver::new(fixture).unwrap(), clock };
        assert_eq!(r.run(json!({"kind": "look", "app": "Calculator"})).code, "ALLOW");
        r
    }

    pub fn run(&mut self, action: Value) -> StepResult {
        self.run_with(action, Answer::NoAnswer)
    }

    pub fn run_with(&mut self, action: Value, answer: Answer) -> StepResult {
        self.clock.advance(3_000);
        let action = Action::parse(&action).unwrap();
        self.s.step(&action, &mut self.d, &mut |_| answer)
    }
}

pub(crate) fn click(n: u32) -> Value {
    json!({"kind": "click", "element": n})
}

#[test]
fn an_unverifiable_click_returns_the_fresh_window_and_clears_uncertain() {
    let mut r = Rig::new();
    r.d.push_effect(Effect::Unverifiable);
    r.d.set_texts(1, &[("Result", "7")]);
    let res = r.run(click(1));
    assert_eq!((res.effect, res.refresh), (Some(Effect::Unverifiable), Refresh::Done));
    assert_eq!(res.elements.len(), 6, "the elements of the new window are in the same reply");
    assert_eq!(res.texts.iter().map(|t| (t.label.as_str(), t.value.as_str())).collect::<Vec<_>>(), [("Result", "7")]);
    assert!(!r.s.is_uncertain(), "the same-call look clears uncertain");
    assert_eq!((r.d.input_calls(), r.d.look_calls()), (1, 2), "one input, one look before it, one look after it");
    // The next input needs no model look.
    assert_eq!(r.run(click(2)).code, "ALLOW");
    assert_eq!(r.d.input_calls(), 2);
}

#[test]
fn a_confirmed_input_also_returns_the_window() {
    let mut r = Rig::new();
    let res = r.run(json!({"kind": "type", "element": 6, "text": "hi"}));
    assert_eq!((res.effect, res.refresh), (Some(Effect::Confirmed), Refresh::Done));
    assert_eq!(res.elements.len(), 6);
}

#[test]
fn a_failed_fresh_look_keeps_uncertain_and_says_why_and_the_input_is_never_replayed() {
    let mut r = Rig::new();
    r.d.push_effect(Effect::Unverifiable);
    r.d.push_look_error(DriverError::NoWindow);
    let res = r.run(click(1));
    assert_eq!((res.effect, res.refresh), (Some(Effect::Unverifiable), Refresh::Failed("STALE_SNAPSHOT")));
    assert!(res.elements.is_empty());
    assert!(r.s.is_uncertain());
    assert_eq!(r.run(click(2)).code, "UNCERTAIN_OUTCOME");
    assert_eq!(r.d.input_calls(), 1, "no replay, no new input");
    assert_eq!(r.run(json!({"kind": "look", "app": "Calculator"})).code, "ALLOW");
    assert!(!r.s.is_uncertain());
}

#[test]
fn a_driver_failure_in_the_fresh_look_drops_the_snapshots() {
    let mut r = Rig::new();
    r.d.push_look_error(DriverError::Crash);
    let res = r.run(click(1));
    assert_eq!(res.refresh, Refresh::Failed("DRIVER_FAILED"));
    assert_eq!(r.run(click(2)).code, "STALE_SNAPSHOT");
    assert_eq!(r.d.input_calls(), 1);
}

#[test]
fn the_root_guard_runs_on_the_fresh_window() {
    let mut r = Rig::new();
    r.d.set_title(1, "Macintosh HD");
    let res = r.run(click(1));
    assert_eq!(res.refresh, Refresh::Failed("ROOT_DIR"));
    assert!(res.elements.is_empty(), "a root window shows no elements");
    assert_eq!(r.run(click(2)).code, "STALE_SNAPSHOT", "the snapshot of a root window is gone");
}

#[test]
fn the_secure_field_refusal_runs_on_the_fresh_window() {
    let mut r = Rig::new();
    assert_eq!(r.run(click(1)).refresh, Refresh::Done);
    let res = r.run(json!({"kind": "type", "element": 4, "text": "x"}));
    assert_eq!(res.code, "SECRET_FIELD");
    assert_eq!(r.d.input_calls(), 1);
}

#[test]
fn a_refused_or_failed_input_gets_no_fresh_look() {
    let mut r = Rig::new();
    r.d.push_effect(Effect::Refused);
    let res = r.run(click(1));
    assert_eq!((res.effect, res.refresh), (Some(Effect::Refused), Refresh::NotTried));
    r.d.push_error(DriverError::Timeout);
    let res = r.run(click(1));
    assert_eq!((res.verdict, res.refresh), (Verdict::DriverFailed, Refresh::NotTried));
    assert_eq!(r.d.look_calls(), 1, "only the first look");
}

#[test]
fn a_repeated_noop_still_stops_the_session_and_skips_the_look() {
    let mut r = Rig::new();
    r.d.push_effect(Effect::SuspectedNoop);
    r.d.push_effect(Effect::SuspectedNoop);
    assert_eq!(r.run(click(1)).refresh, Refresh::Done);
    let res = r.run(click(1));
    assert_eq!((res.code, res.ended, res.refresh), ("REPEAT_STOP", true, Refresh::NotTried));
    assert_eq!(r.s.phase(), Phase::Ended);
}

#[test]
fn the_audit_rows_carry_content_free_timing() {
    let mut r = Rig::new();
    r.run(click(1));
    let row = r.s.audit().rows().last().unwrap();
    assert_eq!((row.kind, row.driver_ms.is_some(), row.step_ms), ("click", true, Some(0)));
    let json = r.s.audit().to_json();
    for secret in ["Calculator window text", "Multiply", "Result"] {
        assert!(!json.contains(secret));
    }
}

// ----- ADR-074: other windows (a popup) -----

fn spec_with_popup() -> FakeSpec {
    let mut spec = spec();
    spec.windows.push(
        serde_json::from_value(json!({"app": "com.apple.calculator", "window_id": 9, "title": "Popup",
            "elements": [{"id": 1, "role": "AXButton", "label": "Allow"}, {"id": 2, "role": "AXButton", "label": "Block"}]}))
        .unwrap(),
    );
    spec
}

#[test]
fn a_look_names_the_other_windows_and_a_chosen_window_is_read_exactly() {
    let mut r = Rig::new();
    r.d = FakeDriver::new(spec_with_popup()).unwrap();
    let main = r.run(json!({"kind": "look", "app": "Calculator"}));
    assert_eq!(main.code, "ALLOW");
    assert_eq!(main.others.iter().map(|w| w.id).collect::<Vec<_>>(), [9], "the popup is named, not read");
    assert!(main.elements.iter().all(|e| e.label != "Allow"), "the popup's elements are not in the main look");
    // The agent chooses the popup. Its elements come back, and an input goes to that window.
    let popup = r.run(json!({"kind": "look", "app": "Calculator", "window_id": 9}));
    assert_eq!(popup.code, "ALLOW");
    assert!(popup.elements.iter().any(|e| e.label == "Allow"));
    assert_eq!(popup.others.iter().map(|w| w.id).collect::<Vec<_>>(), [1], "the main window is now the other one");
    assert_eq!(r.run_with(click(1), Answer::Allow).verdict, Verdict::OwnerAllowed, "a click goes to the element of the popup");
    // A window that does not exist is NO_WINDOW. There is no fallback to the main window.
    let gone = r.run(json!({"kind": "look", "app": "Calculator", "window_id": 77}));
    assert_eq!(gone.code, "NO_WINDOW");
    // A look with only the app returns to the main window.
    let back = r.run(json!({"kind": "look", "app": "Calculator"}));
    assert!(back.elements.iter().any(|e| e.label == "Equals"));
}

#[test]
fn a_look_of_a_chosen_window_parses_strictly() {
    let ok = |v: Value| Action::parse(&v);
    assert_eq!(ok(json!({"kind": "look", "app": "A", "window_id": 5})), Ok(Action::Look { app: "A".into(), window_id: Some(5) }));
    assert_eq!(ok(json!({"kind": "look", "app": "A"})), Ok(Action::Look { app: "A".into(), window_id: None }));
    for bad in [json!({"kind": "look", "app": "A", "window_id": 0}), json!({"kind": "look", "app": "A", "window_id": -1}), json!({"kind": "look", "app": "A", "window_id": "5"}), json!({"kind": "look", "app": "A", "window_id": 2_000_000_000u64})] {
        assert!(ok(bad.clone()).is_err(), "{bad}");
    }
    assert!(ok(json!({"kind": "open", "app": "Finder", "window_id": 5})).is_err(), "only a look takes a window id");
}

#[test]
fn instant_commands_match_only_exact_live_targets_and_still_need_policy() {
    let mut r = Rig::new();
    assert_eq!(r.s.instant_action("click Multiply"), Some(Action::Click{element:2}));
    assert_eq!(r.s.instant_action("press escape"), Some(Action::Key{keys:vec!["escape".into()]}));
    assert_eq!(r.s.instant_action("scroll up"), Some(Action::Scroll{element:None,dy:-3}));
    assert_eq!(r.s.instant_action("open Calculator"), Some(Action::Open{app:"com.apple.calculator".into()}));
    assert_eq!(r.s.instant_action("type Ada into Name"), Some(Action::Type{element:Some(6),text:"Ada".into()}));
    for goal in ["click Mult","open Other","type Ada into Pass","press cmd+q","click 7\npress escape","click 7 then press Escape"] {
        assert_eq!(r.s.instant_action(goal),None);
    }
    let dangerous = r.s.instant_action("click Delete").unwrap();
    assert!(r.s.propose(&dangerous,&mut r.d).card().is_some());
    assert_eq!(r.d.input_calls(),0);
    r.d.push_change(|s|s.windows[0].elements[0].label="Multiply".into());
    r.run(click(3));
    assert_eq!(r.s.instant_action("click Multiply"),None);
    r.s.mark_tainted();
    assert_eq!(r.s.instant_action("click Equals"),None);
}
