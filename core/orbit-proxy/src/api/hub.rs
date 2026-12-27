//! The community skill hub (ADR-090). The owner names one GitHub repo (`owner/repo`) that holds skills as folders `<name>/SKILL.md`
//! (at the root, or inside a root folder `skills`). Orbit lists them, shows each one with review flags, and installs one only after the
//! explicit install call. An install is an own skill in `<data dir>/skills/hub-<folder>` (ADR-083). Orbit never runs what it downloads.
//! Every answer and error text is written by Orbit: nothing from the server is copied into them, and nothing from it goes to a log.
use super::{
    ApiError, MAX_BODY, hub_flags,
    hub_net::{FetchError, Remote},
    items, json, read_json,
    skills::{all as all_skills, drop_from_agents, not_available},
};
use crate::state::ProxyState;
use axum::{
    Router,
    body::{self, Body},
    extract::{Path, State},
    http::{HeaderMap, StatusCode, Uri},
    response::Response,
    routing::{get, post},
};
use orbit_store::{Change, ChangeKind, Collection, HUB_FOLDER_MAX, HUB_SKILLS_MAX, HubInstall, OWN_SKILL_PREFIX, folder_name_ok};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, path::PathBuf, sync::Arc};

pub fn routes() -> Router<ProxyState> {
    let routes=Router::new();
    #[cfg(target_os="macos")]
    let routes=routes.route("/hub/skills/{id}/revision",post(revision));
    routes
        .route("/hub/status", get(status))
        .route("/hub/source", get(get_source).put(put_source))
        .route("/hub/limits", get(limits))
        .route("/hub/skills", get(list))
        .route("/hub/skills/{id}/install", post(install))
        .route("/hub/skills/{id}/reject", post(reject))
        .route("/hub/skills/{id}/uninstall", post(uninstall))
        .route("/hub/skills/{id}/update", post(update))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SourceBody {
    repo: String,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct ForceBody {
    #[serde(default)]
    force: bool,
}

const NO_FOLDER: &str = "Orbit has no data folder, so it cannot keep hub skills";
const UNREACHABLE: &str = "Orbit could not read the skills of this GitHub repo. Check the repo name and the network, then try again.";

fn root(state: &ProxyState) -> Result<PathBuf, ApiError> {
    state.api.skills_dir.clone().ok_or_else(|| not_available(NO_FOLDER))
}

fn source_path(state: &ProxyState) -> Result<PathBuf, ApiError> {
    let dir = root(state)?;
    dir.parent().map(|data| data.join("hub.json")).ok_or_else(|| not_available(NO_FOLDER))
}

/// Run a short file job on the blocking pool.
async fn io<T: Send + 'static>(job: impl FnOnce() -> T + Send + 'static) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(job).await.map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "the hub file work stopped"))
}

async fn source(state: &ProxyState) -> Result<Option<String>, ApiError> {
    let path = source_path(state)?;
    io(move || orbit_store::read_hub_source(&path)).await
}

async fn need_source(state: &ProxyState) -> Result<String, ApiError> {
    source(state).await?.ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "no_source", "Name a GitHub repo first."))
}

fn unreachable() -> ApiError {
    ApiError::new(StatusCode::BAD_GATEWAY, "hub_unreachable", UNREACHABLE)
}

async fn index(state: &ProxyState, repo: &str) -> Result<Arc<Vec<Remote>>, ApiError> {
    state.api.hub.index(repo).await.map_err(|_| unreachable())
}

fn check_id(id: &str) -> Result<(), ApiError> {
    if id.len() <= HUB_FOLDER_MAX && folder_name_ok(id) {
        return Ok(());
    }
    Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_id", "the id is not valid"))
}

async fn status(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    let available = state.api.skills_dir.is_some();
    let repo = if available { source(&state).await? } else { None };
    Ok(json(StatusCode::OK, &json!({"available": available, "source": repo})))
}

async fn get_source(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &json!({"repo": source(&state).await?})))
}

async fn put_source(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: SourceBody = read_json(&headers, body).await?;
    let path = source_path(&state)?;
    let repo = input.repo.trim().to_owned();
    let saved = repo.clone();
    io(move || orbit_store::write_hub_source(&path, &saved)).await?.map_err(ApiError::from)?;
    Ok(json(StatusCode::OK, &json!({"repo": repo})))
}

async fn limits(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    let dir = root(&state)?;
    let installed = io(move || orbit_store::list_hub_installs(&dir).len()).await?;
    Ok(json(StatusCode::OK, &json!({"installed": installed, "max": HUB_SKILLS_MAX})))
}

/// `(id, lower-case name)` of every skill that Orbit lists.
async fn skill_names(state: &ProxyState, headers: &HeaderMap) -> Result<Vec<(String, String)>, ApiError> {
    let all = all_skills(state, headers).await?;
    Ok(all.iter().map(|s| (s["id"].as_str().unwrap_or_default().to_owned(), s["name"].as_str().unwrap_or_default().to_lowercase())).collect())
}

/// The names that a hub skill clashes with: every skill except the installed copy of this folder.
fn clash_set(names: &[(String, String)], folder: &str) -> HashSet<String> {
    let own_copy = format!("{OWN_SKILL_PREFIX}hub-{folder}");
    names.iter().filter(|(id, _)| *id != own_copy).map(|(_, name)| name.clone()).collect()
}

/// The `query` value of a URL, percent-decoded and lower-cased. Empty when there is none.
fn query_of(uri: &Uri) -> String {
    let raw = uri.query().unwrap_or_default().split('&').find_map(|pair| pair.strip_prefix("query=")).unwrap_or_default();
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let escaped = (bytes[at] == b'%').then(|| raw.get(at + 1..at + 3).and_then(|hex| u8::from_str_radix(hex, 16).ok())).flatten();
        match (bytes[at], escaped) {
            (_, Some(byte)) => {
                out.push(byte);
                at += 2;
            }
            (b'+', None) => out.push(b' '),
            (byte, None) => out.push(byte),
        }
        at += 1;
    }
    String::from_utf8_lossy(&out).trim().to_lowercase()
}

fn page_skill(repo: &str, remote: &Remote, installs: &[HubInstall], names: &[(String, String)]) -> Value {
    let install = installs.iter().find(|i| i.folder == remote.folder);
    hub_flags::skill_json(repo, &remote.folder, &remote.text, install, &clash_set(names, &remote.folder))
}

async fn list(State(state): State<ProxyState>, headers: HeaderMap, uri: Uri) -> Result<Response, ApiError> {
    let dir = root(&state)?;
    let Some(repo) = source(&state).await? else { return Ok(items::<Value>(&[])) };
    let remote = index(&state, &repo).await?;
    let installs = io(move || orbit_store::list_hub_installs(&dir)).await?;
    let names = skill_names(&state, &headers).await?;
    let needle = query_of(&uri);
    let found: Vec<Value> = remote
        .iter()
        .map(|item| page_skill(&repo, item, &installs, &names))
        .filter(|skill| ["id", "name", "description", "author"].iter().any(|key| skill[*key].as_str().is_some_and(|text| text.to_lowercase().contains(&needle))))
        .collect();
    Ok(items(&found))
}

/// The remote skill with this folder, from the cached index. 404 when the repo has none.
async fn remote_skill(state: &ProxyState, repo: &str, id: &str) -> Result<Remote, ApiError> {
    let list = index(state, repo).await?;
    list.iter().find(|r| r.folder == id).cloned().ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "not_found", "this repo has no such skill"))
}

/// The text of the skill file, fetched now (never from the cache).
async fn fresh_text(state: &ProxyState, repo: &str, remote: &Remote) -> Result<String, ApiError> {
    state.api.hub.skill_text(repo, remote.prefix, &remote.folder).await.map_err(|err| match err {
        FetchError::Missing => ApiError::new(StatusCode::NOT_FOUND, "not_found", "this repo has no such skill"),
        FetchError::Unreachable => unreachable(),
    })
}

fn notify(state: &ProxyState, folder: &str, kind: ChangeKind) {
    state.api.notify(Change { collection: Collection::Skills, id: Some(format!("{OWN_SKILL_PREFIX}hub-{folder}")), kind });
}

/// The page shape of a skill that is on disk. `keep` false shows it as not installed (after an uninstall).
async fn installed_json(state: &ProxyState, headers: &HeaderMap, repo: &str, install: &HubInstall, keep: bool) -> Result<Response, ApiError> {
    let names = clash_set(&skill_names(state, headers).await?, &install.folder);
    let shown = keep.then_some(install);
    Ok(json(StatusCode::OK, &hub_flags::skill_json(repo, &install.folder, &install.text, shown, &names)))
}

async fn install(State(state): State<ProxyState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Response, ApiError> {
    check_id(&id)?;
    let dir = root(&state)?;
    let repo = need_source(&state).await?;
    let remote = remote_skill(&state, &repo, &id).await?;
    let text = fresh_text(&state, &repo, &remote).await?;
    let (folder, from) = (id.clone(), repo.clone());
    let done = io(move || orbit_store::install_hub_skill(&dir, &folder, &from, &text)).await?.map_err(ApiError::from)?;
    notify(&state, &id, ChangeKind::Created);
    installed_json(&state, &headers, &repo, &done, true).await
}

/// Keeps no state: the page previews and approves in one flow. It answers with the skill as the repo has it now.
async fn reject(State(state): State<ProxyState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Response, ApiError> {
    check_id(&id)?;
    let dir = root(&state)?;
    let repo = need_source(&state).await?;
    let remote = remote_skill(&state, &repo, &id).await?;
    let installs = io(move || orbit_store::list_hub_installs(&dir)).await?;
    let names = skill_names(&state, &headers).await?;
    Ok(json(StatusCode::OK, &page_skill(&repo, &remote, &installs, &names)))
}

/// An empty body means `{"force": false}`.
async fn read_force(body: Body) -> Result<bool, ApiError> {
    let bytes = body::to_bytes(body, MAX_BODY).await.map_err(|_| ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", "the body is too large"))?;
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(false);
    }
    let parsed: ForceBody =
        serde_json::from_slice(&bytes).map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "invalid_body", "the body must be {\"force\": true} or empty"))?;
    Ok(parsed.force)
}

async fn uninstall(State(state): State<ProxyState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Result<Response, ApiError> {
    check_id(&id)?;
    let force = read_force(body).await?;
    let dir = root(&state)?;
    let folder = id.clone();
    let gone = io(move || orbit_store::uninstall_hub_skill(&dir, &folder, force)).await?.map_err(ApiError::from)?;
    notify(&state, &id, ChangeKind::Deleted);
    drop_from_agents(&state, &format!("{OWN_SKILL_PREFIX}hub-{id}")).await?;
    installed_json(&state, &headers, &gone.repo, &gone, false).await
}

async fn update(State(state): State<ProxyState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Result<Response, ApiError> {
    check_id(&id)?;
    let force = read_force(body).await?;
    let dir = root(&state)?;
    let repo = need_source(&state).await?;
    let remote = remote_skill(&state, &repo, &id).await?;
    let text = fresh_text(&state, &repo, &remote).await?;
    let (folder, from) = (id.clone(), repo.clone());
    let done = io(move || orbit_store::update_hub_skill(&dir, &folder, &from, &text, force)).await?.map_err(ApiError::from)?;
    notify(&state, &id, ChangeKind::Updated);
    installed_json(&state, &headers, &repo, &done, true).await
}

#[cfg(target_os="macos")]
async fn revision(State(state): State<ProxyState>, headers: HeaderMap, Path(id):Path<String>, body:Body)->Result<Response,ApiError>{
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Review { restore:bool, expected:Option<(String,String,String)> }
    check_id(&id)?;
    let review:Review=read_json(&headers,body).await?;
    let dir=root(&state)?;
    let remote=if review.restore{None}else{
        let repo=need_source(&state).await?;
        let skill=remote_skill(&state,&repo,&id).await?;
        let text=fresh_text(&state,&repo,&skill).await?;
        Some((repo,text))
    };
    let folder=id.clone();
    let applying=review.expected.is_some();
    let snapshot=io(move||orbit_store::review_hub_change(&dir,&folder,
        remote.as_ref().map(|(r,t)|(r.as_str(),t.as_str())),
        review.expected.as_ref().map(|(r,b,a)|(r.as_str(),b.as_str(),a.as_str()))
    )).await?.map_err(ApiError::from)?;
    if applying { notify(&state,&id,ChangeKind::Updated); }
    Ok(json(StatusCode::OK,&snapshot))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_query_is_decoded_and_lower_cased() {
        let of = |q: &str| query_of(&q.parse::<Uri>().unwrap());
        assert_eq!(of("/hub/skills"), "");
        assert_eq!(of("/hub/skills?query="), "");
        assert_eq!(of("/hub/skills?query=Code+Review"), "code review");
        assert_eq!(of("/hub/skills?x=1&query=a%20b%2"), "a b%2");
        assert_eq!(of("/hub/skills?query=%C3%A9"), "é");
    }
}
