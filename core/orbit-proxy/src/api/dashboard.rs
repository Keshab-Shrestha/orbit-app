//! `/dashboard/*`: the Home page (ADR-028). Counts, "needs you", the brief and the notices are derived from the store.
//! Nothing here keeps a second copy. Token use comes from the usage observer (ADR-030): `usage` is `null` only when the
//! observer does not run, and `GET /dashboard/status` says so. Cost is never sent (no price table). No handler logs a
//! title or a text.
use super::{ApiError, blocking, git_activity, git_cache, items, json, projects::sidecar_projects, usage::tz_offset, workflows::{runner_available, runner_status}};
use crate::state::ProxyState;
use axum::{
    Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use orbit_store::{Capabilities, UsageGlance, UsageRange, UsageSummary, time::now_ms};
use serde_json::{Value, json as value};
use std::time::{Duration, Instant};

/// A call that takes longer than this gets one warning line: a name and a time, nothing else.
const SLOW: Duration = Duration::from_millis(500);

fn warn_if_slow(name: &str, started: Instant) {
    let took = started.elapsed();
    if took > SLOW {
        tracing::warn!("dashboard {name} took {} ms", took.as_millis());
    }
}

/// Usage counts when the observer runs.
fn caps(state: &ProxyState) -> Capabilities {
    Capabilities { runner: runner_available(state), usage: state.usage.is_some() }
}

pub fn routes() -> Router<ProxyState> {
    Router::new()
        .route("/dashboard/status", get(status))
        .route("/dashboard/stats", get(stats))
        .route("/dashboard/git", get(git))
        .route("/dashboard/needs-you", get(needs_you))
        .route("/dashboard/brief", get(brief))
        .route("/dashboard/notices", get(notices))
        .route("/dashboard/notices/{id}/dismiss", post(dismiss))
}

/// Which parts of the page have a real source. The page shows "not connected yet" for each `false`. Git is there when a `git` program runs.
async fn status(State(state): State<ProxyState>) -> Response {
    let started = Instant::now();
    let body = value!({"usage": state.usage.is_some(), "git": git_activity::git_exists().await});
    warn_if_slow("status", started);
    json(StatusCode::OK, &body)
}

/// Branches with a commit in the last 14 days and the commits of each of the last 14 days, from the folders of the projects (ADR-088).
/// A project list that fails gives an empty answer: Home must not fail because of git.
async fn git(State(state): State<ProxyState>, headers: HeaderMap, uri: Uri) -> Result<Response, ApiError> {
    let tz = tz_offset(&uri)?;
    if !git_activity::git_exists().await {
        return Err(ApiError::new(StatusCode::NOT_IMPLEMENTED, "not_available", if cfg!(target_os = "macos") { "git is not on this Mac" } else { "git is not on this computer" }));
    }
    let started = Instant::now();
    let mut folders: Vec<git_activity::Folder> = sidecar_projects(&state, &headers)
        .await
        .unwrap_or_default()
        .iter()
        .filter_map(|p| Some(git_activity::Folder { name: p["title"].as_str()?.to_owned(), root: p["workspaceRoot"].as_str()?.to_owned() }))
        .collect();
    folders.sort_by(|a, b| (&a.name, &a.root).cmp(&(&b.name, &b.root)));
    let (key, projects) = (git_cache::key(&folders, tz), folders.len());
    let now = now_ms() / 1000;
    let today = git_activity::day_of(now, tz);
    let (snapshot, served) = state.git_cache.get(key, now, today, move || git_activity::scan(folders, tz, now)).await;
    tracing::info!("dashboard git: {} {} ms, {projects} projects", served.name(), started.elapsed().as_millis());
    Ok(json(StatusCode::OK, &git_activity::render(&snapshot, now)))
}

/// The usage block of the stats, in the words of the page. Tokens only (ADR-032): "new" is fresh input plus output, "cached"
/// is cache reads, and nothing is counted twice. `recorded` is false until the first turn is kept.
fn usage_json(week: &UsageSummary, glance: UsageGlance) -> Value {
    let t = &week.totals;
    let today = week.days.last().map(|d| d.totals).unwrap_or_default();
    value!({
        "newTokensToday": today.new_tokens(),
        "cachedTokensToday": today.cache_read_tokens,
        "newTokensWeek": t.new_tokens(),
        "cachedTokensWeek": t.cache_read_tokens,
        "cacheHitRate": if t.input_tokens > 0 { value!(t.cache_read_tokens as f64 / t.input_tokens as f64) } else { Value::Null },
        "days": week.days.iter().map(|d| value!({"day": d.day, "freshInputTokens": d.totals.fresh_input_tokens, "cachedInputTokens": d.totals.cache_read_tokens, "outputTokens": d.totals.output_tokens, "runs": d.totals.events})).collect::<Vec<_>>(),
        "tokenMix": [
            {"label": "Fresh input", "tokens": t.fresh_input_tokens},
            {"label": "Cached input", "tokens": t.cache_read_tokens},
            {"label": "Output", "tokens": t.output_tokens},
        ],
        "recorded": glance.events_total > 0,
        "preview": false,
    })
}

async fn stats(State(state): State<ProxyState>, uri: Uri) -> Result<Response, ApiError> {
    let tz = tz_offset(&uri)?;
    let started = Instant::now();
    let observing = state.usage.is_some();
    let (counts, usage) = blocking(&state, move |s| {
        let counts = s.dashboard_counts()?;
        let usage = if observing { Some((s.usage_summary(UsageRange::Days7, tz, now_ms())?, s.usage_glance()?)) } else { None };
        Ok((counts, usage))
    })
    .await?;
    warn_if_slow("stats", started);
    let mut body = serde_json::to_value(counts).unwrap_or_default();
    if let Some(map) = body.as_object_mut() {
        map.insert("runner".into(), runner_status(&state));
        // Unknown stays null (no observer). A number that Orbit cannot know is never invented.
        map.insert("usage".into(), usage.map_or(Value::Null, |(week, glance)| usage_json(&week, glance)));
    }
    Ok(json(StatusCode::OK, &body))
}

async fn needs_you(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    let started = Instant::now();
    let list = blocking(&state, |s| s.dashboard_needs_you()).await?;
    warn_if_slow("needs-you", started);
    Ok(items(&list))
}

async fn brief(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    let caps = caps(&state);
    let started = Instant::now();
    let body = blocking(&state, move |s| s.dashboard_brief(caps)).await?;
    warn_if_slow("brief", started);
    Ok(json(StatusCode::OK, &body))
}

async fn notices(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    let caps = caps(&state);
    let started = Instant::now();
    let list = blocking(&state, move |s| s.dashboard_notices(caps)).await?;
    warn_if_slow("notices", started);
    Ok(items(&list))
}

async fn dismiss(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    let caps = caps(&state);
    blocking(&state, move |s| s.dismiss_dashboard_notice(&id, caps)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
