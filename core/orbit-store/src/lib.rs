//! orbit-store: the one SQLite file of Orbit data (ADR-023).
//!
//! M1a holds agents (with append-only soul versions) and tasks (with an event log). M1b adds memory and brain.
//! M1c adds the read-only reader of source folders (`index`). M1d-1 adds workflows, routines, and run records.
//! M1d-2 adds Orbit's own notes about projects, plugin definitions, and read-only readers of known local places (`readers`).
//! M1d-3 adds reply drafts and the Home dashboard (counts, brief and notices derived from the data above).
//! M2 adds usage events (token counts that the proxy observes, ADR-030).
//! Computer control (ADR-037) adds its settings and a content-free audit log.
//! One writer connection sits behind a mutex. Every public call is one transaction.
//! The store never takes input from a model: only the UI path writes here.
mod agent_assignments;
mod agent_files;
mod agent_sync;
mod shared_matches;
mod agents;
mod agent_proposals;
mod app_proposals;
mod apps;
mod background_files;
mod brain;
mod computer;
mod computer_metrics;
mod dashboard;
mod error;
mod improvements;
mod index;
mod memory;
mod migrate;
mod plugins;
mod preferences_files;
pub mod private_fs;
mod projects;
mod rag;
mod memory_auto;
mod ceo_agents;
mod readers;
mod hub_files;
mod skill_files;
mod replies;
mod routines;
mod runs;
mod screen_learn;
mod tasks;
pub mod time;
mod usage;
mod validate;
mod workflows;
mod workflow_executions;

pub use brain::{folder_path, BrainEdge, BrainGraph, BrainNode, BrainNodeKind, BrainSource, NewNote, SourcePatch, SourceStatus};
pub use rag::{RagEmbedBatch, RagEmbeddingInput, RagHit, RagNeighbor, RagRequest, RagResponse, RagStats, UnembeddedRagNode};
pub use screen_learn::{ScreenControl, ScreenControlInput, ScreenMemoryEntry, ScreenRecipe, ScreenRecipeInput, ScreenRecipeStep};
pub use agent_files::{AGENT_FOLDERS_MAX, AGENT_JSON_MAX, AGENTS_DIR, EXPORT_MARKER};
pub use agent_sync::AgentProblem;
pub use background_files::{AddError as BackgroundAddError, BACKGROUND_MAX_BYTES, BACKGROUNDS_DIR, BACKGROUNDS_MAX, BackgroundData, BackgroundFile, add_background, background_content_type, detect_background_format, list_backgrounds, read_background, remove_background, sanitize_background_stem, valid_background_name};
pub use preferences_files::{PREFERENCES_FILE, PREFS_FILE_MAX, PREFS_KEY_MAX, PREFS_KEYS_MAX, PREFS_VALUE_MAX};
pub use agent_proposals::{AgentProposal, MAX_AGENT_PROPOSALS, NewAgentProposal, ProposedWorker};
pub use app_proposals::{AppProposal, AppProposalPage, MAX_PROPOSALS, NewAppProposal, ProposalAction};
pub use apps::{APP_DESCRIPTION_MAX, APP_HTML_MAX_BYTES, APP_NAME_MAX, APP_NOTE_KEY_MAX, APP_NOTE_VALUE_MAX_BYTES, APP_NOTES_MAX, APP_NOTES_MAX_BYTES, App, AppPage, AppKind, AppRestore, AppSource, AppUpdate, AppVersion, AppVersionPage, APP_VERSIONS_KEPT, MAX_APPS, NewApp, check_content, check_page, valid_app_id};
pub use agents::{Agent, AgentOrigin, AgentPatch, AgentStatus, AgentTier, AgentUsage, NewAgent, SoulText, SoulVersion};
pub use ceo_agents::{MAX_CEO_AGENTS, MAX_CEO_SKILLS, MAX_CEO_SKILL_BYTES};
pub use computer::{COMPUTER_AUDIT_LIMIT, COMPUTER_AUDIT_RETENTION_DAYS, ComputerAuditInput, ComputerAuditRow, ComputerSettings, ComputerSettingsPatch, check_halt_chord};
pub use dashboard::{AutomationCounts, Brief, Capabilities, DashboardCounts, MemoryCounts, NEEDS_YOU_LIMIT, NeedsKind, NeedsYouItem, Notice, TaskCounts, age_label, brief_lines};
pub use error::{Error, Result};
pub use improvements::{Improvement, ImprovementKind, ImprovementState, NewImprovement, AgentReview, LowTask, TargetText, IMPROVEMENTS_MAX};
pub use index::SyncReport;
mod suggestion_source;
pub use suggestion_source::SuggestionSource;
pub use memory::{MemoryItem, MemoryKind, MemoryStatus, MemorySuggestion, NewMemoryItem};
pub use migrate::{LATEST_SCHEMA_VERSION, MIGRATIONS, Migration};
pub use plugins::{NewPlugin, Plugin, PluginKind, PluginPatch, PluginStatus};
pub use projects::ProjectMeta;
pub use memory_auto::{FACTS_MAX, looks_secret};
mod skill_changes;
pub use skill_changes::{RunSkill, SkillChange, SkillChangeDraft, SkillChangeReview};
pub use skill_files::{NewOwnSkill, OWN_SKILL_PREFIX, OwnSkill, OwnSkillPatch, create_own_skill, delete_own_skill, get_own_skill, list_own_skills, update_own_skill};
pub use skill_files::{SkillVersion, SkillVersionComparison};
pub use hub_files::{HUB_FOLDER_MAX, HUB_SKILLS_MAX, HubInstall, fnv_hex, install_hub_skill, list_hub_installs, read_hub_source, repo_ok, uninstall_hub_skill, update_hub_skill, version_of, write_hub_source};
pub use readers::{DiskSkill, folder_name_ok, front_matter, front_value, SkillRoot, SkillScan, git_branch, project_skill_root, scan_skills, user_skill_root};
pub use replies::{CHANNEL_MAX, DRAFT_MAX, MAX_REPLY_DRAFTS, MESSAGE_EXCERPT_MAX, NewReplyDraft, ReplyDraft, ReplyScope, ReplyState, SOURCE_REF_MAX, SavedDraft, excerpt, strip_controls};
pub use routines::{NewRoutine, Routine, RoutinePatch};
pub use runs::{RunOwner, RunRecord, RunResult};
pub use tasks::{NewTask, Task, TaskDetail, TaskEvent, TaskPatch, TaskRunLane, TaskState, can_move};
pub use usage::{MAX_TOKENS, MAX_TZ_OFFSET_MIN, Recorded, USAGE_RETENTION_DAYS, UsageByModel, UsageByProvider, UsageDay, UsageFact, UsageGlance, UsageRange, UsageSummary, UsageTotals};
pub use workflow_executions::WorkflowExecution;
pub use workflows::{Layout, NewWorkflow, NodePosition, Step, Trigger, Workflow, WorkflowPatch};

#[cfg(all(test, unix))]
use std::os::unix::fs::PermissionsExt;
use rusqlite::Connection;
use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, atomic::AtomicBool},
    time::Duration,
};

/// The file name inside the data directory.
pub const DB_FILE: &str = "orbit.sqlite";
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Collection {
    Agents,
    Tasks,
    Memory,
    Brain,
    Workflows,
    Routines,
    Projects,
    Skills,
    Plugins,
    Replies,
    Dashboard,
    Computer,
    Apps,
    Improvements,
    Preferences,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Created,
    Updated,
    Deleted,
}

/// A change notice. `id` is absent when a whole collection changed (for example a delete that clears links).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Change {
    pub collection: Collection,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub kind: ChangeKind,
}

impl Change {
    pub(crate) fn new(collection: Collection, id: &str, kind: ChangeKind) -> Self {
        Self { collection, id: Some(id.to_owned()), kind }
    }
}

/// Called after a transaction commits, outside the lock. It must not block.
pub type Notifier = Arc<dyn Fn(Change) + Send + Sync>;

pub struct Store {
    // ponytail: one connection for reads and writes. Add a read pool if a list call ever shows up in a profile.
    conn: Mutex<Connection>,
    notify: Notifier,
    path: PathBuf,
    /// Source folders that a reader thread is working on, with the flag that cancels it (M1c).
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// Agent files (ADR-154): folder names of the agents, bad folders, the last fingerprint.
    agent_files: Mutex<agent_sync::FileState>,
    /// The preferences file (ADR-164): the last good copy, the revision, the problems.
    prefs: Mutex<preferences_files::PrefState>,
    improvement_decision: Mutex<()>,
}

impl Store {
    /// Open (and create) `<dir>/orbit.sqlite`. The file is private (0600). New migrations run now.
    /// Refuses a file whose schema is newer than this build.
    pub fn open(dir: &Path, notify: Notifier) -> Result<Self> {
        Self::open_with(dir, notify, MIGRATIONS)
    }

    pub fn open_with(dir: &Path, notify: Notifier, migrations: &[Migration]) -> Result<Self> {
        std::fs::create_dir_all(dir)?;
        let path = dir.join(DB_FILE);
        // Create the file private before SQLite touches it. SQLite gives -wal and -shm the same mode.
        crate::private_fs::file().create(true).append(true).open(&path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        }
        let mut conn = Connection::open(&path)?;
        conn.busy_timeout(BUSY_TIMEOUT)?;
        conn.query_row("PRAGMA journal_mode = WAL", [], |row| row.get::<_, String>(0))?;
        conn.pragma_update(None, "synchronous", "FULL")?;
        conn.pragma_update(None, "foreign_keys", true)?;
        // A delete overwrites the old bytes. This is what makes "forget" a real delete (ADR-024).
        conn.pragma_update(None, "secure_delete", true)?;
        migrate::run(&mut conn, &path, migrations)?;
        // A killed run leaves `syncing` behind. No reader runs now, so the status is not true any more.
        if conn.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE name = 'brain_sources')", [], |r| r.get::<_, bool>(0))? {
            conn.execute("UPDATE brain_sources SET status = CASE WHEN last_sync_at IS NULL THEN 'idle' ELSE 'synced' END WHERE status = 'syncing'", [])?;
        }
        // Old usage rows go when the file opens. The proxy repeats this once a day (ADR-030).
        if conn.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE name = 'usage_events')", [], |r| r.get::<_, bool>(0))? {
            usage::prune(&conn, time::now_ms(), USAGE_RETENTION_DAYS)?;
        }
        // Old computer control audit rows go after 90 days (ADR-037).
        if conn.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE name = 'computer_audit')", [], |r| r.get::<_, bool>(0))? {
            computer::prune_audit(&conn, time::now_ms(), COMPUTER_AUDIT_RETENTION_DAYS)?;
        }
        let store = Self { conn: Mutex::new(conn), notify, path, running: Mutex::default(), agent_files: Mutex::default(), prefs: Mutex::default(), improvement_decision: Mutex::default() };
        store.open_agent_files();
        store.open_preferences();
        Ok(store)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The highest applied migration.
    pub fn schema_version(&self) -> Result<u32> {
        migrate::version(&self.lock())
    }

    fn lock(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// After a delete: move the write-ahead log into the file and cut it to zero. Without this the log keeps the old
    /// text until SQLite checkpoints by itself. `secure_delete` already zeroed the old bytes in the pages.
    pub(crate) fn scrub(&self) -> Result<()> {
        self.lock().query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
        Ok(())
    }

    fn emit(&self, changes: Vec<Change>) {
        for change in changes {
            (self.notify)(change);
        }
    }
}

/// A new id: a random UUID in lower-case hyphen form.
pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// True when `id` looks like an id this store makes.
pub fn is_valid_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_digit() || (b'a'..=b'f').contains(&b),
        })
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_index;
#[cfg(test)]
mod tests_library;
#[cfg(test)]
mod tests_automations;
#[cfg(test)]
mod tests_dashboard;
#[cfg(test)]
mod tests_memory;
#[cfg(test)]
mod tests_usage;
#[cfg(test)]
mod tests_computer;
#[cfg(test)]
mod tests_apps;
#[cfg(test)]
mod tests_agent_proposals;
#[cfg(test)]
mod tests_ceo_agents;
#[cfg(test)]
mod tests_app_proposals;
#[cfg(test)]
mod tests_replies;
#[cfg(test)]
mod tests_tier;
#[cfg(test)]
mod tests_agent_files;
#[cfg(test)]
mod tests_improvements;
#[cfg(test)]
mod tests_preferences;

#[cfg(test)]
mod tests_agent_assignments;
pub use brain::journal::WriteMemory;
pub use brain::SourceChunk;

#[cfg(target_os = "macos")]
pub use hub_files::review_hub_change;
