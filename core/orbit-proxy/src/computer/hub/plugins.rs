//! Read-only plugin list command on the helper socket so the sidecar can inject enabled, trusted MCP servers.
use super::refusal::refusal;
use super::{ComputerHub, HubError};
use orbit_store::{PluginKind, Store};
use serde_json::{Value, json};

fn list_enabled_mcp(store: &Store) -> Result<Value, HubError> {
    let plugins = store.list_plugins().map_err(refusal)?;
    let items: Vec<Value> = plugins
        .into_iter()
        .filter(|p| p.enabled && p.trusted && p.kind == PluginKind::Mcp)
        .map(|p| {
            json!({
                "id": p.id,
                "name": p.name,
                "source": p.source,
                "agent_ids": p.agent_ids,
            })
        })
        .collect();
    Ok(json!({ "ok": true, "cmd": "plugin", "plugins": items }))
}

impl ComputerHub {
    /// Handle a `plugin` socket command (`op: "list"`).
    pub async fn plugin_command(&self, op: String) -> Result<Value, HubError> {
        if op != "list" {
            return Err(HubError::new("BAD_REQUEST", "op must be list"));
        }
        let store = self
            .store()
            .ok_or_else(|| HubError::new("STORE_UNAVAILABLE", "the Orbit data file is not open"))?;
        match tokio::task::spawn_blocking(move || list_enabled_mcp(&store)).await {
            Ok(result) => result,
            Err(err) => {
                tracing::error!(error = %err, "a plugin command stopped");
                Err(HubError::new("INTERNAL", "a plugin command stopped"))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use orbit_store::{NewPlugin, PluginPatch};
    use std::sync::Arc;

    #[test]
    fn list_filters_enabled_trusted_mcp_only() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();

        let kept = store
            .create_plugin(NewPlugin {
                kind: PluginKind::Mcp,
                name: "executor".to_owned(),
                source: "https://mcp.executor.sh/mcp".to_owned(),
            })
            .unwrap();
        store
            .update_plugin(
                &kept.id,
                PluginPatch {
                    enabled: Some(true),
                    trusted: Some(true),
                    agent_ids: None,
                },
            )
            .unwrap();

        let disabled = store
            .create_plugin(NewPlugin {
                kind: PluginKind::Mcp,
                name: "disabled".to_owned(),
                source: "https://disabled.example/mcp".to_owned(),
            })
            .unwrap();
        store
            .update_plugin(
                &disabled.id,
                PluginPatch {
                    enabled: Some(false),
                    trusted: Some(true),
                    agent_ids: None,
                },
            )
            .unwrap();

        let untrusted = store
            .create_plugin(NewPlugin {
                kind: PluginKind::Mcp,
                name: "untrusted".to_owned(),
                source: "npx -y @example/server".to_owned(),
            })
            .unwrap();
        store
            .update_plugin(
                &untrusted.id,
                PluginPatch {
                    enabled: Some(true),
                    trusted: Some(false),
                    agent_ids: None,
                },
            )
            .unwrap();

        let val = list_enabled_mcp(&store).unwrap();
        let plugins = val["plugins"].as_array().unwrap();
        assert_eq!(plugins.len(), 1);
        assert_eq!(plugins[0]["id"], kept.id);
        assert_eq!(plugins[0]["name"], "executor");
        assert_eq!(plugins[0]["source"], "https://mcp.executor.sh/mcp");
    }
}
