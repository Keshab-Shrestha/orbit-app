//! One error type for every `/orbit/api` answer: `{"error":{"code","message"}}` with an HTTP status.
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
};
use orbit_store::Error as StoreError;
use serde_json::json;

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self { status, code, message: message.into() }
    }

    pub fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found", "no such route")
    }
}

impl From<StoreError> for ApiError {
    fn from(err: StoreError) -> Self {
        match err {
            StoreError::Invalid { field: "id", .. } => Self::new(StatusCode::BAD_REQUEST, "invalid_id", "the id is not valid"),
            StoreError::Invalid { .. } => Self::new(StatusCode::BAD_REQUEST, "invalid_input", err.to_string()),
            StoreError::Rejected { code, message } => Self::new(StatusCode::BAD_REQUEST, code, message),
            StoreError::NotFound { what } => Self::new(StatusCode::NOT_FOUND, "not_found", format!("no such {what}")),
            StoreError::Conflict { code, message } => Self::new(StatusCode::CONFLICT, code, message),
            // The detail goes to the log. The client gets no row text and no file path.
            other => {
                tracing::error!(error = %other, "store failed");
                Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "the store failed; see the Orbit log")
            }
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = json!({"error": {"code": self.code, "message": self.message}}).to_string();
        (self.status, [(axum::http::header::CONTENT_TYPE, "application/json")], body).into_response()
    }
}
