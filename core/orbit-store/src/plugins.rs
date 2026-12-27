//! Plugin definitions (ADR-027): MCP servers that the owner added, and which agents may use them.
//! Orbit is the only owner of this data. This module starts nothing. The proxy runs a test (ADR-084) and calls `record_plugin_test`
//! with the result. A plugin that is on and never tested shows `untested`. No env value is stored: the table has no column for one.
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store, new_id,
    agents::string_enum,
    time::now_ms,
    validate::{self, PLUGIN_AGENTS_MAX, PLUGIN_NAME_MAX, PLUGINS_MAX},
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

string_enum!(PluginKind { Mcp => "mcp", SkillPack => "skill-pack" });

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PluginStatus {
    Off,
    /// On, and no test ran yet.
    Untested,
    /// The last test started the server and got its list of tools.
    Ready,
    /// The last test could not start the server or get the list.
    Failed,
}

const UNTESTED_DETAIL: &str = "Not tested yet. Mark the plugin as trusted, then press Test connection.";
/// Most tool names that a test keeps.
pub const TOOLS_MAX: usize = 200;
const TOOL_NAME_MAX: usize = 128;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    pub id: String,
    pub kind: PluginKind,
    pub name: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_source: Option<String>,
    pub enabled: bool,
    pub trusted: bool,
    pub status: PluginStatus,
    pub detail: Option<String>,
    /// Tool names that the last test found. Empty until a test ran.
    pub tools: Vec<String>,
    pub agent_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewPlugin {
    pub kind: PluginKind,
    pub name: String,
    pub source: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PluginPatch {
    pub enabled: Option<bool>,
    pub trusted: Option<bool>,
    pub agent_ids: Option<Vec<String>>,
}

fn agent_ids(conn: &Connection, id: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT agent_id FROM plugin_agents WHERE plugin_id = ?1 ORDER BY agent_id")?;
    Ok(stmt.query_map([id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
}

/// One row of the `plugins` table: id, kind, name, source, enabled, trusted.
type Row = (String, String, String, String, bool, bool);

/// The result of the last test: status, detail and tool names. All `None` until a test ran.
fn last_test(conn: &Connection, id: &str) -> Result<(Option<String>, Option<String>, Vec<String>)> {
    let (status, detail, tools): (Option<String>, Option<String>, Option<String>) =
        conn.query_row("SELECT test_status, test_detail, test_tools FROM plugins WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    let tools = match tools {
        Some(text) => serde_json::from_str(&text).map_err(|_| Error::Corrupt("plugin tools".to_owned()))?,
        None => Vec::new(),
    };
    Ok((status, detail, tools))
}

fn build(conn: &Connection, row: Row) -> Result<Plugin> {
    let (id, kind, name, source, enabled, trusted) = row;
    let ids = agent_ids(conn, &id)?;
    let (test_status, test_detail, tools) = last_test(conn, &id)?;
    let (status, detail) = match (enabled, test_status.as_deref()) {
        (false, _) => (PluginStatus::Off, None),
        (true, Some("ready")) => (PluginStatus::Ready, test_detail),
        (true, Some("failed")) => (PluginStatus::Failed, test_detail),
        (true, _) => (PluginStatus::Untested, Some(UNTESTED_DETAIL.to_owned())),
    };
    #[cfg(target_os = "macos")]
    let previous_source = if conn.table_exists(None, "plugin_rollback")? {
        conn.query_row("SELECT source FROM plugin_rollback WHERE id=?1", [id.as_str()], |r| r.get(0)).optional()?
    } else { None };
    #[cfg(not(target_os = "macos"))]
    let previous_source = None;
    Ok(Plugin {
        previous_source,
        kind: PluginKind::parse(&kind)?,
        status,
        detail,
        tools,
        agent_ids: ids,
        id,
        name,
        source,
        enabled,
        trusted,
    })
}

const SELECT: &str = "SELECT id, kind, name, source, enabled, trusted FROM plugins";

fn read(r: &rusqlite::Row<'_>) -> rusqlite::Result<Row> {
    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
}

fn load(conn: &Connection, id: &str) -> Result<Plugin> {
    let row = conn.query_row(&format!("{SELECT} WHERE id = ?1"), [id], read).optional()?.ok_or(Error::NotFound { what: "plugin" })?;
    build(conn, row)
}

fn check_agents(tx: &Transaction<'_>, ids: &[String]) -> Result<Vec<String>> {
    if ids.len() > PLUGIN_AGENTS_MAX {
        return Err(Error::invalid("agentIds", format!("at most {PLUGIN_AGENTS_MAX} agents")));
    }
    let mut clean: Vec<String> = Vec::with_capacity(ids.len());
    for id in ids {
        validate::id("agentIds", id)?;
        if clean.contains(id) {
            return Err(Error::invalid("agentIds", "agents must be different"));
        }
        if !tx.query_row("SELECT EXISTS (SELECT 1 FROM agents WHERE id = ?1)", [id], |r| r.get::<_, bool>(0))? {
            return Err(Error::invalid("agentIds", "no agent has this id"));
        }
        clean.push(id.clone());
    }
    Ok(clean)
}

fn change(id: &str, kind: ChangeKind) -> Vec<Change> {
    vec![Change::new(Collection::Plugins, id, kind)]
}

impl Store {
    pub fn list_plugins(&self) -> Result<Vec<Plugin>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(&format!("{SELECT} ORDER BY created_at, rowid"))?;
        let rows: Vec<_> = stmt.query_map([], read)?.collect::<rusqlite::Result<_>>()?;
        rows.into_iter().map(|row| build(&conn, row)).collect()
    }

    pub fn get_plugin(&self, id: &str) -> Result<Plugin> {
        validate::id("id", id)?;
        load(&self.lock(), id)
    }

    /// Add an MCP server. It starts off and untrusted. A skill pack cannot be added in this build.
    pub fn create_plugin(&self, input: NewPlugin) -> Result<Plugin> {
        if input.kind != PluginKind::Mcp {
            return Err(Error::invalid("kind", "only an MCP server can be added in this build"));
        }
        let name = validate::line("name", &input.name, PLUGIN_NAME_MAX)?;
        let source = validate::mcp_source("source", &input.source)?;
        let (id, now) = (new_id(), now_ms());
        let plugin = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            if tx.query_row("SELECT COUNT(*) FROM plugins", [], |r| r.get::<_, i64>(0))? >= PLUGINS_MAX as i64 {
                return Err(Error::conflict("limit_reached", format!("Orbit keeps at most {PLUGINS_MAX} plugins: remove one first")));
            }
            if tx.query_row("SELECT EXISTS (SELECT 1 FROM plugins WHERE name = ?1 COLLATE NOCASE)", [&name], |r| r.get::<_, bool>(0))? {
                return Err(Error::conflict("plugin_exists", "a plugin with this name exists"));
            }
            tx.execute(
                "INSERT INTO plugins (id, kind, name, source, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                params![id, input.kind.as_str(), name, source, now],
            )?;
            tx.commit()?;
            load(&conn, &id)?
        };
        self.emit(change(&id, ChangeKind::Created));
        Ok(plugin)
    }

    /// Change only a catalog package version. No installer runs during review.
    #[cfg(target_os = "macos")]
    pub fn change_plugin_version(&self, id: &str, expected: &str, version: &str) -> Result<Plugin> {
        validate::id("id", id)?;
        let invalid = || Error::invalid("version", "review the current package and an exact release version");
        let exact = |v: &str| v.split('.').count() == 3 && v.split('.').all(|n| {
            n.parse::<u32>().is_ok_and(|i| i.to_string() == n)
        });
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let current = load(&tx, id)?;
        if current.source != expected || current.enabled || current.trusted {
            return Err(Error::invalid("source", "disable and untrust the current version first"));
        }
        let (base, suffix, old) = [("npx -y @shopify/dev-mcp", ""), ("npx -y @playwright/mcp", " --isolated")]
            .into_iter().find_map(|(base, suffix)| {
                let rest = expected.strip_prefix(base)?.strip_suffix(suffix)?;
                (rest.is_empty() || rest == "@latest" || rest.strip_prefix('@').is_some_and(exact)).then_some((base, suffix, rest))
            }).ok_or_else(invalid)?;
        let next = if version == "restore" {
            let prior = current.previous_source.ok_or_else(invalid)?;
            if !prior.strip_prefix(base).and_then(|s|s.strip_suffix(suffix)).and_then(|s|s.strip_prefix('@')).is_some_and(exact) {
                return Err(invalid());
            }
            prior
        } else if exact(version) {
            format!("{base}@{version}{suffix}")
        } else { return Err(invalid()); };
        if expected == next { return Err(invalid()); }
        tx.execute_batch("CREATE TABLE IF NOT EXISTS plugin_rollback(id TEXT PRIMARY KEY REFERENCES plugins(id) ON DELETE CASCADE, source TEXT NOT NULL)")?;
        if old.strip_prefix('@').is_some_and(exact) {
            tx.execute("INSERT OR REPLACE INTO plugin_rollback(id,source) VALUES(?1,?2)",params![id,expected])?;
        }
        tx.execute("UPDATE plugins SET source=?2,test_status=NULL,test_detail=NULL,test_tools=NULL,updated_at=?3 WHERE id=?1",params![id,next,now_ms()])?;
        tx.execute("DELETE FROM plugin_agents WHERE plugin_id=?1",[id])?;
        let plugin = load(&tx,id)?;
        tx.commit()?;
        drop(conn);
        self.emit(change(id, ChangeKind::Updated));
        Ok(plugin)
    }

    /// Switch a plugin on or off, trust it, or choose the agents that may use it. A missing field stays.
    pub fn update_plugin(&self, id: &str, patch: PluginPatch) -> Result<Plugin> {
        validate::id("id", id)?;
        let plugin = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let current = load(&tx, id)?;
            let agents = patch.agent_ids.as_deref().map(|ids| check_agents(&tx, ids)).transpose()?;
            tx.execute(
                "UPDATE plugins SET enabled = ?2, trusted = ?3, updated_at = ?4 WHERE id = ?1",
                params![id, patch.enabled.unwrap_or(current.enabled), patch.trusted.unwrap_or(current.trusted), now_ms()],
            )?;
            if let Some(agents) = agents {
                tx.execute("DELETE FROM plugin_agents WHERE plugin_id = ?1", [id])?;
                for agent in agents {
                    tx.execute("INSERT INTO plugin_agents (plugin_id, agent_id) VALUES (?1, ?2)", params![id, agent])?;
                }
            }
            tx.commit()?;
            load(&conn, id)?
        };
        self.emit(change(id, ChangeKind::Updated));
        Ok(plugin)
    }

    /// Keep the result of a test. `detail` is text that Orbit wrote. At most [`TOOLS_MAX`] names are kept, each cut to 128 characters.
    pub fn record_plugin_test(&self, id: &str, ready: bool, detail: &str, tools: &[String]) -> Result<Plugin> {
        validate::id("id", id)?;
        let kept: Vec<String> = tools.iter().take(TOOLS_MAX).map(|name| name.chars().filter(|c| !c.is_control()).take(TOOL_NAME_MAX).collect()).collect();
        let tools_json = serde_json::to_string(&kept).map_err(|_| Error::Corrupt("plugin tools".to_owned()))?;
        let plugin = {
            let conn = self.lock();
            let changed = conn.execute(
                "UPDATE plugins SET test_status = ?2, test_detail = ?3, test_tools = ?4, updated_at = ?5 WHERE id = ?1",
                params![id, if ready { "ready" } else { "failed" }, detail, tools_json, now_ms()],
            )?;
            if changed == 0 {
                return Err(Error::NotFound { what: "plugin" });
            }
            load(&conn, id)?
        };
        self.emit(change(id, ChangeKind::Updated));
        Ok(plugin)
    }

    pub fn delete_plugin(&self, id: &str) -> Result<()> {
        validate::id("id", id)?;
        if self.lock().execute("DELETE FROM plugins WHERE id = ?1", [id])? == 0 {
            return Err(Error::NotFound { what: "plugin" });
        }
        self.emit(change(id, ChangeKind::Deleted));
        Ok(())
    }
}

#[cfg(all(test, target_os="macos"))]
#[test]
fn pinned_plugin_update_and_restore() {
    use std::sync::Arc;
    let dir=tempfile::tempdir().unwrap();
    let store=Store::open(dir.path(),Arc::new(|_|{})).unwrap();
    let p=store.create_plugin(NewPlugin{kind:PluginKind::Mcp,name:"docs".into(),source:"npx -y @playwright/mcp --isolated".into()}).unwrap();
    assert!(store.change_plugin_version(&p.id,&p.source,"1.2.3 --unsafe").is_err());
    let one=store.change_plugin_version(&p.id,&p.source,"1.2.3").unwrap();
    assert!(one.previous_source.is_none());
    assert!(store.change_plugin_version(&p.id,&p.source,"1.2.4").is_err());
    let two=store.change_plugin_version(&p.id,&one.source,"1.2.4").unwrap();
    assert_eq!(two.source,"npx -y @playwright/mcp@1.2.4 --isolated");
    let restored=store.change_plugin_version(&p.id,&two.source,"restore").unwrap();
    assert_eq!(restored.source,one.source);
    assert!(!restored.enabled && !restored.trusted);
}
