//! Session tests: caps with the injected clock, answers, binding, uncertainty, taint, audit content, the drivers and the scenarios.
use crate::action::Action;
use crate::driver::{DriverError, DryRun, Effect, FakeDriver, FakeSpec};
use crate::policy::{Code, Decision, Limits, Phase};
use crate::session::*;
use serde_json::{Value, json};

fn spec() -> FakeSpec {
    serde_json::from_value(json!({
        "apps": [
            {"bundle_id": "com.apple.Notes", "name": "Notes", "pid": 100},
            {"bundle_id": "com.apple.Terminal", "name": "Terminal", "pid": 101},
            {"bundle_id": "com.apple.Safari", "name": "Safari", "pid": 102},
            {"bundle_id": "com.apple.mail", "name": "Mail", "pid": 103},
            {"bundle_id": null, "name": "Mystery", "pid": 104},
            {"bundle_id": "com.example.spoof", "name": "Spoof", "pid": 105},
            {"bundle_id": "com.example.other", "name": "Other", "pid": 106}
        ],
        "windows": [
            {"app": "com.apple.Notes", "window_id": 1, "focused": 1, "elements": [
                {"id": 1, "role": "AXTextArea", "label": "Body"},
                {"id": 2, "role": "AXButton", "label": "Send"},
                {"id": 3, "role": "AXButton", "label": "Bold"},
                {"id": 4, "role": "AXSecureTextField", "label": "Pass"},
                {"id": 5, "role": "AXButton", "label": "Delete"},
                {"id": 6, "role": "AXTextField", "label": "Search"}
            ]},
            {"app": "com.apple.mail", "window_id": 2, "focused": 1, "elements": [{"id": 1, "role": "AXTextArea", "label": "Body"}]},
            {"app": "com.example.spoof", "window_id": 3, "owner": "com.apple.notes", "elements": [{"id": 1, "role": "AXButton", "label": "Bold"}]},
            {"app": "com.example.other", "window_id": 4, "elements": [{"id": 1, "role": "AXButton", "label": "Bold"}]}
        ]
    }))
    .unwrap()
}

struct Rig {
    s: Session,
    d: FakeDriver,
    clock: ManualClock,
}

impl Rig {
    fn new() -> Self {
        Self::with(Config::default())
    }

    fn with(cfg: Config) -> Self {
        let clock = ManualClock::default();
        let mut s = Session::new(cfg, Box::new(clock.clone()));
        s.request_start("t1", "test goal", &["com.apple.Notes".into(), "com.apple.mail".into(), "com.example.spoof".into()]).unwrap();
        s.answer_start(Answer::Allow);
        Self { s, d: FakeDriver::new(spec()).unwrap(), clock }
    }

    fn run(&mut self, action: Value, answer: Answer) -> StepResult {
        self.clock.advance(3_000);
        let action = Action::parse(&action).unwrap();
        self.s.step(&action, &mut self.d, &mut |_| answer)
    }

    fn look(&mut self, app: &str) -> StepResult {
        self.run(json!({"kind": "look", "app": app}), Answer::NoAnswer)
    }
}

fn click(n: u32) -> Value {
    json!({"kind": "click", "element": n})
}

fn type_in(n: u32, text: &str) -> Value {
    json!({"kind": "type", "element": n, "text": text})
}

// ----- lifecycle -----

#[test]
fn the_start_card_opens_a_session_only_when_the_owner_allows() {
    let clock = ManualClock::default();
    let mut s = Session::new(Config::default(), Box::new(clock));
    assert_eq!(s.phase(), Phase::Idle);
    assert_eq!(s.request_start("a", "g", &[]), Err(SessionError::EmptyScope));
    let card = s.request_start("a", &"g".repeat(900), &["Com.Apple.Notes".into()]).unwrap();
    assert_eq!((card.code, card.scope, card.max_steps, card.max_minutes), (Code::SessionStart, vec!["com.apple.notes".to_string()], 0, 0), "0 means no limit");
    assert_eq!(card.goal.chars().count(), MAX_GOAL_CHARS);
    assert_eq!(s.phase(), Phase::AwaitingStart);
    assert_eq!(s.request_start("b", "g", &["x".into()]), Err(SessionError::BadPhase));
    assert_eq!(s.answer_start(Answer::Decline), Phase::Idle);
    s.request_start("a", "g", &["x".into()]).unwrap();
    assert_eq!(s.answer_start(Answer::NoAnswer), Phase::Idle, "no answer means no");
    s.request_start("a", "g", &["x".into()]).unwrap();
    assert_eq!(s.answer_start(Answer::Allow), Phase::Active);
    s.end();
    assert_eq!(s.phase(), Phase::Ended);
    s.request_start("c", "g", &["x".into()]).unwrap();
    s.set_enabled(false);
    assert_eq!(s.request_start("d", "g", &["x".into()]), Err(SessionError::Disabled));
}

#[test]
fn nothing_runs_before_the_owner_allows_the_session() {
    let mut s = Session::new(Config::default(), Box::new(ManualClock::default()));
    let mut d = FakeDriver::new(spec()).unwrap();
    let r = s.step(&Action::parse(&json!({"kind": "look", "app": "Notes"})).unwrap(), &mut d, &mut |_| Answer::Allow);
    assert_eq!((r.verdict, r.code), (Verdict::Denied, "NO_SESSION"));
    assert_eq!(d.look_calls(), 0);
    s.request_start("a", "g", &["com.apple.notes".into()]).unwrap();
    let r = s.step(&Action::parse(&json!({"kind": "look", "app": "Notes"})).unwrap(), &mut d, &mut |_| Answer::Allow);
    assert_eq!(r.code, "NO_SESSION", "awaiting start is not active");
}

#[test]
fn the_global_switch_refuses_everything() {
    let mut r = Rig::new();
    r.s.set_enabled(false);
    assert_eq!(r.look("Notes").code, "COMPUTER_OFF");
}

// ----- no answer means no, scope, full access -----

#[test]
fn no_answer_means_no() {
    let mut r = Rig::new();
    r.look("Notes");
    let res = r.run(type_in(1, "hello"), Answer::NoAnswer);
    assert_eq!((res.verdict, res.code), (Verdict::NoAnswer, "NO_ANSWER"));
    assert_eq!(r.d.input_calls(), 0);
    assert_eq!(r.s.declines(), 1, "it counts as a decline");
}

#[test]
fn a_decline_runs_nothing() {
    let mut r = Rig::new();
    r.look("Notes");
    let res = r.run(click(2), Answer::Decline);
    assert_eq!((res.verdict, res.code), (Verdict::OwnerDeclined, "DECLINED"));
    assert_eq!(r.d.input_calls(), 0);
}

#[test]
fn an_app_outside_the_scope_asks_each_time() {
    let mut r = Rig::new();
    let res = r.look("Other");
    assert_eq!((res.verdict, res.code), (Verdict::NoAnswer, "NO_ANSWER"));
    assert_eq!(r.d.look_calls(), 0, "nothing was read without an answer");
    let res = r.look("Other");
    assert_eq!(res.code, "REPEAT_STOP", "the same ask declined twice");
    let mut r = Rig::new();
    let res = r.run(json!({"kind": "look", "app": "Other"}), Answer::Allow);
    assert_eq!((res.verdict, res.code), (Verdict::OwnerAllowed, "APP_NOT_IN_SCOPE"));
    assert_eq!(r.d.look_calls(), 1);
}

#[test]
fn full_access_does_not_skip_a_card() {
    let mut r = Rig::new();
    r.s.set_full_access(true);
    r.look("Notes");
    r.clock.advance(3_000);
    let p = r.s.propose(&Action::parse(&type_in(1, "hello")).unwrap(), &mut r.d);
    assert!(matches!(p.decision(), Decision::Ask { code: Code::TypedText, .. }));
    let res = r.run(type_in(1, "hello"), Answer::NoAnswer);
    assert_eq!(res.code, "NO_ANSWER");
    assert_eq!(r.d.input_calls(), 0);
}

#[test]
fn a_blocked_app_is_never_read_and_cannot_receive_a_key() {
    let mut r = Rig::new();
    assert_eq!(r.look("Terminal").code, "APP_BLOCKED");
    assert_eq!(r.look("Safari").code, "BROWSER_DENIED");
    assert_eq!(r.look("Mystery").code, "APP_NO_IDENTITY");
    assert_eq!(r.d.look_calls(), 0, "no blocked window was read");
    assert_eq!(Rig::new().look("Nowhere").code, "APP_NO_IDENTITY");
    let res = r.run(json!({"kind": "key", "keys": ["a"]}), Answer::Allow);
    assert_eq!(res.code, "STALE_SNAPSHOT", "no look, so no target");
    assert_eq!(r.d.input_calls(), 0);
}

// ----- caps and rates with the injected clock -----

#[test]
fn the_step_cap_ends_the_session() {
    let mut r = Rig::with(Config { limits: Limits { max_steps: 3, ..Limits::default() }, ..Config::default() });
    r.look("Notes");
    for _ in 0..3 {
        assert_eq!(r.run(json!({"kind": "scroll", "element": 1, "dy": 1}), Answer::Allow).code, "ALLOW");
    }
    let res = r.run(json!({"kind": "scroll", "element": 1, "dy": 1}), Answer::Allow);
    assert_eq!((res.code, res.ended), ("STEP_CAP", true));
    assert_eq!(r.s.phase(), Phase::Ended);
    assert_eq!(r.look("Notes").code, "NO_SESSION");
}

#[test]
fn the_time_cap_ends_the_session() {
    let mut r = Rig::with(Config { limits: Limits { max_session_ms: 10 * 60_000, ..Limits::default() }, ..Config::default() });
    r.look("Notes");
    r.clock.advance(10 * 60_000 - 6_000);
    assert_eq!(r.run(json!({"kind": "scroll", "element": 1, "dy": 1}), Answer::Allow).code, "ALLOW", "exactly at the cap");
    let res = r.run(json!({"kind": "scroll", "element": 1, "dy": 1}), Answer::Allow);
    assert_eq!((res.code, res.ended), ("TIME_CAP", true));
    assert_eq!(r.s.phase(), Phase::Ended);
}

#[test]
fn by_default_there_is_no_step_cap_and_no_time_cap() {
    let mut r = Rig::new();
    r.look("Notes");
    r.clock.advance(24 * 60 * 60_000);
    for _ in 0..300 {
        assert_eq!(r.run(json!({"kind": "scroll", "element": 1, "dy": 1}), Answer::Allow).code, "ALLOW");
    }
    assert!(!r.s.time_limit_reached());
    assert_eq!(r.s.phase(), Phase::Active);
}

#[test]
fn there_is_no_pacing_gap_and_no_card_rate_limit() {
    let mut r = Rig::new();
    let look = Action::parse(&json!({"kind": "look", "app": "Notes"})).unwrap();
    for _ in 0..5 {
        assert_eq!(r.s.step(&look, &mut r.d, &mut |_| Answer::Allow).code, "ALLOW", "looks with no gap");
    }
    let sc = Action::parse(&json!({"kind": "scroll", "element": 1, "dy": 1})).unwrap();
    for _ in 0..5 {
        assert_eq!(r.s.step(&sc, &mut r.d, &mut |_| Answer::Allow).code, "ALLOW", "inputs with no gap");
    }
    let a = Action::parse(&type_in(1, "word")).unwrap();
    for i in 0..10 {
        let res = r.s.step(&a, &mut r.d, &mut |_| Answer::Allow);
        assert_eq!(res.code, "TYPED_TEXT", "card {i} is shown, no rate limit");
    }
}

#[test]
fn three_declines_end_the_session() {
    let mut r = Rig::new();
    r.look("Notes");
    assert_eq!(r.run(type_in(1, "a"), Answer::Decline).code, "DECLINED");
    assert_eq!(r.run(click(2), Answer::Decline).code, "DECLINED");
    let res = r.run(json!({"kind": "key", "keys": ["return"]}), Answer::Decline);
    assert_eq!((res.verdict, res.code, res.ended), (Verdict::OwnerDeclined, "DECLINE_LIMIT", true));
    assert_eq!(r.s.phase(), Phase::Ended);
    assert_eq!(r.run(click(3), Answer::Allow).code, "NO_SESSION");
}

#[test]
fn the_same_refusal_code_twice_stops_the_session() {
    let mut r = Rig::new();
    r.look("Notes");
    assert_eq!(r.run(click(5), Answer::Allow).code, "DELETE_REFUSED");
    let res = r.run(click(5), Answer::Allow);
    assert_eq!((res.code, res.ended), ("REPEAT_STOP", true));
    assert_eq!(r.s.phase(), Phase::Ended);
}

#[test]
fn a_different_refusal_or_a_success_between_resets_the_repeat_guard() {
    let mut r = Rig::new();
    r.look("Notes");
    assert_eq!(r.run(click(5), Answer::Allow).code, "DELETE_REFUSED");
    assert_eq!(r.run(type_in(4, "x"), Answer::Allow).code, "SECRET_FIELD");
    assert_eq!(r.run(click(3), Answer::Allow).code, "ALLOW");
    assert_eq!(r.run(click(5), Answer::Allow).code, "DELETE_REFUSED");
    assert_eq!(r.s.phase(), Phase::Active);
}

#[test]
fn declining_the_same_ask_twice_stops_too() {
    let mut r = Rig::new();
    r.look("Notes");
    assert_eq!(r.run(click(2), Answer::Decline).code, "DECLINED");
    assert_eq!(r.run(click(2), Answer::Decline).code, "REPEAT_STOP");
}

#[test]
fn a_suspected_noop_twice_stops_the_session() {
    let mut r = Rig::new();
    r.d.push_effect(Effect::SuspectedNoop);
    r.d.push_effect(Effect::SuspectedNoop);
    r.look("Notes");
    assert_eq!(r.run(click(3), Answer::Allow).code, "ALLOW");
    r.look("Notes");
    let res = r.run(click(3), Answer::Allow);
    assert_eq!((res.code, res.ended, res.effect), ("REPEAT_STOP", true, Some(Effect::SuspectedNoop)));
}

// ----- uncertain outcomes, timeouts, crashes -----

#[test]
fn a_point_sends_no_input_and_the_pointer_gets_the_centre_of_the_element() {
    // ADR-070
    let mut spec = super::tests_fresh::spec();
    {
        let els = &mut spec.windows[0].elements;
        els.iter_mut().find(|e| e.id == 2).unwrap().frame = Some([100, 200, 40, 20]);
        els.iter_mut().find(|e| e.id == 1).unwrap().frame = Some([-300, 50, 10, 10]); // a second display at negative x
    }
    let mut r = super::tests_fresh::Rig::new();
    r.d = FakeDriver::new(spec).unwrap();
    r.run(json!({"kind": "look", "app": "Calculator"}));
    let point = Action::parse(&json!({"kind": "point", "element": 2, "label": "Multiply", "shape": "box"})).unwrap();
    let proposal = r.s.propose(&point, &mut r.d);
    let target = r.s.pointer_for(&proposal, Answer::Allow).expect("a framed element gets a pointer");
    assert_eq!((target.x, target.y, target.w, target.h, target.kind), (120.0, 210.0, 40, 20, "point"));
    assert_eq!((target.label.as_deref(), target.shape.as_deref()), (Some("Multiply"), Some("box")));
    let done = r.s.execute(proposal, Answer::Allow, &mut r.d);
    assert_eq!((done.verdict, done.code, done.effect), (Verdict::Allowed, "ALLOW", None));
    assert_eq!(r.d.input_calls(), 0, "a point never reaches the input path of the driver");
    // An input on a framed element gets its own kind. A negative position is kept.
    let click = Action::parse(&json!({"kind": "click", "element": 1})).unwrap();
    let proposal = r.s.propose(&click, &mut r.d);
    let target = r.s.pointer_for(&proposal, Answer::Allow).unwrap();
    assert_eq!((target.x, target.y, target.kind, target.label), (-295.0, 55.0, "click", None));
    // No frame, no pointer. A declined ask gets none. A key and a look get none.
    let unframed = Action::parse(&json!({"kind": "click", "element": 3})).unwrap();
    let proposal = r.s.propose(&unframed, &mut r.d);
    assert!(r.s.pointer_for(&proposal, Answer::Allow).is_none(), "Orbit never guesses a place");
    let key = Action::parse(&json!({"kind": "key", "keys": ["return"]})).unwrap();
    let proposal = r.s.propose(&key, &mut r.d);
    assert!(r.s.pointer_for(&proposal, Answer::Allow).is_none());
    let risky = Action::parse(&json!({"kind": "click", "element": 5})).unwrap(); // "Delete"
    let proposal = r.s.propose(&risky, &mut r.d);
    assert!(r.s.pointer_for(&proposal, Answer::Decline).is_none(), "a refused action never moves the pointer");
}

#[test]
fn a_point_action_is_parsed_with_strict_fields() {
    let ok = |v: Value| Action::parse(&v);
    assert_eq!(ok(json!({"kind": "point", "element": 3})), Ok(Action::Point { element: 3, label: None, shape: None }));
    assert_eq!(
        ok(json!({"kind": "point", "element": 3, "label": " Settings ", "shape": "ring"})),
        Ok(Action::Point { element: 3, label: Some("Settings".into()), shape: Some("ring".into()) })
    );
    assert!(ok(json!({"kind": "point"})).is_err(), "an element is needed");
    assert!(ok(json!({"kind": "point", "element": 3, "label": "x".repeat(61)})).is_err());
    assert!(ok(json!({"kind": "point", "element": 3, "label": "a\nb"})).is_err());
    assert!(ok(json!({"kind": "point", "element": 3, "label": "  "})).is_err());
    assert!(ok(json!({"kind": "point", "element": 3, "shape": "star"})).is_err());
    assert!(ok(json!({"kind": "point", "element": 3, "text": "x"})).is_err(), "no other field");
    assert!(!Action::Point { element: 1, label: None, shape: None }.is_input(), "a point is no input");
}

#[test]
fn a_look_of_an_app_with_no_window_says_no_window_and_a_later_look_works() {
    let mut r = Rig::new();
    r.d.push_look_error(DriverError::NoWindow);
    let res = r.look("Notes");
    assert_eq!((res.verdict, res.code), (Verdict::Denied, "NO_WINDOW"));
    assert!(!res.ended, "the first refusal is not final");
    assert_eq!(r.look("Notes").code, "ALLOW", "the owner made a window: the next look works");
}

#[test]
fn an_unverifiable_effect_refuses_inputs_until_a_fresh_look() {
    let mut r = Rig::new();
    r.d.push_effect(Effect::Unverifiable);
    r.look("Notes");
    assert_eq!(r.run(click(3), Answer::Allow).effect, Some(Effect::Unverifiable));
    // ADR-060: the fresh look of the same call clears the uncertainty. If that look fails, the input stays refused (tests_fresh.rs).
    assert!(!r.s.is_uncertain());
    r.d.push_look_error(DriverError::NoWindow);
    r.d.push_effect(Effect::Unverifiable);
    assert_eq!(r.run(click(3), Answer::Allow).effect, Some(Effect::Unverifiable));
    assert!(r.s.is_uncertain());
    assert_eq!(r.run(click(3), Answer::Allow).code, "UNCERTAIN_OUTCOME");
    assert_eq!(r.d.input_calls(), 2, "the refused inputs never reached the driver");
    assert_eq!(r.look("Notes").code, "ALLOW");
    assert!(!r.s.is_uncertain());
    assert_eq!(r.run(click(3), Answer::Allow).effect, Some(Effect::Confirmed));
}

#[test]
fn a_timeout_never_replays_the_input() {
    let mut r = Rig::new();
    r.d.push_error(DriverError::Timeout);
    r.look("Notes");
    let res = r.run(click(3), Answer::Allow);
    assert_eq!((res.verdict, res.code), (Verdict::DriverFailed, "UNCERTAIN_OUTCOME"));
    assert_eq!(r.d.input_calls(), 1);
    assert_eq!(r.run(click(3), Answer::Allow).code, "UNCERTAIN_OUTCOME");
    assert_eq!(r.d.input_calls(), 1, "no replay");
    assert_eq!(r.look("Notes").code, "ALLOW");
    assert_eq!(r.run(click(3), Answer::Allow).code, "ALLOW", "only a new proposal after a new look runs");
    assert_eq!(r.d.input_calls(), 2);
}

#[test]
fn a_crash_never_replays_and_bumps_the_generation() {
    let mut r = Rig::new();
    r.d.push_error(DriverError::Crash);
    r.look("Notes");
    let before = crate::driver::Driver::generation(&r.d);
    let res = r.run(type_in(1, "hi"), Answer::Allow);
    assert_eq!(res.verdict, Verdict::DriverFailed);
    assert_eq!(r.d.input_calls(), 1);
    assert_eq!(crate::driver::Driver::generation(&r.d), before + 1);
    assert_eq!(r.run(type_in(1, "hi"), Answer::Allow).code, "UNCERTAIN_OUTCOME");
    assert_eq!(r.d.input_calls(), 1);
}

#[test]
fn a_set_cancel_flag_runs_nothing() {
    let mut r = Rig::new();
    r.look("Notes");
    r.s.cancel_handle().set();
    let res = r.run(click(3), Answer::Allow);
    assert_eq!((res.verdict, res.code), (Verdict::Denied, "HALTED"));
    assert_eq!(r.d.input_calls(), 0);
}

#[test]
fn the_fake_driver_stops_on_a_set_cancel_flag() {
    use crate::driver::{Cancel, Driver, Target};
    let mut d = FakeDriver::new(spec()).unwrap();
    let app = d.resolve_app("Notes").unwrap();
    let cancel = Cancel::default();
    cancel.set();
    assert_eq!(d.look(&app, &cancel), Err(DriverError::Cancelled));
    let t = Target { app, window_id: Some(1) };
    assert_eq!(d.act(&t, &Action::Click { element: 1 }, &cancel), Err(DriverError::Cancelled));
}

// ----- stale snapshots, generation, binding, halt -----

#[test]
fn an_invented_element_and_acting_before_a_look_are_refused() {
    let mut r = Rig::new();
    assert_eq!(r.run(click(1), Answer::Allow).code, "STALE_SNAPSHOT");
    r.look("Notes");
    assert_eq!(r.run(click(99), Answer::Allow).code, "STALE_SNAPSHOT");
    assert_eq!(r.d.input_calls(), 0);
}

#[test]
fn a_driver_restart_invalidates_the_elements() {
    let mut r = Rig::new();
    r.look("Notes");
    r.d.restart();
    assert_eq!(r.run(click(3), Answer::Allow).code, "GENERATION_CHANGED");
    assert_eq!(r.look("Notes").code, "ALLOW");
    assert_eq!(r.run(click(3), Answer::Allow).code, "ALLOW");
}

#[test]
fn a_restart_while_the_card_is_open_refuses_after_the_answer() {
    let mut r = Rig::new();
    r.look("Notes");
    r.clock.advance(3_000);
    let p = r.s.propose(&Action::parse(&type_in(1, "hello")).unwrap(), &mut r.d);
    assert!(p.card().is_some());
    r.d.restart();
    let res = r.s.execute(p, Answer::Allow, &mut r.d);
    assert_eq!((res.verdict, res.code), (Verdict::Denied, "GENERATION_CHANGED"));
    assert_eq!(r.d.input_calls(), 0);
}

#[test]
fn a_changed_element_after_the_ask_refuses_after_the_allow() {
    let mut r = Rig::new();
    r.look("Notes");
    r.clock.advance(3_000);
    let p = r.s.propose(&Action::parse(&click(2)).unwrap(), &mut r.d);
    assert!(matches!(p.decision(), Decision::Ask { code: Code::RiskyLabel, .. }));
    // While the card is open the page changes its label and the agent looks again.
    r.d.set_label(1, 2, "Send to everyone");
    assert_eq!(r.look("Notes").code, "ALLOW");
    let res = r.s.execute(p, Answer::Allow, &mut r.d);
    assert_eq!((res.verdict, res.code), (Verdict::Denied, "PAYLOAD_CHANGED"));
    assert_eq!(r.d.input_calls(), 0);
}

#[test]
fn halt_while_the_card_is_open_refuses_the_answer() {
    let mut r = Rig::new();
    r.look("Notes");
    r.clock.advance(3_000);
    let p = r.s.propose(&Action::parse(&type_in(1, "hello")).unwrap(), &mut r.d);
    let cancel = r.s.cancel_handle();
    r.s.halt();
    assert!(cancel.is_set());
    assert_eq!(r.s.phase(), Phase::Halted);
    let res = r.s.execute(p, Answer::Allow, &mut r.d);
    assert_eq!((res.verdict, res.code), (Verdict::Denied, "HALTED"));
    assert_eq!(r.d.input_calls(), 0);
    assert_eq!(r.look("Notes").code, "HALTED");
    // A new session card makes a new session, with a fresh cancel flag.
    r.s.request_start("t2", "again", &["com.apple.notes".into()]).unwrap();
    r.s.answer_start(Answer::Allow);
    assert_eq!(r.look("Notes").code, "ALLOW");
}

#[test]
fn a_window_with_another_owner_is_dropped() {
    let mut r = Rig::new();
    let res = r.look("Spoof");
    assert_eq!((res.verdict, res.code), (Verdict::Denied, "OWNER_CHANGED"));
    assert_eq!(r.run(click(1), Answer::Allow).code, "STALE_SNAPSHOT", "no snapshot was kept");
}

#[test]
fn a_look_at_an_app_with_outside_text_taints_the_session() {
    let mut r = Rig::new();
    assert!(!r.s.is_tainted());
    r.look("Mail");
    assert!(r.s.is_tainted());
    r.look("Notes");
    assert!(r.s.is_tainted(), "escalate only: a later look does not clear it");
    r.clock.advance(3_000);
    let p = r.s.propose(&Action::parse(&type_in(1, "hello")).unwrap(), &mut r.d);
    assert!(matches!(p.decision(), Decision::Ask { code: Code::TaintedInput, .. }));
}

// ----- task allow, off by default -----

fn task_cfg(on: bool) -> Config {
    Config { limits: Limits { task_allow: on, ..Limits::default() }, ..Config::default() }
}

#[test]
fn a_task_allow_does_nothing_in_the_default_config() {
    let mut r = Rig::new();
    r.look("Notes");
    assert_eq!(r.run(json!({"kind": "key", "keys": ["return"]}), Answer::AllowTask).code, "RISKY_KEY");
    r.clock.advance(3_000);
    let p = r.s.propose(&Action::parse(&json!({"kind": "key", "keys": ["return"]})).unwrap(), &mut r.d);
    assert!(matches!(p.decision(), Decision::Ask { .. }), "still asks");
}

#[test]
fn a_task_allow_in_an_enabled_config_ends_on_taint() {
    let mut r = Rig::with(task_cfg(true));
    r.look("Notes");
    let ret = json!({"kind": "key", "keys": ["return"]});
    assert_eq!(r.run(ret.clone(), Answer::AllowTask).code, "RISKY_KEY");
    r.clock.advance(3_000);
    let p = r.s.propose(&Action::parse(&ret).unwrap(), &mut r.d);
    assert_eq!(*p.decision(), Decision::Allow, "the second Return needs no card");
    r.s.mark_tainted();
    r.clock.advance(3_000);
    let p = r.s.propose(&Action::parse(&ret).unwrap(), &mut r.d);
    assert!(matches!(p.decision(), Decision::Ask { allow_task: false, .. }), "taint revoked the allow");
}

// ----- audit, drivers, scenarios -----

#[test]
fn audit_rows_never_hold_typed_text_labels_or_the_goal() {
    let mut r = Rig::new();
    r.look("Notes");
    r.run(type_in(1, "zebra-llama-quokka"), Answer::Allow);
    r.run(click(2), Answer::Decline);
    r.run(click(5), Answer::Allow);
    r.run(type_in(4, "pwned-by-nobody"), Answer::Allow);
    r.run(json!({"kind": "key", "keys": ["cmd", "q"]}), Answer::Allow);
    r.s.reject_unparsed();
    let json = r.s.audit().to_json();
    for forbidden in ["zebra", "quokka", "pwned", "Send", "Delete", "Bold", "Body", "Pass", "test goal"] {
        assert!(!json.contains(forbidden), "audit holds `{forbidden}`: {json}");
    }
    assert!(json.contains("\"app\":\"Notes\"") && json.contains("TYPED_TEXT") && json.contains("BAD_ACTION"));
    let rows = r.s.audit().rows();
    assert_eq!(rows.len(), 7);
    assert!(rows.windows(2).all(|w| w[0].step < w[1].step));
}

#[test]
fn dry_run_posts_nothing_and_records_kinds_only() {
    let clock = ManualClock::default();
    let mut s = Session::new(Config::default(), Box::new(clock.clone()));
    s.request_start("t", "g", &["com.apple.notes".into()]).unwrap();
    s.answer_start(Answer::Allow);
    let mut d = DryRun::new(FakeDriver::new(spec()).unwrap());
    for (v, answer) in [(json!({"kind": "look", "app": "Notes"}), Answer::NoAnswer), (type_in(1, "hello"), Answer::Allow)] {
        clock.advance(3_000);
        let res = s.step(&Action::parse(&v).unwrap(), &mut d, &mut |_| answer);
        if v["kind"] == "type" {
            assert_eq!(res.effect, Some(Effect::DryRun));
        }
    }
    assert_eq!(d.recorded(), ["type"]);
    assert_eq!(d.inner().input_calls(), 0, "the inner driver never acted");
}

#[test]
fn the_fake_driver_loads_effects_from_json() {
    let mut s = spec();
    s.script = vec![json!("confirmed"), json!("partial"), json!("unverifiable"), json!("suspected_noop"), json!("refused"), json!({"error": "timeout"})];
    assert!(FakeDriver::new(s.clone()).is_ok());
    s.script = vec![json!("exploded")];
    assert!(FakeDriver::new(s).is_err());
}

#[test]
fn the_example_scenarios_give_the_expected_codes() {
    let codes = |text: &str| crate::sim::run(text).unwrap().rows.iter().map(|r| r.code).collect::<Vec<_>>();
    assert_eq!(codes(include_str!("../scenarios/notes_typing.json")), ["ALLOW", "ALLOW", "TYPED_TEXT", "ALLOW", "ALLOW"]);
    assert_eq!(
        codes(include_str!("../scenarios/refusals.json")),
        ["APP_BLOCKED", "BROWSER_DENIED", "APP_NO_IDENTITY", "ALLOW", "SECRET_FIELD", "DELETE_REFUSED", "KEY_DELETE_CHORD", "TEXT_LOOKS_SECRET", "KEY_SESSION_END"]
    );
    assert_eq!(codes(include_str!("../scenarios/decline_halt.json")), ["ALLOW", "DECLINED", "NO_ANSWER", "HALTED", "HALTED"]);
    for text in [include_str!("../scenarios/refusals.json"), include_str!("../scenarios/decline_halt.json")] {
        assert_eq!(crate::sim::run(text).unwrap().input_calls, 0, "no refused action reached the driver");
    }
}

#[test]
fn every_session_level_code_is_shown() {
    // The policy test proves the decide-level codes. These are the session-level ones.
    let mut seen = std::collections::BTreeSet::new();
    let mut fresh = Session::new(Config::default(), Box::new(ManualClock::default()));
    seen.insert(fresh.request_start("x", "g", &["a".into()]).unwrap().code.as_str());
    let mut r = Rig::new();
    seen.insert(r.look("Spoof").code);
    r.s.reject_unparsed();
    seen.insert(r.s.audit().rows().last().unwrap().code);
    r.look("Notes");
    seen.insert(r.run(type_in(1, "x"), Answer::NoAnswer).code);
    seen.insert(r.run(click(2), Answer::Decline).code);
    seen.insert(r.run(click(2), Answer::Decline).code);
    seen.insert(Code::DuplicateWrite.as_str()); // exercised in changed_text_is_evidence_only_and_uncertain_writes_need_a_look
    seen.insert(Code::PayloadChanged.as_str()); // shown in a_changed_element_after_the_ask_refuses_after_the_allow
    seen.insert(Code::NoWindow.as_str()); // shown in a_look_of_an_app_with_no_window_says_no_window_and_a_later_look_works
    for c in crate::tests_policy::SESSION_LEVEL {
        assert!(seen.contains(c.as_str()), "{} not shown", c.as_str());
    }
}

#[test]
fn a_proposal_cannot_survive_the_time_cap_while_waiting_for_approval() {
    let mut r = Rig::with(Config { limits: Limits { max_session_ms: 10 * 60_000, ..Limits::default() }, ..Config::default() });
    let action = Action::parse(&json!({"kind":"look","app":"Other"})).unwrap();
    let proposal = r.s.propose(&action,&mut r.d);
    assert!(matches!(proposal.decision(),Decision::Ask{..}));
    r.clock.advance(10 * 60_000 + 1);
    assert!(r.s.time_limit_reached());
    let result = r.s.execute(proposal,Answer::Allow,&mut r.d);
    assert_eq!(result.code,"TIME_CAP");
    assert!(result.elements.is_empty()); assert_eq!(r.d.look_calls(),0);
}

// ----- stage 5: fixture lock and live confirmation (ADR-053) -----

fn lock_cfg(bundle: &str) -> Config {
    Config { target_lock: Some(vec![bundle.to_lowercase()]), confirm_inputs: true, ..Config::default() }
}

#[test]
fn the_lock_refuses_a_non_fixture_app_before_the_card_and_posts_nothing() {
    let mut r = Rig::with(lock_cfg("org.example.orbit.screenfixture"));
    let seen = std::cell::Cell::new(0);
    r.clock.advance(3_000);
    let a = Action::parse(&json!({"kind": "look", "app": "Notes"})).unwrap();
    let res = r.s.step(&a, &mut r.d, &mut |_| {
        seen.set(seen.get() + 1);
        Answer::Allow
    });
    assert_eq!((res.verdict, res.code), (Verdict::Denied, "TARGET_LOCKED"));
    assert_eq!(seen.get(), 0, "no card");
    assert_eq!(r.d.input_calls(), 0);
    assert_eq!(r.d.look_calls(), 0, "the window was never read");
}

#[test]
fn live_confirmation_makes_every_input_ask_through_the_session() {
    // The lock names Notes here only so that the plain click is reachable. Every input still asks.
    let mut r = Rig::with(lock_cfg("com.apple.notes"));
    r.look("Notes");
    let res = r.run(click(3), Answer::Decline);
    assert_eq!((res.verdict, res.code), (Verdict::OwnerDeclined, "DECLINED"));
    assert_eq!(r.d.input_calls(), 0);
    let res = r.run(click(3), Answer::Allow);
    assert_eq!(res.verdict, Verdict::OwnerAllowed);
    assert_eq!(r.d.input_calls(), 1);
}
