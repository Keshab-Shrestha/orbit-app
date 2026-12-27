//! `/orbit/api/backgrounds` (ADR-169): list, bytes, add and remove of the pictures in `<data dir>/backgrounds/`.
use super::{ApiError, items, json};
use crate::state::ProxyState;
use axum::{
    Router,
    extract::{DefaultBodyLimit, Path, RawQuery, State, rejection::BytesRejection},
    body::Bytes,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use orbit_store::{BACKGROUND_MAX_BYTES, BackgroundAddError, BackgroundFile, add_background, list_backgrounds, read_background, remove_background};
use std::hash::{DefaultHasher, Hash, Hasher};

pub fn routes() -> Router<ProxyState> {
    // `get` also answers HEAD; every other method gets 405 from the router.
    // The body limit is the 12 MB picture limit: the body is cut while it is read.
    Router::new()
        .route("/backgrounds", get(list).post(add).layer(DefaultBodyLimit::max(BACKGROUND_MAX_BYTES as usize)))
        .route("/backgrounds/{name}", get(serve).delete(remove))
}

/// The value of `name` in a raw query, percent-decoded (`+` is a space). Invalid UTF-8 becomes U+FFFD.
fn query_name(query: Option<&str>) -> String {
    let Some(raw) = query.and_then(|q| q.split('&').find_map(|p| p.strip_prefix("name="))) else { return String::new() };
    let src = raw.as_bytes();
    let mut out = Vec::with_capacity(src.len());
    let mut i = 0;
    while i < src.len() {
        let hex = |b: u8| (b as char).to_digit(16);
        match src[i] {
            b'%' if i + 2 < src.len() && hex(src[i + 1]).is_some() && hex(src[i + 2]).is_some() => {
                out.push((hex(src[i + 1]).unwrap_or(0) * 16 + hex(src[i + 2]).unwrap_or(0)) as u8);
                i += 3;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

async fn add(State(state): State<ProxyState>, RawQuery(query): RawQuery, body: Result<Bytes, BytesRejection>) -> Result<Response, ApiError> {
    let too_large = || ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "The picture is more than 12 MB. Use a smaller picture.");
    let bytes = match body {
        Ok(b) => b,
        Err(e) if e.status() == StatusCode::PAYLOAD_TOO_LARGE => return Err(too_large()),
        Err(_) => return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_input", "The picture could not be read.")),
    };
    let dir = state.api.data_dir().map(std::path::Path::to_path_buf).ok_or_else(|| ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "unavailable", "Orbit has no data folder."))?;
    let name = query_name(query.as_deref());
    let added = tokio::task::spawn_blocking(move || add_background(&dir, &name, &bytes)).await.map_err(|_| stopped())?;
    match added {
        Ok(f) => Ok(json(StatusCode::CREATED, &serde_json::json!({"name": f.name, "size": f.size, "modifiedAt": f.modified_ms}))),
        Err(BackgroundAddError::TooLarge) => Err(too_large()),
        Err(BackgroundAddError::Unsupported) => Err(ApiError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_type", "Use a JPG, PNG or WebP picture.")),
        Err(BackgroundAddError::TooMany) => Err(ApiError::new(StatusCode::CONFLICT, "too_many", "Remove a picture first.")),
        Err(BackgroundAddError::Io(e)) => {
            tracing::error!(error = %e, "background write failed");
            Err(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "The picture was not saved; see the Orbit log."))
        }
    }
}

async fn remove(State(state): State<ProxyState>, Path(name): Path<String>) -> Result<Response, ApiError> {
    let dir = state.api.data_dir().map(std::path::Path::to_path_buf).ok_or_else(missing)?;
    let done = tokio::task::spawn_blocking(move || remove_background(&dir, &name)).await.map_err(|_| stopped())?;
    match done {
        Ok(true) => Ok(StatusCode::NO_CONTENT.into_response()),
        Ok(false) => Err(missing()),
        Err(e) => {
            tracing::error!(error = %e, "background remove failed");
            Err(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "The picture was not removed; see the Orbit log."))
        }
    }
}

fn missing() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "not_found", "no such background")
}

fn stopped() -> ApiError {
    ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "the file read stopped")
}

async fn list(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    let Some(dir) = state.api.data_dir().map(std::path::Path::to_path_buf) else { return Ok(items::<()>(&[])) };
    let files = tokio::task::spawn_blocking(move || list_backgrounds(&dir)).await.map_err(|_| stopped())?;
    let rows: Vec<_> = files.iter().map(|f| serde_json::json!({"name": f.name, "size": f.size, "modifiedAt": f.modified_ms})).collect();
    Ok(items(&rows))
}

fn etag(file: &BackgroundFile) -> String {
    let mut hasher = DefaultHasher::new();
    (file.size, file.modified_ns).hash(&mut hasher);
    format!("\"{:016x}\"", hasher.finish())
}

fn matches(headers: &HeaderMap, tag: &str) -> bool {
    headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()).is_some_and(|v| v.split(',').map(str::trim).any(|t| t == "*" || t.strip_prefix("W/").unwrap_or(t) == tag))
}

/// `name` is already percent-decoded by the router. The store checks it against the name rule before any path is built.
async fn serve(State(state): State<ProxyState>, Path(name): Path<String>, headers: HeaderMap) -> Result<Response, ApiError> {
    let dir = state.api.data_dir().map(std::path::Path::to_path_buf).ok_or_else(missing)?;
    let data = tokio::task::spawn_blocking(move || read_background(&dir, &name)).await.map_err(|_| stopped())?.ok_or_else(missing)?;
    let tag = etag(&data.file);
    let mut out = if matches(&headers, &tag) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        (StatusCode::OK, [(header::CONTENT_TYPE, data.content_type)], data.bytes).into_response()
    };
    let h = out.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=86400"));
    if let Ok(v) = HeaderValue::from_str(&tag) {
        h.insert(header::ETAG, v);
    }
    Ok(out)
}
