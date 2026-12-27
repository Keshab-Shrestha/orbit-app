//! The app commands of the helper socket (ADR-076). The sidecar tool `app` reaches the store through here. The socket is the only way for an
//! agent to touch apps. It lists, reads, creates and updates (at once, with a version) and proposes a remove (the owner approves it).
//! These commands do not depend on the computer switch: apps are not computer control.
use super::{ComputerHub, HubError};
use orbit_store::{AppKind, AppSource, AppUpdate, Error as StoreError, NewApp, NewAppProposal, ProposalAction, Store};
use serde_json::{Value, json};

/// One `app` line from the sidecar, already parsed. `op` is `list`, `read`, `create`, `update` or `remove`.
#[derive(Debug, Default)]
pub struct AppCall {
    pub op: String,
    pub id: Option<String>,
    pub name: Option<String>,
    pub description: Option<String>,
    pub html: Option<String>,
    /// ADR-177: `html` (the default), `markdown` or `svg`. Only `create` reads it.
    pub kind: Option<String>,
    pub can_ask: bool,
}

fn refusal(err: StoreError) -> HubError {
    match err {
        StoreError::Invalid { .. } => HubError::new("BAD_REQUEST", err.to_string()),
        StoreError::Rejected { message, .. } => HubError::new("APP_REJECTED", message),
        StoreError::NotFound { what } => HubError::new("NOT_FOUND", format!("no such {what}")),
        StoreError::Conflict { message, .. } => HubError::new("CONFLICT", message),
        other => {
            tracing::error!(error = %other, "an app command failed in the store");
            HubError::new("INTERNAL", "the store failed; see the Orbit log")
        }
    }
}

/// A create or an update is made at once. A refusal changes nothing: the store makes the change in one transaction.
fn applied(result: Result<orbit_store::App, StoreError>) -> Result<Value, HubError> {
    match result {
        Ok(app) => Ok(json!({"ok": true, "cmd": "app", "applied": true, "id": app.id, "version": app.version, "name": app.name, "kind": app.kind})),
        Err(StoreError::Rejected { message, .. } | StoreError::Conflict { message, .. }) => Err(HubError::new("REFUSED", message)),
        Err(err @ StoreError::Invalid { .. }) => Err(HubError::new("REFUSED", err.to_string())),
        Err(StoreError::NotFound { what }) => Err(HubError::new("REFUSED", format!("no such {what}"))),
        Err(other) => Err(refusal(other)),
    }
}

fn run(store: &Store, call: AppCall) -> Result<Value, HubError> {
    let proposal = |action: ProposalAction, call: AppCall| {
        store
            .propose_app(NewAppProposal { action, app_id: call.id, name: call.name, description: call.description, html: call.html, can_ask: call.can_ask })
            .map(|p| json!({"ok": true, "cmd": "app", "proposal_id": p.id, "action": p.action, "waiting": true}))
            .map_err(refusal)
    };
    match call.op.as_str() {
        "list" => {
            let apps = store.list_apps().map_err(refusal)?;
            let waiting = store.list_app_proposals().map_err(refusal)?.len();
            Ok(json!({"ok": true, "cmd": "app", "apps": apps, "waiting": waiting}))
        }
        "read" => {
            let id = call.id.as_deref().ok_or_else(|| HubError::new("BAD_REQUEST", "read needs an id"))?;
            let page = store.get_app_page(id).map_err(refusal)?;
            Ok(json!({"ok": true, "cmd": "app", "app": page}))
        }
        "create" => {
            // A kind that the store does not know is a refusal, never a silent `html`.
            let kind = match call.kind.as_deref() {
                None => AppKind::default(),
                Some(word) => serde_json::from_value::<AppKind>(json!(word))
                    .map_err(|_| HubError::new("BAD_REQUEST", "kind is html, markdown or svg"))?,
            };
            let new = NewApp { name: call.name.unwrap_or_default(), description: call.description.unwrap_or_default(), html: call.html.unwrap_or_default(), kind, can_ask: call.can_ask };
            applied(store.create_app_from(new, AppSource::Agent))
        }
        "update" => {
            let id = call.id.ok_or_else(|| HubError::new("BAD_REQUEST", "update needs an id"))?;
            let update = AppUpdate { name: call.name.unwrap_or_default(), description: call.description.unwrap_or_default(), html: call.html.unwrap_or_default(), can_ask: call.can_ask };
            applied(store.update_app_from(&id, update, AppSource::Agent))
        }
        "remove" => proposal(ProposalAction::Remove, call),
        _ => Err(HubError::new("BAD_REQUEST", "op is list, read, create, update or remove")),
    }
}

impl ComputerHub {
    /// Run one app command. A create or an update applies at once. A remove only records a proposal.
    pub async fn app_command(&self, call: AppCall) -> Result<Value, HubError> {
        let store = self.store().ok_or_else(|| HubError::new("STORE_UNAVAILABLE", "the Orbit data file is not open"))?;
        match tokio::task::spawn_blocking(move || run(&store, call)).await {
            Ok(result) => result,
            Err(err) => {
                tracing::error!(error = %err, "an app command stopped");
                Err(HubError::new("INTERNAL", "an app command stopped"))
            }
        }
    }
}
