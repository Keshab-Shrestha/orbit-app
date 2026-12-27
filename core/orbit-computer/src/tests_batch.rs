//! ADR-060 tests for the checked batch. Fake driver only. No input reaches the Mac.
use super::tests_fresh::Rig;
use crate::driver::{DriverError, Effect, FakeDriver, FakeText};
use crate::session::*;
use serde_json::{Value, json};

fn spec(steps: Value) -> BatchSpec {
    BatchSpec::parse(&json!({"kind": "batch", "steps": steps})).expect("batch parses")
}

fn run(r: &mut Rig, steps: Value) -> BatchResult {
    let b = spec(steps);
    r.s.run_batch(&b, &mut r.d)
}

fn result_text(value: &'static str) -> impl FnOnce(&mut crate::driver::FakeSpec) + Send {
    move |s| s.windows[0].texts = vec![FakeText { label: "Result".into(), value: value.into() }]
}

#[test]
fn a_calculator_batch_runs_every_step_checks_the_result_and_returns_the_final_window() {
    let mut r = Rig::new();
    r.d.push_change(|_| {});
    r.d.push_change(|_| {});
    r.d.push_change(result_text("49"));
    let out = run(
        &mut r,
        json!([{"kind": "click", "element": 1}, {"kind": "click", "element": 2}, {"kind": "click", "element": 3, "expect": {"label": "result", "value": "49"}}]),
    );
    assert_eq!(out.stopped, None);
    assert_eq!(out.reports.iter().map(|s| (s.kind, s.decision, s.expect_ok)).collect::<Vec<_>>(), [("click", "allowed", None), ("click", "allowed", None), ("click", "allowed", Some(true))]);
    assert_eq!(r.d.input_calls(), 3);
    assert_eq!(out.texts.iter().map(|t| t.value.as_str()).collect::<Vec<_>>(), ["49"]);
    assert_eq!(out.elements.len(), 6);
    assert_eq!(out.last.refresh, Refresh::Done);
    // Each step is its own audit row with its own timing: one look, then three clicks.
    let kinds: Vec<&str> = r.s.audit().rows().iter().map(|a| a.kind).collect();
    assert_eq!(kinds, ["look", "click", "click", "click"]);
    assert!(r.s.audit().rows().iter().skip(1).all(|a| a.driver_ms.is_some() && a.step_ms.is_some()));
}

#[test]
fn a_failed_expect_stops_the_batch_after_the_step_that_failed() {
    let mut r = Rig::new();
    r.d.push_change(result_text("48"));
    let out = run(&mut r, json!([{"kind": "click", "element": 1, "expect": {"label": "Result", "value": "49"}}, {"kind": "click", "element": 2}]));
    assert_eq!((out.stopped, out.reports.len(), out.reports[0].expect_ok), (Some("expect_failed"), 1, Some(false)));
    assert_eq!(r.d.input_calls(), 1, "the second step never ran");
    assert_eq!(out.texts[0].value, "48", "the model sees the real result");
}

#[test]
fn a_noop_a_refusal_and_a_crash_stop_the_batch_and_nothing_is_replayed() {
    let mut r = Rig::new();
    r.d.push_effect(Effect::SuspectedNoop);
    let out = run(&mut r, json!([{"kind": "click", "element": 1}, {"kind": "click", "element": 2}]));
    assert_eq!((out.stopped, r.d.input_calls()), (Some("noop"), 1));

    let mut r = Rig::new();
    let out = run(&mut r, json!([{"kind": "click", "element": 1}, {"kind": "type", "element": 4, "text": "x"}, {"kind": "click", "element": 2}]));
    assert_eq!((out.stopped, out.reports[1].code, r.d.input_calls()), (Some("refused"), "SECRET_FIELD", 1));

    let mut r = Rig::new();
    r.d.push_effect(Effect::Confirmed);
    r.d.push_error(DriverError::Crash);
    let out = run(&mut r, json!([{"kind": "click", "element": 1}, {"kind": "click", "element": 2}, {"kind": "click", "element": 3}]));
    assert_eq!((out.stopped, out.last.verdict), (Some("refused"), Verdict::DriverFailed));
    assert_eq!(r.d.input_calls(), 2, "the crashed input was sent once and never again");
}

#[test]
fn a_window_that_changes_stops_the_batch_before_the_next_step() {
    let mut r = Rig::new();
    r.d.push_change(|s| s.windows[0].elements[1].label = "Divide".into());
    let out = run(&mut r, json!([{"kind": "click", "element": 1}, {"kind": "click", "element": 2}]));
    assert_eq!((out.stopped, out.reports.len(), r.d.input_calls()), (Some("window_changed"), 1, 1));
    assert_eq!(out.elements[1].label, "Divide", "the final window shows the change");
}

#[test]
fn a_fresh_look_that_the_policy_refuses_stops_the_batch() {
    let mut r = Rig::new();
    r.d.push_change(|s| s.windows[0].title = "Macintosh HD".into());
    let out = run(&mut r, json!([{"kind": "click", "element": 1}, {"kind": "click", "element": 2}]));
    assert_eq!((out.stopped, r.d.input_calls()), (Some("no_fresh_look"), 1));
    assert_eq!(out.last.refresh, Refresh::Failed("ROOT_DIR"));
    assert!(out.elements.is_empty());
}

#[test]
fn an_approved_batch_stops_before_delete_even_when_it_is_the_last_action() {
    for steps in [
        json!([{"kind": "click", "element": 1}, {"kind": "click", "element": 5}, {"kind": "click", "element": 2}]),
        json!([{"kind": "click", "element": 1}, {"kind": "click", "element": 5}]),
    ] {
        let mut r = Rig::new();
        let out = run(&mut r, steps);
        assert_eq!((out.stopped, out.reports.len(), r.d.input_calls()), (Some("needs_owner"), 1, 1));
        assert_eq!(out.last.code, "ALLOW");
    }
}

#[test]
fn a_step_that_needs_the_owner_is_not_run_and_opens_no_card() {
    let mut r = Rig::new();
    // An unapproved session: typed text asks. The batch does not ask. It stops with no input and no decline.
    let clock = ManualClock::default();
    let mut s = Session::new(Config::default(), Box::new(clock));
    s.request_start("t2", "g", &["com.apple.calculator".into()]).unwrap();
    s.answer_start(Answer::Allow);
    let look = crate::action::Action::parse(&json!({"kind": "look", "app": "Calculator"})).unwrap();
    s.step(&look, &mut r.d, &mut |_| Answer::NoAnswer);
    let out = s.run_batch(&spec(json!([{"kind": "click", "element": 1}, {"kind": "type", "element": 6, "text": "hi"}])), &mut r.d);
    assert_eq!(out.stopped, Some("needs_owner"));
    assert_eq!((out.reports.len(), out.last.code, r.d.input_calls()), (1, "ALLOW", 1));
    assert_eq!(s.declines(), 0);
}

#[test]
fn a_halted_session_runs_no_step() {
    let mut r = Rig::new();
    r.s.halt();
    let out = run(&mut r, json!([{"kind": "click", "element": 1}]));
    assert_eq!((out.stopped, out.reports.len(), r.d.input_calls()), (Some("halt"), 0, 0));
}

#[test]
fn a_cancel_during_a_step_ends_the_batch() {
    let mut r = Rig::new();
    let cancel = r.s.cancel_handle();
    r.d.push_change(move |_| cancel.set());
    let out = run(&mut r, json!([{"kind": "click", "element": 1}, {"kind": "click", "element": 2}]));
    assert_eq!(r.d.input_calls(), 1);
    assert!(matches!(out.stopped, Some("no_fresh_look" | "halt")), "{:?}", out.stopped);
}

#[test]
fn the_batch_accepts_long_plans_and_checks_every_step() {
    let parse = |v: Value| BatchSpec::parse(&v).map(|b| b.steps.len());
    let click = json!({"kind": "click", "element": 1});
    assert_eq!(parse(json!({"kind": "batch", "steps": [click.clone()]})), Ok(1));
    assert_eq!(parse(json!({"kind": "batch", "steps": vec![click.clone(); 8]})), Ok(8));
    assert_eq!(parse(json!({"kind": "batch", "steps": vec![click.clone(); 512]})), Ok(512));
    assert!(parse(json!({"kind": "batch", "steps": []})).is_err());
    assert!(parse(json!({"kind": "batch"})).is_err());
    assert!(parse(json!({"kind": "batch", "steps": [click.clone()], "extra": 1})).is_err());
    for bad in [json!({"kind": "look", "app": "x"}), json!({"kind": "open", "app": "x"}), json!({"kind": "scroll", "dy": 1}), json!({"kind": "batch", "steps": []}), json!({"kind": "click"})] {
        assert!(parse(json!({"kind": "batch", "steps": [bad]})).is_err());
    }
    let expect = |e: Value| parse(json!({"kind": "batch", "steps": [{"kind": "click", "element": 1, "expect": e}]}));
    assert_eq!(expect(json!({"label": "R", "value": "1"})), Ok(1));
    assert!(expect(json!({"label": "R"})).is_err());
    assert!(expect(json!({"label": "R", "value": "x".repeat(81)})).is_err());
    assert!(expect(json!({"label": "R", "value": "1", "x": 1})).is_err());
    assert!(expect(json!("Result=1")).is_err());
}

#[test]
fn an_unfocused_wallet_button_is_no_secret_focus_but_an_unfocused_password_text_field_is() {
    // ADR-068: a browser has a "Wallet" button. It takes no typed text, so a key must not be refused because of it.
    let mut spec = super::tests_fresh::spec();
    spec.windows[0].focused = None;
    let el = spec.windows[0].elements.iter_mut().find(|e| e.id == 4).unwrap();
    el.role = "AXPopUpButton".into();
    el.label = "Wallet".into();
    let mut r = Rig::new();
    r.d = FakeDriver::new(spec.clone()).unwrap();
    r.run(json!({"kind": "look", "app": "Calculator"}));
    assert_eq!(r.run_with(json!({"kind": "key", "keys": ["return"]}), Answer::Allow).verdict, Verdict::OwnerAllowed);
    // The same label on a text field still blocks a key: the focus is unknown and a secret field is there.
    let el = spec.windows[0].elements.iter_mut().find(|e| e.id == 4).unwrap();
    el.role = "AXTextField".into();
    el.label = "Password".into();
    let mut r = Rig::new();
    r.d = FakeDriver::new(spec).unwrap();
    r.run(json!({"kind": "look", "app": "Calculator"}));
    assert_eq!(r.run(json!({"kind": "key", "keys": ["return"]})).code, "SECRET_FOCUS");
}

#[test]
fn the_focus_rule_refuses_an_unseen_secure_field_and_allows_a_plain_window() {
    // ADR-060: no focused element is known. A secure field might hold the focus, so a key or a type with no element is refused.
    let mut spec = super::tests_fresh::spec();
    spec.windows[0].focused = None;
    let mut r = Rig::new();
    r.d = FakeDriver::new(spec.clone()).unwrap();
    r.run(json!({"kind": "look", "app": "Calculator"}));
    assert_eq!(r.run(json!({"kind": "key", "keys": ["return"]})).code, "SECRET_FOCUS");
    assert_eq!(r.run(json!({"kind": "type", "element": 6, "text": "x"})).code, "ALLOW", "a named plain field is fine");
    let mut r = Rig::new();
    r.d = FakeDriver::new(spec.clone()).unwrap();
    r.run(json!({"kind": "look", "app": "Calculator"}));
    assert_eq!(r.run(json!({"kind": "type", "text": "x"})).code, "SECRET_FOCUS");
    spec.windows[0].elements.retain(|e| e.id != 4);
    let mut r = Rig::new();
    r.d = FakeDriver::new(spec).unwrap();
    r.run(json!({"kind": "look", "app": "Calculator"}));
    assert_eq!(r.run_with(json!({"kind": "key", "keys": ["return"]}), Answer::Allow).verdict, Verdict::OwnerAllowed);
    assert_eq!(r.run(json!({"kind": "type", "text": "x"})).code, "ALLOW");
}

// ----- ADR-072: steps by label -----

fn labels_run(r: &mut Rig, steps: Value) -> BatchResult {
    run(r, steps)
}

#[test]
fn a_batch_names_its_targets_by_label_and_finds_them_in_the_window_at_each_step() {
    let mut r = Rig::new();
    let out = labels_run(&mut r, json!([{"kind": "click", "label": "7"}, {"kind": "click", "label": " equals ", "role": "button"}]));
    assert_eq!(out.stopped, None);
    assert_eq!(out.reports.iter().map(|x| x.code).collect::<Vec<_>>(), ["ALLOW", "ALLOW"]);
    assert_eq!(r.d.input_calls(), 2, "both clicks ran");
}

#[test]
fn a_label_that_is_missing_or_shared_stops_the_batch_before_any_input() {
    let mut r = Rig::new();
    let none = labels_run(&mut r, json!([{"kind": "click", "label": "Nope"}]));
    assert_eq!((none.stopped, none.reports.len(), r.d.input_calls()), (Some("no_match"), 0, 0));
    // Two elements named "7": Orbit does not pick one.
    let mut spec = super::tests_fresh::spec();
    spec.windows[0].elements.push(crate::driver::FakeElement { id: 7, role: "AXStaticText".into(), label: "7".into(), frame: None });
    let mut r = Rig::new();
    r.d = FakeDriver::new(spec).unwrap();
    r.run(json!({"kind": "look", "app": "Calculator"}));
    let many = labels_run(&mut r, json!([{"kind": "click", "label": "7"}]));
    assert_eq!((many.stopped, r.d.input_calls()), (Some("ambiguous"), 0));
    // A role narrows it to the one button.
    let one = labels_run(&mut r, json!([{"kind": "click", "label": "7", "role": "AXButton"}]));
    assert_eq!((one.stopped, r.d.input_calls()), (None, 1));
}

#[test]
fn a_label_step_goes_through_the_same_policy_as_an_element_step() {
    // The secure field is found by its label, and the policy still refuses to type into it.
    let mut r = Rig::new();
    let out = labels_run(&mut r, json!([{"kind": "type", "label": "Pass", "text": "hello"}]));
    assert_eq!((out.stopped, r.d.input_calls()), (Some("refused"), 0));
    assert_eq!(out.last.code, "SECRET_FIELD");
}

#[test]
fn a_step_names_its_target_by_element_or_by_label_and_nothing_else() {
    let parse = |step: Value| BatchSpec::parse(&json!({"kind": "batch", "steps": [step]}));
    assert!(parse(json!({"kind": "click", "label": "OK"})).is_ok());
    assert!(parse(json!({"kind": "type", "label": "Name", "text": "x"})).is_ok());
    assert!(parse(json!({"kind": "set_value", "label": "Name", "value": "x"})).is_ok());
    assert_eq!(parse(json!({"kind": "click", "label": "OK", "element": 3})), Err(crate::action::ParseError::BadTarget));
    assert!(parse(json!({"kind": "key", "keys": ["return"], "label": "OK"})).is_err(), "a key has no target");
    assert!(parse(json!({"kind": "click", "role": "button"})).is_err(), "a role needs a label");
    assert!(parse(json!({"kind": "click", "label": "  "})).is_err());
    assert!(parse(json!({"kind": "click", "label": "x".repeat(81)})).is_err());
    assert!(parse(json!({"kind": "click", "label": "a\nb"})).is_err());
    assert!(parse(json!({"kind": "click", "label": 3})).is_err());
}

#[test]
fn a_focus_that_the_look_dropped_is_a_secret_focus() {
    // `parse_snapshot` keeps a focused row past MAX_ELEMENTS or with an over-long label as `focused`, outside `elements`.
    // A key or a type with no element goes to it unseen, so it is refused. A named plain field is still fine.
    let mut spec = super::tests_fresh::spec();
    spec.windows[0].elements.retain(|e| e.id != 4);
    spec.windows[0].focused = Some(300);
    let mut r = Rig::new();
    r.d = FakeDriver::new(spec.clone()).unwrap();
    r.run(json!({"kind": "look", "app": "Calculator"}));
    assert_eq!(r.run(json!({"kind": "key", "keys": ["return"]})).code, "SECRET_FOCUS");
    assert_eq!(r.run(json!({"kind": "type", "element": 6, "text": "x"})).code, "ALLOW");
    let mut r = Rig::new();
    r.d = FakeDriver::new(spec.clone()).unwrap();
    r.run(json!({"kind": "look", "app": "Calculator"}));
    assert_eq!(r.run(json!({"kind": "type", "text": "x"})).code, "SECRET_FOCUS");
    // Unchanged: a kept, focused plain text field takes a key and a type.
    spec.windows[0].focused = Some(6);
    let mut r = Rig::new();
    r.d = FakeDriver::new(spec).unwrap();
    r.run(json!({"kind": "look", "app": "Calculator"}));
    assert_eq!(r.run_with(json!({"kind": "key", "keys": ["return"]}), Answer::Allow).verdict, Verdict::OwnerAllowed);
    assert_eq!(r.run(json!({"kind": "type", "text": "x"})).code, "ALLOW");
}

#[test]
fn long_plan_keeps_fresh_looks_and_stops_before_owner_only_work() {
    let mut r = Rig::new();
    let mut steps = Vec::new();
    for i in 0..150 {
        r.d.push_change(move |s| s.windows[0].texts[0].value = i.to_string());
        steps.push(json!({"kind":"click","label":"7"}));
    }
    steps.push(json!({"kind":"click","label":"Delete"}));
    steps.push(json!({"kind":"click","label":"7"}));
    let out = run(&mut r, Value::Array(steps));
    assert_eq!((out.stopped, out.reports.len(), r.d.input_calls()), (Some("needs_owner"), 150, 150));
    assert_eq!(r.s.audit().rows().len(), 151);
    assert_eq!(out.texts[0].value, "149");
}

#[test]
fn slow_batches_yield_between_inputs_and_leave_the_session_active() {
    let mut r = Rig::new();
    let clock = r.clock.clone();
    r.d.push_change(move |_| clock.advance(30_000));
    let out = run(&mut r, json!([{"kind":"click","element":1},{"kind":"click","element":2}]));
    assert_eq!((out.stopped, out.reports.len(), r.d.input_calls()), (Some("yield"), 1, 1));
    assert_eq!(r.s.phase(), crate::policy::Phase::Active);
    assert_eq!(run(&mut r, json!([{"kind":"click","element":2}])).stopped, None);
    assert_eq!(r.d.input_calls(), 2);
}

#[test]
fn cancellation_during_a_long_plan_never_reaches_the_next_input() {
    let mut r = Rig::new();
    let cancel = r.s.cancel_handle();
    for i in 0..10 {
        r.d.push_change(move |s| s.windows[0].texts[0].value = i.to_string());
    }
    r.d.push_change(move |_| cancel.set());
    let out = run(&mut r, json!(vec![json!({"kind":"click","element":1}); 30]));
    assert!(out.stopped.is_some());
    assert_eq!(r.d.input_calls(), 11);
}

#[test]
fn guarded_batches_return_the_window_before_continuing() {
    let mut r = Rig::new();
    for i in 0..12 {
        r.d.push_change(move |s| s.windows[0].texts[0].value = i.to_string());
    }
    let raw = json!({"kind":"batch","screen_guard":true,"steps":vec![json!({"kind":"click","label":"7"});12]});
    let out = r.s.run_batch(&BatchSpec::parse(&raw).unwrap(), &mut r.d);
    assert_eq!((out.stopped, out.reports.len(), r.d.input_calls()), (Some("yield"), 8, 8));
    assert_eq!(out.texts[0].value, "7");
    assert_eq!(r.s.phase(), crate::policy::Phase::Active);
}

#[test]
fn replay_requires_every_label_and_stops_at_the_first_unverified_or_protected_input() {
    let mut r = Rig::new();
    let click = json!({"kind":"click","label":"7"});
    for second in
        [json!({"kind":"click","label":"absent"}), json!({"kind":"type","label":"Name","text":"Ada"}), json!({"kind":"click","element":2})]
    {
        assert!(!r.s.prepare_replay(&mut spec(json!([click, second]))));
    }
    assert_eq!(r.d.input_calls(), 0);
    let mut b = spec(json!([click,{"kind":"click","label":"Multiply"}]));
    assert!(r.s.prepare_replay(&mut b));
    r.d.push_effect(Effect::Unverifiable);
    let out = r.s.run_batch(&b, &mut r.d);
    assert_eq!((out.stopped, r.d.input_calls()), (Some("unverified"), 1));
    assert!(!r.s.prepare_replay(&mut b));
    let mut r = Rig::new();
    let mut b = spec(json!([click,{"kind":"click","label":"Multiply","role":"AXButton"}]));
    assert!(r.s.prepare_replay(&mut b));
    r.d.push_change(|s| s.windows[0].elements[5].label = "Multiply".into());
    let out = r.s.run_batch(&b, &mut r.d);
    assert_eq!((out.stopped, r.d.input_calls()), (Some("window_changed"), 1));
    let mut r = Rig::new();
    let mut b = spec(json!([click,{"kind":"click","label":"Delete"}]));
    assert!(r.s.prepare_replay(&mut b));
    let out = r.s.run_batch(&b, &mut r.d);
    assert_eq!((out.stopped, r.d.input_calls()), (Some("needs_owner"), 1));
}

#[test]
fn duplicate_ids_block_automatic_inputs_in_initial_and_refreshed_windows() {
    let mut fixture = super::tests_fresh::spec();
    fixture.windows[0].elements[1].id = 1;
    let r = Rig::with_spec(fixture);
    let mut b = spec(json!([{"kind":"click","label":"7"},{"kind":"click","label":"Multiply"}]));
    assert!(r.s.instant_action("click 7").is_none());
    assert!(!r.s.prepare_replay(&mut b));
    assert_eq!(r.d.input_calls(), 0);
    let mut r = Rig::new();
    assert!(r.s.prepare_replay(&mut b));
    r.d.push_change(|s| s.windows[0].elements[1].id = 1);
    let out = r.s.run_batch(&b, &mut r.d);
    assert_eq!((out.stopped, r.d.input_calls()), (Some("window_changed"), 1));
}

#[test]
fn monitoring_counts_repeated_targets_without_storing_action_content() {
    let mut r=Rig::new();
    run(&mut r,json!([{"kind":"click","label":"7"},{"kind":"click","label":"7"},{"kind":"click","label":"Multiply"}]));
    assert_eq!(r.s.repeated_actions(),1);
}

#[test]
fn measured_latency_yields_before_the_fifth_slow_input() {
    let mut r = Rig::new();
    for _ in 0..8 {
        let clock = r.clock.clone();
        r.d.push_change(move |_| clock.advance(580));
    }
    let out = run(&mut r, json!(vec![json!({"kind":"click","element":1});8]));
    assert_eq!((out.stopped,r.d.input_calls()),(Some("yield"),4));
}

#[test]
fn changed_text_is_evidence_only_and_uncertain_writes_need_a_look() {
    let mut r = Rig::new();
    r.d.push_effect(Effect::Unverifiable);
    r.d.push_change(result_text("7"));
    let click = r.run(json!({"kind":"click","element":1}));
    assert!(click.visible_change);
    assert_eq!(click.effect,Some(Effect::Unverifiable));
    let write = json!({"kind":"type","element":6,"text":"Ada"});
    r.d.push_effect(Effect::Unverifiable);
    assert_eq!(r.run(write.clone()).effect,Some(Effect::Unverifiable));
    assert_eq!(r.run(write.clone()).code,"DUPLICATE_WRITE");
    assert_eq!(r.d.input_calls(),2);
    r.run(json!({"kind":"look","app":"Calculator"}));
    r.run(write);
    assert_eq!(r.d.input_calls(),3);
}

#[test]
fn planned_clicks_require_the_owner_window_and_new_evidence() {
    for case in ["ok","partial","stale","tainted","early","wrong_app"] {
        let mut r = Rig::new();
        if case == "wrong_app" {
            r.s = Session::new(Config::default(), Box::new(r.clock.clone()));
            r.s.request_start("t2","goal",&["org.other".into()]).unwrap();
            r.s.answer_start(Answer::Allow);
            r.s.approve_chat();
            r.run(json!({"kind":"look","app":"Calculator"}));
        }
        let window = if case == "stale" { "old".to_owned() } else { r.s.window_key().unwrap() };
        let batch = BatchSpec::parse(&json!({"kind":"batch","planner_window":window,"steps":[
            {"kind":"click","role":"AXButton","label":"7"},
            {"kind":"click","role":"AXButton","label":"Multiply","expect":{"label":"Result","value":"49"}}
        ]})).unwrap();
        if case == "tainted" { r.s.mark_tainted(); }

        if case == "partial" { r.d.push_effect(Effect::Partial); }
        r.d.push_change(result_text(if case == "early" { "49" } else { "7" }));
        r.d.push_change(result_text("49"));
        let out = r.s.run_batch(&batch,&mut r.d);
        let expected = match case { "ok" => 2, "partial" | "early" => 1, _ => 0 };
        assert_eq!(r.d.input_calls(),expected,"{case}");
        assert_eq!(out.stopped.is_none(),case=="ok");
        if case=="ok" { assert_eq!(out.reports[1].expect_ok,Some(true)); }
    }
}
