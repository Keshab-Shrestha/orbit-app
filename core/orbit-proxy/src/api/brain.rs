//! `/brain/*`: the notes graph, notes, search and source folders. See core/API.md.
//! Search text goes in a POST body, not in the URL. No handler logs a body or a stored text.
use super::{ApiError, blocking, items, json, read_json};
use crate::state::ProxyState;
use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use orbit_store::{NewNote, RagEmbedBatch, RagRequest, SourcePatch};
use serde::Deserialize;

pub fn routes() -> Router<ProxyState> {
    Router::new()
        .route("/brain/graph", get(graph))
        .route("/brain/import", post(import_chunks))
        .route("/brain/journal", post(write_memory).get(memory_links))
        .route("/brain/journal/{id}", get(memory_history))
        .route("/brain/notes", post(create_note))
        .route("/brain/notes/{id}", patch(update_note).delete(delete_note))
        .route("/brain/search", post(search))
        .route("/brain/rag", post(rag_query))
        .route("/brain/rag/embed", post(rag_embed))
        .route("/brain/rag/unembedded", post(rag_unembedded))
        .route("/brain/screen-memory", get(screen_memory_list))
        .route("/brain/screen-memory/{app_key}", axum::routing::delete(screen_memory_delete))
        .route("/brain/sources", post(add_source))
        .route("/brain/sources/{id}", patch(update_source).delete(remove_source))
        .route("/brain/sources/{id}/sync", post(sync_source))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UnembeddedBody {
    limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchBody {
    query: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PathBody {
    path: String,
}

async fn import_chunks(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let chunks: Vec<orbit_store::SourceChunk> = read_json(&headers, body).await?;
    let saved = blocking(&state, move |s| s.import_chunks(chunks)).await?;
    Ok(json(StatusCode::OK, &serde_json::json!({"saved":saved})))
}

async fn graph(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, |s| s.brain_graph()).await?))
}

async fn create_note(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: NewNote = read_json(&headers, body).await?;
    Ok(json(StatusCode::CREATED, &blocking(&state, move |s| s.create_note(input)).await?))
}

async fn update_note(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: NewNote = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.update_note(&id, input)).await?))
}

async fn delete_note(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.delete_note(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn search(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: SearchBody = read_json(&headers, body).await?;
    Ok(items(&blocking(&state, move |s| s.search_notes(&input.query)).await?))
}

async fn rag_query(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: RagRequest = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.rag_query(input)).await?))
}

async fn rag_embed(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: RagEmbedBatch = read_json(&headers, body).await?;
    let count = blocking(&state, move |s| s.upsert_rag_embeddings(input)).await?;
    Ok(json(StatusCode::OK, &serde_json::json!({ "saved": count })))
}

async fn rag_unembedded(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: UnembeddedBody = read_json(&headers, body).await?;
    let limit = input.limit.unwrap_or(20);
    Ok(items(&blocking(&state, move |s| s.list_unembedded_rag_nodes(limit)).await?))
}

async fn screen_memory_list(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.list_screen_memory()).await?))
}

async fn screen_memory_delete(State(state): State<ProxyState>, Path(app_key): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.delete_screen_memory(&app_key)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn add_source(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: PathBody = read_json(&headers, body).await?;
    Ok(json(StatusCode::CREATED, &blocking(&state, move |s| s.add_source(&input.path)).await?))
}

async fn update_source(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let patch: SourcePatch = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.update_source(&id, patch)).await?))
}

async fn remove_source(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.remove_source(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn sync_source(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.sync_source(&id)).await?))
}

async fn write_memory(State(state):State<ProxyState>,headers: HeaderMap,body: Body)->Result<Response,ApiError>{
 let input:orbit_store::WriteMemory=read_json(&headers,body).await?;
 Ok(json(StatusCode::OK,&blocking(&state,move |s|s.write_memory(input)).await?))
}
async fn memory_links(State(state):State<ProxyState>)->Result<Response,ApiError>{
 Ok(json(StatusCode::OK,&blocking(&state,move |s|s.memory_links()).await?))
}
async fn memory_history(State(state):State<ProxyState>,Path(id):Path<String>)->Result<Response,ApiError>{
 Ok(json(StatusCode::OK,&blocking(&state,move |s|s.memory_history(&id)).await?))
}
