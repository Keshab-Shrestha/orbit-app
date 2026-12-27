use super::{ApiError, blocking, items, json, read_json};
use crate::state::ProxyState;
use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use orbit_store::{AgentPatch, NewAgent, SoulText};

pub fn routes() -> Router<ProxyState> {
    Router::new()
        .route("/agents", get(list).post(create))
        .route("/agents/problems", get(problems))
        .route("/agents/{id}", get(one).patch(update).delete(remove))
        .route("/agents/{id}/souls", get(souls).post(add_soul))
        .route("/agents/{id}/usage", get(usage))
        // The window is the owner's side of an agent proposal. No route makes a proposal: only the helper socket does.
        .route("/agent-proposals", get(proposal_list))
        .route("/agent-proposals/{id}/approve", post(proposal_approve))
        .route("/agent-proposals/{id}/reject", post(proposal_reject))
}

async fn proposal_list(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.list_agent_proposals()).await?))
}

/// Makes the agent now. The answer is the new agent.
async fn proposal_approve(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.approve_agent_proposal(&id)).await?))
}

async fn proposal_reject(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.reject_agent_proposal(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn list(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.list_agents()).await?))
}

/// The agent folders that the last reconcile skipped, with the reason (ADR-154).
async fn problems(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| Ok(s.agent_problems())).await?))
}

async fn one(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.get_agent(&id)).await?))
}

async fn create(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: NewAgent = read_json(&headers, body).await?;
    Ok(json(StatusCode::CREATED, &blocking(&state, move |s| s.create_agent(input)).await?))
}

async fn update(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let patch: AgentPatch = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.update_agent(&id, patch)).await?))
}

async fn remove(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.delete_agent(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn souls(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, move |s| s.soul_versions(&id)).await?))
}

async fn add_soul(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let soul: SoulText = read_json(&headers, body).await?;
    Ok(json(StatusCode::CREATED, &blocking(&state, move |s| s.add_soul_version(&id, &soul.text)).await?))
}

async fn usage(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.agent_usage(&id)).await?))
}
