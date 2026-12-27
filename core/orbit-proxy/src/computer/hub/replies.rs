//! The `reply_draft` command of the helper socket (ADR-102). The sidecar tool `reply_draft` saves one reply draft through here.
//! A draft only waits for the owner on the Replies page. **Nothing is sent.** The text of a mail is untrusted input: the owner
//! reads every draft. The message and the text are private: no log line and no error in this file holds them. The rules
//! (lengths, the cap, a repeat by source) are in the store. No HTTP route makes a draft. The command does not depend on the
//! computer switch: a draft is not computer control.
use super::{ComputerHub, HubError, refusal::refusal};
use orbit_store::{NewReplyDraft, SavedDraft, Store, excerpt, strip_controls};
use serde_json::{Value, json};

/// One `reply_draft` line from the sidecar, already parsed.
#[derive(Debug)]
pub struct ReplyDraftCall {
    pub channel: String,
    pub from: Option<String>,
    pub message: String,
    pub text: String,
    pub source_ref: Option<String>,
}

fn answer(state: &str, draft_id: &str) -> Value {
    json!({"ok": true, "cmd": "reply_draft", "state": state, "draft_id": draft_id})
}

fn run(store: &Store, call: ReplyDraftCall) -> Result<Value, HubError> {
    let input = NewReplyDraft {
        channel: strip_controls(&call.channel),
        from: call.from.as_deref().map(strip_controls),
        message: excerpt(&call.message),
        text: call.text,
        source_ref: call.source_ref.as_deref().map(strip_controls),
    };
    match store.save_reply_draft(input) {
        Ok(SavedDraft::Created(d)) => Ok(answer("saved", &d.id)),
        Ok(SavedDraft::Known(d)) => Ok(answer("known", &d.id)),
        Err(orbit_store::Error::Conflict { code: "limit_reached", .. }) => Ok(json!({"ok": true, "cmd": "reply_draft", "state": "full"})),
        Err(err) => Err(refusal(err)),
    }
}

impl ComputerHub {
    /// Save one reply draft. It never sends anything.
    pub async fn reply_draft_command(&self, call: ReplyDraftCall) -> Result<Value, HubError> {
        let store = self.store().ok_or_else(|| HubError::new("STORE_UNAVAILABLE", "the Orbit data file is not open"))?;
        match tokio::task::spawn_blocking(move || run(&store, call)).await {
            Ok(result) => result,
            Err(err) => {
                tracing::error!(error = %err, "a reply_draft command stopped");
                Err(HubError::new("INTERNAL", "a reply_draft command stopped"))
            }
        }
    }
}
