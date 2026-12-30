//! Agent files and the database (ADR-154). The files in `<data dir>/agents/` win. The database is a cache with the runtime data.
//!
//! - Export (once): when `agents/.exported` is missing, every agent row is written to files, then the marker.
//! - Write-through: a store write that changes an agent writes the files first, then commits the database.
//! - Reconcile (at open, then every 2 seconds by a poll): the files change the database. Bad files are skipped and listed.
//!
//! Lock order: the connection first, then `agent_files`.
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store,
    agent_files::{
        AGENTS_DIR, AgentFile, EXPORT_MARKER, Entry, Signature, claim_folder, ensure_root, read_bytes_opt, read_folder, real_dir,
        remove_folder, scan, signature, write_atomic, write_json, write_soul, check_removable, JSON_FILE, SOUL_FILE,
    },
    agents::{AGENT_SELECT, Agent, AgentStatus, AgentTier, delete_rows, exists, insert_soul, load, read_agent},
    new_id,
    time::now_ms,
};
use rusqlite::{Connection, params};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, MutexGuard},
    time::Duration,
};

const POLL_EVERY: Duration = Duration::from_secs(2);
const INERT_KIT: &str = "think";
/// The level and the manager of each agent before ADR-185.
const OLD_LEVELS: &str = ".levels-before-bots.json";

/// One bad agent folder. `problem` is a sentence for the owner.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentProblem {
    pub folder: String,
    pub problem: String,
}

#[derive(Default)]
pub(crate) struct FileState {
    /// Agent id -> folder name. The folder name never changes.
    slugs: HashMap<String, String>,
    problems: Vec<AgentProblem>,
    sig: Option<Signature>,
}

/// What a write-through did, so a failed commit can put the files back.
pub(crate) struct Undo {
    id: String,
    slug: String,
    was_new: bool,
    old_json: Option<Vec<u8>>,
    old_soul: Option<Vec<u8>>,
}

fn problem(folder: &str, text: impl Into<String>) -> AgentProblem {
    AgentProblem { folder: folder.to_owned(), problem: text.into() }
}

fn taken_on_disk(root: &Path, name: &str) -> bool {
    fs::symlink_metadata(root.join(name)).is_ok()
}

/// Make the folder for a new agent and map it. Retries when another process takes the name first.
fn claim_slug(root: &Path, name: &str, st: &mut FileState) -> Result<String> {
    loop {
        let slug = crate::agent_files::pick_slug(name, |c| taken_on_disk(root, c));
        if claim_folder(root, &slug)? {
            st.slugs.retain(|_, s| *s != slug); // an old mapping to a folder that is gone
            return Ok(slug);
        }
    }
}

/// The file of an agent. `slug_of` maps a manager id to its folder name.
fn file_of(a: &Agent, created_at: i64, slug_of: &dyn Fn(&str) -> Option<String>) -> Result<AgentFile> {
    let reports_to = match &a.reports_to {
        Some(m) => Some(slug_of(m).ok_or_else(|| Error::rejected("manager_without_folder", "the manager has no folder in agents/; wait two seconds and try again"))?),
        None => None,
    };
    Ok(AgentFile {
        schema: 1,
        id: Some(a.id.clone()),
        name: a.name.clone(),
        role: a.role.clone(),
        tier: a.tier.as_str().to_owned(),
        department: a.department.clone(),
        reports_to,
        model: a.model.clone(),
        paused: a.status == AgentStatus::Paused,
        browser: a.browser,
        folder_grants: a.folder_grants.clone(),
        skill_ids: a.skill_ids.clone(),
        created_at: Some(created_at),
        max_runs: Some(a.max_runs.into()),
    })
}

fn created_at(conn: &Connection, id: &str) -> Result<i64> {
    Ok(conn.query_row("SELECT created_at FROM agents WHERE id = ?1", [id], |r| r.get(0))?)
}

impl Store {
    pub(crate) fn agents_root(&self) -> PathBuf {
        self.path.parent().unwrap_or_else(|| Path::new(".")).join(AGENTS_DIR)
    }

    fn files(&self) -> MutexGuard<'_, FileState> {
        self.agent_files.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The bad agent folders found by the last reconcile. Empty when all is fine.
    pub fn agent_problems(&self) -> Vec<AgentProblem> {
        self.files().problems.clone()
    }

    /// At open: export once, then reconcile. A failure is logged and does not stop the store.
    pub(crate) fn open_agent_files(&self) {
        if let Err(err) = self.export_agents().and_then(|()| self.make_all_workers()).and_then(|()| self.reconcile_agents()) {
            tracing::error!(error = %err, "the agent files did not sync at open");
        }
    }

    /// ADR-185. The owner leads and each project has a bot, so every agent is a worker with no manager. The files win, so this changes the files.
    /// The levels from before stay in [`OLD_LEVELS`], written once and before the first change. A second start finds nothing to do.
    fn make_all_workers(&self) -> Result<()> {
        let root = self.agents_root();
        if fs::symlink_metadata(root.join(EXPORT_MARKER)).is_err() {
            return Ok(());
        }
        let Ok((entries, _)) = scan(&root) else { return Ok(()) };
        let agents: Vec<(String, AgentFile)> = entries
            .into_iter()
            .filter_map(|entry| match entry {
                Entry::Folder(slug) => read_folder(&root, &slug).1.ok().map(|raw| (slug, raw.file)),
                Entry::Refused(..) => None,
            })
            .filter(|(_, file)| file.tier != AgentTier::Agent.as_str() || file.reports_to.is_some())
            .collect();
        if agents.is_empty() {
            return Ok(());
        }
        let snapshot = root.join(OLD_LEVELS);
        if fs::symlink_metadata(&snapshot).is_err() {
            let old: serde_json::Map<String, serde_json::Value> = agents
                .iter()
                .map(|(slug, file)| (slug.clone(), serde_json::json!({"tier": file.tier, "reportsTo": file.reports_to})))
                .collect();
            write_atomic(&snapshot, serde_json::Value::Object(old).to_string().as_bytes())?;
        }
        for (slug, mut file) in agents {
            file.tier = AgentTier::Agent.as_str().to_owned();
            file.reports_to = None;
            write_json(&root, &slug, &file)?;
        }
        Ok(())
    }

    /// Start the 2 second poll. It stops when the store is dropped.
    pub fn start_agent_poll(self: &Arc<Self>) {
        self.start_agent_poll_with_library(None);
    }

    pub(crate) fn agent_files_current(&self) -> bool {
        let Some(sig) = signature(&self.agents_root()) else { return false };
        let st = self.files();
        st.problems.is_empty() && st.sig.as_ref() == Some(&sig)
    }

    pub fn start_agent_poll_with_library(self: &Arc<Self>, home: Option<PathBuf>) {
        let refresh = move |store: &Store| {
            if let Some(home) = home.as_deref()
                && let Err(error) = store.refresh_shared_skills(home)
            {
                tracing::warn!(%error, "shared skill matching unavailable");
            }
        };
        refresh(self);
        let weak = Arc::downgrade(self);
        let spawned = std::thread::Builder::new().name("orbit-agent-files".into()).spawn(move || {
            let mut checks = 0;
            loop {
                std::thread::sleep(POLL_EVERY);
                let Some(store) = weak.upgrade() else { break };
                let changed = store.poll_agent_files();
                store.poll_preferences();
                checks += 1;
                if changed || checks >= 15 {
                    refresh(&store);
                    checks = 0;
                }
            }
        });
        if let Err(err) = spawned {
            tracing::error!(error = %err, "the agent file poll did not start");
        }
    }

    /// One poll step: reconcile only when the folder list, a time or a size changed.
    pub fn poll_agents(&self) {
        self.poll_agent_files();
    }

    fn poll_agent_files(&self) -> bool {
        let Some(sig) = signature(&self.agents_root()) else { return false };
        if self.files().sig.as_ref() == Some(&sig) {
            return false;
        }
        if let Err(err) = self.reconcile_agents() {
            tracing::warn!(error = %err, "the agent files did not sync");
            self.files().sig = Some(sig); // try again when something changes
            return false;
        }
        true
    }

    // ---- export ----

    /// The one-time export of every agent row to files. Skipped when `agents/.exported` exists. Never changes the database.
    pub(crate) fn export_agents(&self) -> Result<()> {
        let root = self.agents_root();
        if fs::symlink_metadata(root.join(EXPORT_MARKER)).is_ok() {
            return Ok(());
        }
        let conn = self.lock();
        let mut st = self.files();
        ensure_root(&root)?;
        let agents = conn
            .prepare(&format!("{AGENT_SELECT} ORDER BY a.created_at, a.rowid"))?
            .query_map([], read_agent)?
            .map(|r| r?)
            .collect::<Result<Vec<Agent>>>()?;
        // A folder that already holds the id of a row stays as it is.
        let mut slugs: HashMap<String, String> = HashMap::new();
        if let Ok((entries, _)) = scan(&root) {
            for entry in entries {
                if let Entry::Folder(slug) = entry
                    && let (Some(id), _) = read_folder(&root, &slug)
                {
                    slugs.insert(id, slug);
                }
            }
        }
        let mut made: Vec<String> = Vec::new();
        let done = (|| -> Result<()> {
            for a in &agents {
                if !slugs.contains_key(&a.id) {
                    let slug = claim_slug(&root, &a.name, &mut st)?;
                    made.push(slug.clone());
                    slugs.insert(a.id.clone(), slug);
                }
            }
            for a in agents.iter().filter(|a| made.contains(&slugs[&a.id])) {
                let file = file_of(a, created_at(&conn, &a.id)?, &|m| slugs.get(m).cloned())?;
                write_soul(&root, &slugs[&a.id], &a.soul)?;
                write_json(&root, &slugs[&a.id], &file)?;
            }
            write_atomic(&root.join(EXPORT_MARKER), b"1\n")
        })();
        if let Err(err) = done {
            for slug in &made {
                let _ = remove_folder(&root, slug);
            }
            return Err(err);
        }
        st.slugs.extend(slugs);
        Ok(())
    }

    // ---- write-through ----

    /// Write the files of agent `id` from its current state in `conn` (inside the caller's transaction).
    /// `with_soul` writes `soul.md` too. A new folder always gets both. On an error the files are as before.
    pub(crate) fn files_write(&self, conn: &Connection, id: &str, with_soul: bool) -> Result<Undo> {
        let root = self.agents_root();
        let agent = load(conn, id)?;
        let created = created_at(conn, id)?;
        let mut st = self.files();
        let known = st.slugs.get(id).filter(|s| real_dir(&root.join(s))).cloned();
        let (slug, was_new) = match known {
            Some(s) => (s, false),
            None => (claim_slug(&root, &agent.name, &mut st)?, true),
        };
        let undo = Undo {
            id: id.to_owned(),
            old_json: read_bytes_opt(&root.join(&slug).join(JSON_FILE)),
            old_soul: read_bytes_opt(&root.join(&slug).join(SOUL_FILE)),
            slug: slug.clone(),
            was_new,
        };
        let written = file_of(&agent, created, &|m| st.slugs.get(m).cloned()).and_then(|file| {
            if with_soul || was_new {
                write_soul(&root, &slug, &agent.soul)?;
            }
            write_json(&root, &slug, &file)
        });
        match written {
            Ok(()) => {
                st.slugs.insert(id.to_owned(), slug);
                Ok(undo)
            }
            Err(err) => {
                Self::undo_files(&root, &mut st, undo);
                Err(err)
            }
        }
    }

    /// Put the files back as they were before `files_write`. Used when the commit fails.
    pub(crate) fn files_undo(&self, undo: Undo) {
        let root = self.agents_root();
        Self::undo_files(&root, &mut self.files(), undo);
    }

    fn undo_files(root: &Path, st: &mut FileState, u: Undo) {
        if u.was_new {
            let _ = remove_folder(root, &u.slug);
            st.slugs.remove(&u.id);
            return;
        }
        let dir = root.join(&u.slug);
        for (name, old) in [(SOUL_FILE, u.old_soul), (JSON_FILE, u.old_json)] {
            if let Some(bytes) = old {
                let _ = write_atomic(&dir.join(name), &bytes);
            }
        }
    }

    /// Before a delete: refuse when the folder holds files that Orbit did not make.
    pub(crate) fn files_check_delete(&self, id: &str) -> Result<()> {
        match self.files().slugs.get(id) {
            Some(slug) => check_removable(&self.agents_root(), slug),
            None => Ok(()),
        }
    }

    /// Remove the folder of a deleted agent and forget its slug.
    pub(crate) fn files_remove(&self, id: &str) -> Result<()> {
        let mut st = self.files();
        if let Some(slug) = st.slugs.get(id).cloned() {
            remove_folder(&self.agents_root(), &slug)?;
            st.slugs.remove(id);
        }
        Ok(())
    }

    // ---- reconcile ----

    /// Files win: change the database to match `agents/`. Changes nothing when `agents/` cannot be read.
    /// Order: scan, read and check each folder, find rows with no folder, drop bad agents, write back ids,
    /// then one transaction (deletes, inserts and updates, links), then the change events.
    pub fn reconcile_agents(&self) -> Result<()> {
        let root = self.agents_root();
        let changes = {
            let mut conn = self.lock();
            let mut st = self.files();
            if fs::symlink_metadata(root.join(EXPORT_MARKER)).is_err() {
                return Ok(()); // the export did not run: nothing is a deletion yet
            }
            let (entries, more) = match scan(&root) {
                Ok(found) => found,
                Err(err) => {
                    tracing::warn!(error = %err, "agents/ cannot be read; the agent files are left as they are");
                    return Ok(());
                }
            };
            reconcile_locked(&mut conn, &mut st, &root, entries, more)?
        };
        self.emit(changes);
        Ok(())
    }
}

/// The checked capacity of a candidate file. `validate` ran already, so the value is good.
fn runs(f: &AgentFile) -> u32 {
    f.max_runs_checked().unwrap_or(crate::agents::DEFAULT_MAX_RUNS)
}

struct Cand {
    slug: String,
    id: String,
    file: AgentFile,
    tier: AgentTier,
    soul: String,
    rewrite: bool,
}

/// Read and check every folder. Returns the good candidates, the ids that have a folder, and whether an unknown folder exists.
fn read_all(root: &Path, st: &FileState, entries: Vec<Entry>, more: bool, problems: &mut Vec<AgentProblem>) -> (Vec<Cand>, HashSet<String>, bool) {
    let by_slug: HashMap<&String, &String> = st.slugs.iter().map(|(id, slug)| (slug, id)).collect();
    let mut cands: Vec<Cand> = Vec::new();
    let mut with_folder: HashSet<String> = HashSet::new();
    let mut unknown = more; // more than the limit: some folders were not read
    let mut seen: HashSet<String> = HashSet::new();
    for entry in entries {
        let (slug, refused) = match entry {
            Entry::Refused(name, why) => (name, Some(why)),
            Entry::Folder(slug) => (slug, None),
        };
        let retained = by_slug.get(&slug).map(|id| (*id).clone());
        let mut bad = |text: String, known: Option<String>, with_folder: &mut HashSet<String>, unknown: &mut bool| {
            problems.push(problem(&slug, text));
            match known.or_else(|| retained.clone()) {
                Some(id) => {
                    with_folder.insert(id);
                }
                None => *unknown = true,
            }
        };
        if let Some(why) = refused {
            bad(why, None, &mut with_folder, &mut unknown);
            continue;
        }
        let (known, read) = read_folder(root, &slug);
        let mut raw = match read {
            Ok(raw) => raw,
            Err(text) => {
                bad(text, known, &mut with_folder, &mut unknown);
                continue;
            }
        };
        let tier = match raw.file.validate() {
            Ok(tier) => tier,
            Err(text) => {
                bad(text, known, &mut with_folder, &mut unknown);
                continue;
            }
        };
        let had_id = raw.file.id.is_some();
        let id = raw.file.id.clone().or_else(|| retained.clone()).unwrap_or_else(new_id);
        if !seen.insert(id.clone()) {
            problems.push(problem(&slug, "another folder has the same id"));
            continue;
        }
        with_folder.insert(id.clone());
        cands.push(Cand { slug, id, file: raw.file, tier, soul: raw.soul, rewrite: !had_id });
    }
    (cands, with_folder, unknown)
}

/// Drop candidates that break a rule that spans agents: same name, a second CEO.
fn drop_conflicts(conn: &Connection, cands: &mut Vec<Cand>, problems: &mut Vec<AgentProblem>) -> Result<()> {
    let mut names: HashSet<String> = HashSet::new();
    cands.retain(|c| {
        let fresh = names.insert(c.file.name.to_lowercase());
        if !fresh {
            problems.push(problem(&c.slug, "another agent folder has the same name"));
        }
        fresh
    });
    let db_ceo: Option<String> = conn.query_row("SELECT id FROM agents WHERE tier = 'ceo'", [], |r| r.get(0)).ok();
    let kept: Option<String> = match &db_ceo {
        Some(id) if cands.iter().any(|c| c.id == *id && c.tier == AgentTier::Ceo) => Some(id.clone()),
        Some(id) if !cands.iter().any(|c| c.id == *id) => None, // its file is bad, so it still is the CEO
        _ => cands.iter().find(|c| c.tier == AgentTier::Ceo).map(|c| c.id.clone()),
    };
    let outside = db_ceo.is_some_and(|id| !cands.iter().any(|c| c.id == id));
    cands.retain(|c| {
        let ok = c.tier != AgentTier::Ceo || (!outside && kept.as_deref() == Some(c.id.as_str()));
        if !ok {
            problems.push(problem(&c.slug, "only one agent can be the CEO"));
        }
        ok
    });
    Ok(())
}

/// Resolve `reportsTo` slugs: a manager that was deleted becomes none; a missing manager or a loop drops the agent.
fn drop_bad_links(cands: &mut Vec<Cand>, gone: &HashSet<String>, problems: &mut Vec<AgentProblem>) {
    for c in cands.iter_mut() {
        if c.file.reports_to.as_ref().is_some_and(|m| gone.contains(m)) {
            c.file.reports_to = None;
            c.rewrite = true;
        }
    }
    loop {
        let slugs: HashSet<String> = cands.iter().map(|c| c.slug.clone()).collect();
        let next: HashMap<String, Option<String>> = cands.iter().map(|c| (c.slug.clone(), c.file.reports_to.clone())).collect();
        let in_loop = |start: &str| {
            let mut at = next.get(start).cloned().flatten();
            for _ in 0..next.len() {
                match at {
                    Some(s) if s == start => return true,
                    Some(s) => at = next.get(&s).cloned().flatten(),
                    None => return false,
                }
            }
            false
        };
        let before = cands.len();
        cands.retain(|c| {
            if c.file.reports_to.as_ref().is_some_and(|m| !slugs.contains(m)) {
                problems.push(problem(&c.slug, "reportsTo names no valid agent folder"));
                return false;
            }
            if in_loop(&c.slug) {
                problems.push(problem(&c.slug, "reportsTo makes a loop"));
                return false;
            }
            true
        });
        if cands.len() == before {
            return;
        }
    }
}

fn reconcile_locked(conn: &mut Connection, st: &mut FileState, root: &Path, entries: Vec<Entry>, more: bool) -> Result<Vec<Change>> {
    let mut problems = Vec::new();
    let (mut cands, with_folder, unknown) = read_all(root, st, entries, more, &mut problems);
    // A row with no folder was deleted by the owner. Not when some folder cannot be tied to a row.
    let rows: Vec<String> = conn.prepare("SELECT id FROM agents")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    let doomed: Vec<String> = if unknown { Vec::new() } else { rows.iter().filter(|id| !with_folder.contains(*id)).cloned().collect() };
    let gone: HashSet<String> = doomed.iter().filter_map(|id| st.slugs.get(id).cloned()).collect();
    drop_conflicts(conn, &mut cands, &mut problems)?;
    drop_bad_links(&mut cands, &gone, &mut problems);
    // Write the id (and a cleared manager) back first. A file that cannot be written is skipped.
    let now = now_ms();
    cands.retain_mut(|c| {
        if !c.rewrite {
            return true;
        }
        c.file.id = Some(c.id.clone());
        c.file.created_at.get_or_insert(now);
        match write_json(root, &c.slug, &c.file) {
            Ok(()) => true,
            Err(err) => {
                problems.push(problem(&c.slug, format!("agent.json cannot be written: {err}")));
                false
            }
        }
    });
    let mut kinds: Vec<(String, ChangeKind)> = Vec::new();
    let mut extra: Vec<Change> = Vec::new();
    let tx = conn.transaction()?;
    for id in &doomed {
        extra.extend(delete_rows(&tx, id)?);
    }
    cands.sort_by_key(|c| c.tier == AgentTier::Ceo); // a CEO that steps down goes first, the new one last
    let id_of: HashMap<&str, &str> = cands.iter().map(|c| (c.slug.as_str(), c.id.as_str())).collect();
    for c in &cands {
        let f = &c.file;
        let mut changed = false;
        if exists(&tx, &c.id)? {
            let cur = load(&tx, &c.id)?;
            let status = match (f.paused, cur.status) {
                (true, _) => AgentStatus::Paused,
                (false, AgentStatus::Paused) => AgentStatus::Idle,
                (false, s) => s,
            };
            let differs = (&cur.name, &cur.role, &cur.model, cur.tier, &cur.department, cur.browser, &cur.folder_grants, &cur.skill_ids, cur.status)
                != (&f.name, &f.role, &f.model, c.tier, &f.department, f.browser, &f.folder_grants, &f.skill_ids, status) || cur.max_runs != runs(f);
            if differs {
                tx.execute(
                    "UPDATE agents SET name = ?2, role = ?3, status = ?4, model = ?5, browser = ?6, folder_grants = ?7, skill_ids = ?8,
                        tier = ?9, department = ?10, max_runs = ?12, updated_at = ?11 WHERE id = ?1",
                    params![c.id, f.name, f.role, status.as_str(), f.model, f.browser, json(&f.folder_grants), json(&f.skill_ids), c.tier.as_str(), f.department, now, runs(f)],
                )?;
                changed = true;
                if cur.skill_ids != f.skill_ids {
                    extra.push(Change { collection: Collection::Skills, id: None, kind: ChangeKind::Updated });
                }
            }
            if cur.soul != c.soul {
                insert_soul(&tx, &c.id, cur.soul_version + 1, &c.soul, now)?;
                tx.execute("UPDATE agents SET updated_at = ?2 WHERE id = ?1", params![c.id, now])?;
                changed = true;
            }
            if changed {
                kinds.push((c.id.clone(), ChangeKind::Updated));
            }
        } else {
            let status = if f.paused { AgentStatus::Paused } else { AgentStatus::Idle };
            tx.execute(
                "INSERT INTO agents (id, name, role, kit, status, model, browser, folder_grants, skill_ids, tier, department, created_at, updated_at, max_runs)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, ?13)",
                params![c.id, f.name, f.role, INERT_KIT, status.as_str(), f.model, f.browser, json(&f.folder_grants), json(&f.skill_ids), c.tier.as_str(), f.department, f.created_at.unwrap_or(now), runs(f)],
            )?;
            insert_soul(&tx, &c.id, 1, &c.soul, now)?;
            kinds.push((c.id.clone(), ChangeKind::Created));
        }
    }
    // Links come last: every manager row exists now.
    for c in &cands {
        let want: Option<&str> = c.file.reports_to.as_deref().and_then(|m| id_of.get(m).copied());
        let cur: Option<String> = tx.query_row("SELECT reports_to FROM agents WHERE id = ?1", [&c.id], |r| r.get(0))?;
        if cur.as_deref() != want {
            tx.execute("UPDATE agents SET reports_to = ?2, updated_at = ?3 WHERE id = ?1", params![c.id, want, now])?;
            if !kinds.iter().any(|(id, _)| *id == c.id) {
                kinds.push((c.id.clone(), ChangeKind::Updated));
            }
        }
    }
    tx.commit()?;
    for id in &doomed {
        st.slugs.remove(id);
    }
    for c in &cands {
        st.slugs.retain(|id, slug| *slug != c.slug || *id == c.id);
        st.slugs.insert(c.id.clone(), c.slug.clone());
    }
    for p in problems.iter().filter(|p| !st.problems.contains(p)) {
        tracing::warn!(folder = %p.folder, problem = %p.problem, "agent folder skipped");
    }
    problems.sort_by(|a, b| a.folder.cmp(&b.folder));
    st.problems = problems;
    st.sig = signature(root);
    let mut out: Vec<Change> = kinds.into_iter().map(|(id, kind)| Change::new(Collection::Agents, &id, kind)).collect();
    out.extend(extra);
    Ok(out)
}

fn json(list: &[String]) -> String {
    serde_json::to_string(list).unwrap_or_else(|_| "[]".into())
}
