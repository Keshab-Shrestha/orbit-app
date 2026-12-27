use super::{ApiError, blocking, items, json, read_json};
use crate::state::ProxyState;
use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use orbit_store::{ImprovementKind, ImprovementState, NewImprovement, SkillChangeDraft, SuggestionSource};
use serde::Deserialize;

const LIST_MAX: usize = 100;

pub fn routes() -> Router<ProxyState> {
    Router::new()
        .route("/improvements/skill-changes", get(list_skill_changes).post(propose_skill_change))
        .route("/improvements/skill-changes/suggest", post(suggest_skill_changes))
        .route("/improvements/skill-changes/{id}", get(review_skill_change))
        .route("/improvements/skill-changes/{id}/approve", post(approve_skill_change))
        .route("/improvements/skill-changes/{id}/reject", post(reject_skill_change))
        .route("/improvements", get(list).post(propose))
        .route("/improvements/{id}/approve", post(approve))
        .route("/improvements/{id}/reject", post(reject))
        .route("/improvements/{id}/revert", post(revert))
}

async fn list(State(state): State<ProxyState>, uri: Uri) -> Result<Response, ApiError> {
    // The only parameter is `state`, a plain word: no decoding is needed.
    let wanted = match uri.query().into_iter().flat_map(|q| q.split('&')).find_map(|p| p.strip_prefix("state=")) {
        None | Some("") => None,
        Some(s) => Some(ImprovementState::parse(s).ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "invalid_input", "state is applied, proposed, rejected or reverted"))?),
    };
    Ok(items(&blocking(&state, move |s| s.list_improvements(wanted, LIST_MAX)).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProposalBody {
    kind: ImprovementKind,
    target: String,
    text: String,
    expected_text: String,
    why: String,
    source_ref: Option<SuggestionSource>,
    #[serde(default)] evidence: Vec<String>,
}

async fn propose(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: ProposalBody = read_json(&headers, body).await?;
    let row = blocking(&state, move |s| {
        if input.source_ref.is_none() {
            let mut roots = std::collections::HashSet::new();
            for id in &input.evidence {
                let task=s.get_task(id)?;
                if task.agent_id.as_deref()==Some(&input.target) && (task.state==orbit_store::TaskState::Failed || task.rating.is_some_and(|rating|rating<=2)){
                    roots.insert(task.parent_id.unwrap_or(task.id));
                }
            }
            if input.kind!=ImprovementKind::Soul || roots.len()<2 {
                return Err(orbit_store::Error::NotFound{what:"independent task evidence"});
            }
        }
        s.submit_improvement(NewImprovement {
        kind: input.kind,
        target: input.target,
        text: input.text,
        why: input.why,
        evidence: input.evidence,
        caller_agent: None,
        source_ref: input.source_ref,
        expected_text: Some(input.expected_text),
    })}).await?;
    Ok(json(StatusCode::CREATED, &row))
}

async fn approve(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.approve_improvement(&id)).await?))
}

async fn reject(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.reject_improvement(&id)).await?))
}

async fn revert(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.revert_improvement(&id)).await?))
}

async fn list_skill_changes(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.list_skill_changes()).await?))
}

async fn propose_skill_change(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: SkillChangeDraft = read_json(&headers, body).await?;
    Ok(json(StatusCode::CREATED, &blocking(&state, move |s| s.propose_skill_change(input)).await?))
}

async fn suggest_skill_changes(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    let count = blocking(&state, |s| s.suggest_skill_changes()).await?;
    Ok(json(StatusCode::OK, &serde_json::json!({"count": count})))
}

async fn review_skill_change(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.review_skill_change(&id)).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SkillApproval { review_token: String }

async fn approve_skill_change(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: SkillApproval = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.approve_skill_change(&id, &input.review_token)).await?))
}

async fn reject_skill_change(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.reject_skill_change(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
