//! The scenario runner behind `orbit-computer-sim`. A scenario is JSON: a goal, an app scope, a fake driver fixture and steps.
//! Each step has an action, an optional scripted owner answer (`allow`, `decline`, `none`), an optional event before it
//! (`restart`, `halt`, `taint`) and a clock advance. It uses `FakeDriver` only. Nothing is posted anywhere.
use crate::action::Action;
use crate::audit::AuditRow;
use crate::driver::{FakeDriver, FakeSpec};
use crate::session::{Answer, Config, ManualClock, Session};
use serde::Deserialize;
use serde_json::Value;

const DEFAULT_ADVANCE_MS: u64 = 3_000;

#[derive(Deserialize)]
struct Scenario {
    name: String,
    goal: String,
    scope: Vec<String>,
    #[serde(default)]
    start: Option<String>,
    driver: FakeSpec,
    steps: Vec<ScenarioStep>,
}

#[derive(Deserialize)]
struct ScenarioStep {
    action: Value,
    #[serde(default)]
    answer: Option<String>,
    #[serde(default)]
    before: Option<String>,
    #[serde(default)]
    advance_ms: Option<u64>,
}

pub struct Report {
    pub name: String,
    pub rows: Vec<AuditRow>,
    pub final_phase: String,
    pub input_calls: u32,
}

fn answer_of(word: Option<&str>) -> Answer {
    match word {
        Some("allow") => Answer::Allow,
        Some("allow_task") => Answer::AllowTask,
        Some("decline") => Answer::Decline,
        _ => Answer::NoAnswer,
    }
}

pub fn run(json: &str) -> Result<Report, String> {
    let sc: Scenario = serde_json::from_str(json).map_err(|e| format!("bad scenario: {e}"))?;
    let mut driver = FakeDriver::new(sc.driver)?;
    let clock = ManualClock::default();
    let mut session = Session::new(Config::default(), Box::new(clock.clone()));
    session.request_start("sim", &sc.goal, &sc.scope).map_err(|e| e.to_string())?;
    session.answer_start(answer_of(sc.start.as_deref().or(Some("allow"))));
    for step in &sc.steps {
        clock.advance(step.advance_ms.unwrap_or(DEFAULT_ADVANCE_MS));
        match step.before.as_deref() {
            Some("restart") => driver.restart(),
            Some("halt") => session.halt(),
            Some("taint") => session.mark_tainted(),
            Some(other) => return Err(format!("unknown event `{other}`")),
            None => {}
        }
        match Action::parse(&step.action) {
            Ok(action) => {
                let answer = answer_of(step.answer.as_deref());
                session.step(&action, &mut driver, &mut |_card| answer);
            }
            Err(_) => {
                session.reject_unparsed();
            }
        }
    }
    Ok(Report { name: sc.name, rows: session.audit().rows().to_vec(), final_phase: format!("{:?}", session.phase()), input_calls: driver.input_calls() })
}

/// A plain table: step, action, app, decision, reason code, effect.
pub fn table(r: &Report) -> String {
    let mut out = format!("scenario: {}\n", r.name);
    out.push_str(&format!("{:<5}{:<11}{:<12}{:<16}{:<24}{}\n", "step", "action", "app", "decision", "reason code", "effect"));
    for row in &r.rows {
        out.push_str(&format!(
            "{:<5}{:<11}{:<12}{:<16}{:<24}{}\n",
            row.step,
            row.kind,
            row.app,
            row.verdict,
            row.code,
            row.effect.unwrap_or("-")
        ));
    }
    out.push_str(&format!("final phase: {}, input calls that reached the fake driver: {}\n", r.final_phase, r.input_calls));
    out
}
