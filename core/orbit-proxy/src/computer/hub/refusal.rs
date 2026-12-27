//! Helpers that the hub commands share: the store error to hub error map and the agent name lookup.
use super::HubError;
use orbit_store::{Agent, Error as StoreError};

pub(super) fn refusal(err: StoreError) -> HubError {
    match err {
        StoreError::Invalid { .. } => HubError::new("BAD_REQUEST", err.to_string()),
        StoreError::Conflict { message, .. } => HubError::new("CONFLICT", message),
        other => {
            tracing::error!(error = %other, "a helper command failed in the store");
            HubError::new("INTERNAL", "the store failed; see the Orbit log")
        }
    }
}

/// The id of the agent that `wanted` names: an exact id, or a name without regard to case and outer spaces. Blank means no agent.
/// ponytail: two agents with the same name give the older one. Refuse a shared name if that ever confuses an agent command.
pub(super) fn resolve(agents: &[Agent], wanted: Option<&str>) -> Result<Option<String>, HubError> {
    let Some(wanted) = wanted.map(str::trim).filter(|w| !w.is_empty()) else { return Ok(None) };
    let lower = wanted.to_lowercase();
    if let Some(agent) = agents.iter().find(|a| a.id == wanted) {
        return Ok(Some(agent.id.clone()));
    }
    if let Some((name, id)) = wanted.strip_prefix('@')
        .and_then(|value| value.strip_suffix(']'))
        .and_then(|value| value.rsplit_once(" ["))
    {
        return agents.iter().find(|a| a.id == id && a.name.trim() == name.trim())
            .map(|a| Some(a.id.clone()))
            .ok_or_else(|| HubError::new("BAD_REQUEST", "Teammate selection changed. Choose the teammate again."));
    }
    let mut matches = agents.iter().filter(|a| a.name.trim().to_lowercase() == lower);
    if let Some(agent) = matches.next() {
        if matches.next().is_some() {
            return Err(HubError::new("BAD_REQUEST", "Several agents share that name. Select an agent by ID."));
        }
        return Ok(Some(agent.id.clone()));
    }
    let names = agents.iter().map(|a| a.name.as_str()).collect::<Vec<_>>().join(", ");
    let known = if names.is_empty() { "Orbit has no agents yet".to_owned() } else { format!("the agents are: {names}") };
    Err(HubError::new("BAD_REQUEST", format!("no agent is named \"{wanted}\"; {known}")))
}
