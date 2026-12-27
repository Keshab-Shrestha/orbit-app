//! Queue an agent-proposed fact in the native Memory review list.
use super::{ComputerHub, HubError, refusal::refusal};
use orbit_store::{Error as StoreError, Store, SuggestionSource};
use serde_json::{Value, json};

const DEFAULT_SOURCE: &str = "an agent";
/// One `remember` line from the sidecar, already parsed.
#[derive(Debug)]
pub struct RememberCall {
    pub text: String,
    pub source: Option<String>,
    pub source_ref: Option<SuggestionSource>,
}

fn answer(state: &str, message: &str) -> Value {
    json!({"ok": true, "cmd": "remember", "state": state, "message": message})
}

fn run(store: &Store, call: RememberCall) -> Result<Value, HubError> {
    let source = call.source.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or(DEFAULT_SOURCE);
    match store.suggest_fact(&call.text, source, call.source_ref) {
        Ok(item) => Ok(json!({"ok": true, "cmd": "remember", "state": "proposed", "suggestion_id": item.id})),
        Err(StoreError::Conflict { code, message } | StoreError::Rejected { code, message }) => Ok(answer(code, &message)),
        Err(error) => Err(refusal(error)),
    }
}

impl ComputerHub {
    /// Queue one fact for review.
    pub async fn remember_command(&self, call: RememberCall) -> Result<Value, HubError> {
        let store = self.store().ok_or_else(|| HubError::new("STORE_UNAVAILABLE", "the Orbit data file is not open"))?;
        match tokio::task::spawn_blocking(move || run(&store, call)).await {
            Ok(result) => result,
            Err(err) => {
                tracing::error!(error = %err, "a remember command stopped");
                Err(HubError::new("INTERNAL", "a remember command stopped"))
            }
        }
    }
}
