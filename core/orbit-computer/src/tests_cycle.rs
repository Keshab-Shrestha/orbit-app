//! ADR-063 tests: the repeating-cycle guard inside a session. Fake driver only. No input reaches the Mac.
use crate::policy::Phase;
use crate::tests_fresh::{Rig, click};

fn run_cycle(r: &mut Rig, times: usize) {
    for _ in 0..times {
        for n in [1, 2] {
            assert_eq!(r.run(click(n)).code, "ALLOW");
        }
    }
}

#[test]
fn three_repeats_with_an_unchanged_window_refuse_the_next_input_only() {
    let mut r = Rig::new();
    run_cycle(&mut r, 3);
    let res = r.run(click(1));
    assert_eq!((res.code, res.ended), ("CYCLE_STOP", false));
    assert_eq!(r.s.phase(), Phase::Active, "the session stays open");
    assert_eq!(r.d.input_calls(), 6, "the refused input never reached the driver");
    // A look ends the stop. The model can work on.
    assert_eq!(r.run(serde_json::json!({"kind": "look", "app": "Calculator"})).code, "ALLOW");
    assert_eq!(r.run(click(1)).code, "ALLOW");
}

#[test]
fn a_look_is_never_refused_by_the_guard() {
    let mut r = Rig::new();
    run_cycle(&mut r, 3);
    assert_eq!(r.run(serde_json::json!({"kind": "look", "app": "Calculator"})).code, "ALLOW");
}

#[test]
fn a_window_that_changes_between_repeats_is_progress() {
    let mut r = Rig::new();
    for page in 0..8 {
        for n in [1, 2] {
            r.d.set_texts(1, &[("Result", &page.to_string())]);
            assert_eq!(r.run(click(n)).code, "ALLOW");
        }
    }
    assert_eq!(r.s.phase(), Phase::Active);
}

#[test]
fn the_third_refused_input_ends_the_session() {
    let mut r = Rig::new();
    run_cycle(&mut r, 3);
    assert_eq!(r.run(click(1)).code, "CYCLE_STOP");
    assert_eq!(r.run(click(2)).code, "CYCLE_STOP");
    let res = r.run(click(1));
    assert_eq!((res.code, res.ended), ("REPEAT_STOP", true));
    assert_eq!(r.s.phase(), Phase::Ended);
}
