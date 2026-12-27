//! Workflows (ADR-026): a trigger, up to 8 agent steps and the canvas position of each node.
//! The store keeps definitions only. Nothing here starts a run, and nothing here parses a schedule.
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store, new_id,
    runs::ser_iso_opt,
    time::now_ms,
    validate::{self, PROMPT_MAX, TITLE_MAX},
};
use rusqlite::{Connection, Transaction, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

/// The most steps in one workflow. Equal to `MAX_STEPS` in `web/src/orbit/automations/geometry.ts`.
pub const MAX_STEPS: usize = 8;
pub const MAX_WORKFLOWS: usize = 200;
/// The node id of the trigger in a layout.
pub const TRIGGER_NODE: &str = "trigger";
const COPY_SUFFIX: &str = " copy";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Trigger {
    Manual {},
    /// `every` is the one text of the schedule picker (ADR-013). The store checks length and characters only.
    Schedule { every: String },
    Event { name: String },
}

/// A step. `agent_id` is empty when no agent is chosen (a draft) or when the agent was deleted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Step {
    pub id: String,
    pub agent_id: String,
    pub prompt: String,
    /// The ids of the steps that must finish first (ADR-114). `None` means the step before this one. An empty list means "start at once".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depends_on: Option<Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodePosition {
    pub x: f64,
    pub y: f64,
}

pub type Layout = BTreeMap<String, NodePosition>;

fn personal_steps(steps: &[Step]) -> bool {
    steps.iter().any(|step| {
        step.id.strip_prefix("pilot_").and_then(|tail| tail.split_once('_'))
            .is_some_and(|(key, index)| key.len() == 24 && key.bytes().all(|b| b.is_ascii_hexdigit())
                && !index.is_empty() && index.bytes().all(|b| b.is_ascii_digit()))
    })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workflow {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub trigger: Trigger,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub steps: Vec<Step>,
    pub layout: Layout,
    /// The start of the newest run record. `null` while no run was ever recorded.
    #[serde(serialize_with = "ser_iso_opt")]
    pub last_run_at: Option<i64>,
    /// Watermark read by the owning sidecar. It is reset when the timer configuration changes.
    #[serde(skip)]
    pub schedule_checked_at: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewWorkflow {
    pub name: String,
    pub trigger: Trigger,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub steps: Option<Vec<Step>>,
    #[serde(default)]
    pub layout: Option<Layout>,
}

/// A change to a workflow. A field that is absent stays. `steps` and `layout` replace the whole list.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowPatch {
    pub expected_steps: Option<Vec<Step>>,
    pub expected_project_id: Option<String>,
    pub name: Option<String>,
    pub enabled: Option<bool>,
    pub trigger: Option<Trigger>,
    #[serde(default, deserialize_with = "crate::tasks::double_option")]
    pub project_id: Option<Option<String>>,
    pub steps: Option<Vec<Step>>,
    pub layout: Option<Layout>,
}

pub(crate) fn check_trigger(trigger: &Trigger) -> Result<Trigger> {
    Ok(match trigger {
        Trigger::Manual {} => Trigger::Manual {},
        Trigger::Schedule { every } => Trigger::Schedule { every: validate::schedule("trigger.every", every)? },
        Trigger::Event { name } => Trigger::Event { name: validate::event_name("trigger.name", name)? },
    })
}

fn check_steps(steps: &[Step]) -> Result<Vec<Step>> {
    if steps.len() > MAX_STEPS {
        return Err(Error::invalid("steps", format!("at most {MAX_STEPS} steps")));
    }
    let mut seen = HashSet::new();
    steps
        .iter()
        .map(|step| {
            validate::step_id("steps.id", &step.id)?;
            if step.id == TRIGGER_NODE || !seen.insert(step.id.as_str()) {
                return Err(Error::invalid("steps.id", "step ids must be different"));
            }
            if !step.agent_id.is_empty() {
                validate::id("steps.agentId", &step.agent_id)?;
            }
            let depends_on = match &step.depends_on {
                None => None,
                Some(ids) => {
                    if ids.len() > MAX_STEPS {
                        return Err(Error::invalid("steps.dependsOn", format!("at most {MAX_STEPS} dependencies")));
                    }
                    let mut unique: Vec<String> = Vec::new();
                    for id in ids {
                        validate::step_id("steps.dependsOn", id)?;
                        if !unique.contains(id) {
                            unique.push(id.clone());
                        }
                    }
                    Some(unique)
                }
            };
            Ok(Step { id: step.id.clone(), agent_id: step.agent_id.clone(), prompt: validate::text("steps.prompt", &step.prompt, PROMPT_MAX)?, depends_on })
        })
        .collect::<Result<Vec<_>>>()
        .and_then(|checked| graph_waits(&checked).map(|_| checked))
}

/// For each step, the positions of the steps it waits for (ADR-114). A step with no `depends_on` waits for the step before it.
/// Fails when a step waits for itself, for a step that does not exist, or when the steps wait for each other in a circle.
fn graph_waits(steps: &[Step]) -> Result<Vec<Vec<usize>>> {
    let position: HashMap<&str, usize> = steps.iter().enumerate().map(|(i, s)| (s.id.as_str(), i)).collect();
    let mut waits: Vec<Vec<usize>> = Vec::with_capacity(steps.len());
    for (i, step) in steps.iter().enumerate() {
        waits.push(match &step.depends_on {
            None if i == 0 => Vec::new(),
            None => vec![i - 1],
            Some(ids) => {
                let mut list = Vec::with_capacity(ids.len());
                for id in ids {
                    if *id == step.id {
                        return Err(Error::invalid("steps.dependsOn", "a step cannot wait for itself"));
                    }
                    list.push(*position.get(id.as_str()).ok_or_else(|| Error::invalid("steps.dependsOn", "a step waits for a step that is not in this workflow"))?);
                }
                list
            }
        });
    }
    // A step is placed when every step it waits for is placed. Steps that are never placed wait in a circle.
    let mut placed = vec![false; steps.len()];
    loop {
        let before = placed.iter().filter(|p| **p).count();
        for i in 0..steps.len() {
            if !placed[i] && waits[i].iter().all(|w| placed[*w]) {
                placed[i] = true;
            }
        }
        let after = placed.iter().filter(|p| **p).count();
        if after == steps.len() {
            return Ok(waits);
        }
        if after == before {
            return Err(Error::invalid("steps.dependsOn", "the steps wait for each other in a circle"));
        }
    }
}

/// Marks every step that step `i` waits for, directly or through other steps.
fn mark_ancestors(waits: &[Vec<usize>], i: usize, seen: &mut [bool]) {
    for w in &waits[i] {
        if !seen[*w] {
            seen[*w] = true;
            mark_ancestors(waits, *w, seen);
        }
    }
}

/// Pairs of step positions with no path between them: they run at the same time.
fn concurrent_pairs(waits: &[Vec<usize>]) -> Vec<(usize, usize)> {
    let n = waits.len();
    let ancestors: Vec<Vec<bool>> = (0..n)
        .map(|i| {
            let mut seen = vec![false; n];
            mark_ancestors(waits, i, &mut seen);
            seen
        })
        .collect();
    (0..n)
        .flat_map(|i| ((i + 1)..n).map(move |j| (i, j)))
        .filter(|(i, j)| !ancestors[*i][*j] && !ancestors[*j][*i])
        .collect()
}

/// Rule A of ADR-114: steps that can run at the same time must not write in the same folder (ADR-111).
/// So both agents of such a pair need no folder grants, because an agent with a folder grant may edit files. A step with no agent is a draft and passes.
fn check_parallel(conn: &Connection, steps: &[Step]) -> Result<()> {
    let waits = graph_waits(steps)?;
    for (a, b) in concurrent_pairs(&waits) {
        for step in [&steps[a], &steps[b]] {
            if step.agent_id.is_empty() {
                continue;
            }
            let grants: String = conn.query_row("SELECT folder_grants FROM agents WHERE id = ?1", [&step.agent_id], |r| r.get(0))?;
            if grants != "[]" {
                return Err(Error::invalid("steps.dependsOn", "steps that run at the same time need agents without folder access"));
            }
        }
    }
    Ok(())
}


fn check_layout(layout: &Layout) -> Result<Layout> {
    if layout.len() > MAX_STEPS + 1 {
        return Err(Error::invalid("layout", format!("at most {} nodes", MAX_STEPS + 1)));
    }
    layout
        .iter()
        .map(|(node, at)| {
            validate::step_id("layout", node)?;
            Ok((node.clone(), NodePosition { x: validate::position("layout.x", at.x)?, y: validate::position("layout.y", at.y)? }))
        })
        .collect()
}

/// Every key of a layout is the trigger or one of the steps.
fn layout_matches(layout: &Layout, steps: &[Step]) -> Result<()> {
    if layout.keys().all(|k| k == TRIGGER_NODE || steps.iter().any(|s| &s.id == k)) {
        Ok(())
    } else {
        Err(Error::invalid("layout", "a position belongs to no node of this workflow"))
    }
}

fn check_agents(conn: &Connection, steps: &[Step]) -> Result<()> {
    for step in steps.iter().filter(|s| !s.agent_id.is_empty()) {
        let found: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM agents WHERE id = ?1)", [&step.agent_id], |r| r.get(0))?;
        if !found {
            return Err(Error::invalid("steps.agentId", "no agent has this id"));
        }
    }
    Ok(())
}

fn trigger_columns(trigger: &Trigger) -> (&'static str, Option<&str>) {
    match trigger {
        Trigger::Manual {} => ("manual", None),
        Trigger::Schedule { every } => ("schedule", Some(every)),
        Trigger::Event { name } => ("event", Some(name)),
    }
}

fn read_trigger(kind: &str, value: Option<String>) -> Result<Trigger> {
    match (kind, value) {
        ("manual", None) => Ok(Trigger::Manual {}),
        ("schedule", Some(every)) => Ok(Trigger::Schedule { every }),
        ("event", Some(name)) => Ok(Trigger::Event { name }),
        _ => Err(Error::Corrupt("a workflow trigger is not valid".into())),
    }
}

/// Fails with `NotFound` when no workflow has the id.
pub(crate) fn require(conn: &Connection, id: &str) -> Result<()> {
    let found: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM workflows WHERE id = ?1)", [id], |r| r.get(0))?;
    if found { Ok(()) } else { Err(Error::NotFound { what: "workflow" }) }
}

/// All workflows, oldest first, or the one with id `only`. Three queries, so no row costs another query.
pub(crate) fn load_all(conn: &Connection, only: Option<&str>) -> Result<Vec<Workflow>> {
    let mut steps: HashMap<String, Vec<Step>> = HashMap::new();
    let mut stmt = conn.prepare("SELECT workflow_id, step_id, agent_id, prompt, depends_on FROM workflow_steps WHERE (?1 IS NULL OR workflow_id = ?1) ORDER BY workflow_id, position")?;
    for row in stmt.query_map([only], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?)))? {
        let (workflow, id, agent, prompt, depends_on) = row?;
        let depends_on = depends_on
            .map(|text| serde_json::from_str::<Vec<String>>(&text).map_err(|_| Error::Corrupt("the dependencies of a workflow step are not valid".into())))
            .transpose()?;
        steps.entry(workflow).or_default().push(Step { id, agent_id: agent.unwrap_or_default(), prompt, depends_on });
    }
    let mut layouts: HashMap<String, Layout> = HashMap::new();
    let mut stmt = conn.prepare("SELECT workflow_id, node_id, x, y FROM workflow_nodes WHERE (?1 IS NULL OR workflow_id = ?1)")?;
    for row in stmt.query_map([only], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, f64>(2)?, r.get::<_, f64>(3)?)))? {
        let (workflow, node, x, y) = row?;
        layouts.entry(workflow).or_default().insert(node, NodePosition { x, y });
    }
    let mut stmt = conn.prepare(
        "SELECT w.id, w.name, w.enabled, w.trigger_kind, w.trigger_value, w.project_id,
                (SELECT MAX(started_at) FROM automation_runs r WHERE r.workflow_id = w.id), w.schedule_checked_at
         FROM workflows w WHERE (?1 IS NULL OR w.id = ?1) ORDER BY w.created_at, w.rowid",
    )?;
    let rows = stmt.query_map([only], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, bool>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?, r.get::<_, Option<String>>(5)?, r.get::<_, Option<i64>>(6)?, r.get::<_, Option<i64>>(7)?))
    })?;
    rows.map(|row| {
        let (id, name, enabled, kind, value, project_id, last_run_at, schedule_checked_at) = row?;
        Ok(Workflow {
            steps: steps.remove(&id).unwrap_or_default(),
            layout: layouts.remove(&id).unwrap_or_default(),
            trigger: read_trigger(&kind, value)?,
            project_id,
            id,
            name,
            enabled,
            last_run_at,
            schedule_checked_at,
        })
    })
    .collect()
}

pub(crate) fn load(conn: &Connection, id: &str) -> Result<Workflow> {
    load_all(conn, Some(id))?.into_iter().next().ok_or(Error::NotFound { what: "workflow" })
}

fn ensure_room(conn: &Connection) -> Result<()> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM workflows", [], |r| r.get(0))?;
    if usize::try_from(count).unwrap_or(usize::MAX) >= MAX_WORKFLOWS {
        return Err(Error::conflict("limit_reached", format!("at most {MAX_WORKFLOWS} workflows")));
    }
    Ok(())
}

fn write_steps(tx: &Transaction<'_>, id: &str, steps: &[Step]) -> Result<()> {
    tx.execute("DELETE FROM workflow_steps WHERE workflow_id = ?1", [id])?;
    for (position, step) in steps.iter().enumerate() {
        let agent = (!step.agent_id.is_empty()).then_some(step.agent_id.as_str());
        let position = i64::try_from(position).unwrap_or(i64::MAX);
        let depends_on = step
            .depends_on
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|_| Error::Corrupt("the dependencies of a workflow step could not be saved".into()))?;
        tx.execute(
            "INSERT INTO workflow_steps (workflow_id, step_id, position, agent_id, prompt, depends_on) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, step.id, position, agent, step.prompt, depends_on],
        )?;
    }
    Ok(())
}

fn write_layout(tx: &Transaction<'_>, id: &str, layout: &Layout) -> Result<()> {
    tx.execute("DELETE FROM workflow_nodes WHERE workflow_id = ?1", [id])?;
    for (node, at) in layout {
        tx.execute("INSERT INTO workflow_nodes (workflow_id, node_id, x, y) VALUES (?1, ?2, ?3, ?4)", params![id, node, at.x, at.y])?;
    }
    Ok(())
}

impl Store {
    pub fn list_workflows(&self) -> Result<Vec<Workflow>> {
        load_all(&self.lock(), None)
    }

    pub fn get_workflow(&self, id: &str) -> Result<Workflow> {
        validate::id("id", id)?;
        load(&self.lock(), id)
    }

    /// A new workflow is on. With no `layout` the trigger sits at 0, 0 and the canvas places the steps.
    pub fn create_workflow(&self, input: NewWorkflow) -> Result<Workflow> {
        let name = validate::line("name", &input.name, TITLE_MAX)?;
        let trigger = check_trigger(&input.trigger)?;
        let steps = check_steps(input.steps.as_deref().unwrap_or(&[]))?;
        let layout = match &input.layout {
            Some(layout) => check_layout(layout)?,
            None => Layout::from([(TRIGGER_NODE.to_owned(), NodePosition { x: 0.0, y: 0.0 })]),
        };
        layout_matches(&layout, &steps)?;
        let (id, now) = (new_id(), now_ms());
        let workflow = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            ensure_room(&tx)?;
            check_agents(&tx, &steps)?;
            check_parallel(&tx, &steps)?;
            let (kind, value) = trigger_columns(&trigger);
            let project_id = input.project_id.as_deref().map(|v| v.trim()).filter(|v| !v.is_empty()).map(str::to_owned);
            tx.execute(
                "INSERT INTO workflows (id, name, trigger_kind, trigger_value, project_id, created_at, updated_at, schedule_checked_at, enabled) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?6, ?7)",
                params![id, name, kind, value, project_id, now, !personal_steps(&steps)],
            )?;
            write_steps(&tx, &id, &steps)?;
            write_layout(&tx, &id, &layout)?;
            tx.commit()?;
            load(&conn, &id)?
        };
        self.emit(vec![Change::new(Collection::Workflows, &id, ChangeKind::Created)]);
        Ok(workflow)
    }

    /// Change a workflow. New `steps` without a new `layout` keep the positions of the nodes that remain.
    pub fn update_workflow(&self, id: &str, patch: WorkflowPatch) -> Result<Workflow> {
        validate::id("id", id)?;
        let name = patch.name.as_deref().map(|v| validate::line("name", v, TITLE_MAX)).transpose()?;
        let trigger = patch.trigger.as_ref().map(check_trigger).transpose()?;
        let steps = patch.steps.as_deref().map(check_steps).transpose()?;
        let layout = patch.layout.as_ref().map(check_layout).transpose()?;
        let workflow = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let current = load(&tx, id)?;
            if let Some(expected) = patch.expected_steps.as_ref() {
                let running: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM workflow_executions WHERE workflow_id=?1 AND finished_at IS NULL)",
                    [id], |row| row.get(0))?;
                if running || expected != &current.steps || current.project_id != patch.expected_project_id {
                    return Err(Error::conflict("workflow_changed", "The workflow changed or is running. Review the latest version."));
                }
            }
            if let Some(steps) = &steps {
                check_agents(&tx, steps)?;
                check_parallel(&tx, steps)?;
            }
            let final_steps = steps.as_deref().unwrap_or(&current.steps);
            let layout = match layout {
                Some(layout) => {
                    layout_matches(&layout, final_steps)?;
                    Some(layout)
                }
                None if steps.is_some() => {
                    Some(current.layout.iter().filter(|(k, _)| *k == TRIGGER_NODE || final_steps.iter().any(|s| &s.id == *k)).map(|(k, v)| (k.clone(), *v)).collect())
                }
                None => None,
            };
            let personal = personal_steps(final_steps);
            if personal_steps(&current.steps) && !personal {
                return Err(Error::conflict("workflow_changed", "Review the new steps in Workflow Studio before replacing an approved workflow."));
            }
            let trigger_changed = trigger.as_ref().is_some_and(|trigger| trigger != &current.trigger);
            let changed = trigger_changed || final_steps != current.steps.as_slice()
                || patch.project_id.as_ref().is_some_and(|id| id != &current.project_id);
            let enabled = if personal && changed { false } else { patch.enabled.unwrap_or(current.enabled) };
            let timer_changed = trigger_changed || enabled != current.enabled;
            let trigger = trigger.unwrap_or(current.trigger);
            let (kind, value) = trigger_columns(&trigger);
            let project_id = match patch.project_id {
                Some(opt) => opt.as_deref().map(|v| v.trim()).filter(|v| !v.is_empty()).map(str::to_owned),
                None => current.project_id,
            };
            tx.execute(
                "UPDATE workflows SET name = ?2, enabled = ?3, trigger_kind = ?4, trigger_value = ?5, project_id = ?6, updated_at = ?7,
                 schedule_checked_at = CASE WHEN ?8 THEN ?7 ELSE schedule_checked_at END WHERE id = ?1",
                params![id, name.unwrap_or(current.name), enabled, kind, value, project_id, now_ms(), timer_changed],
            )?;
            if let Some(steps) = &steps {
                write_steps(&tx, id, steps)?;
            }
            if let Some(layout) = &layout {
                write_layout(&tx, id, layout)?;
            }
            tx.commit()?;
            load(&conn, id)?
        };
        self.emit(vec![Change::new(Collection::Workflows, id, ChangeKind::Updated)]);
        Ok(workflow)
    }

    /// Delete a workflow. Its steps, positions and run records go with it.
    pub fn delete_workflow(&self, id: &str) -> Result<()> {
        validate::id("id", id)?;
        {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let active: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM workflow_executions WHERE workflow_id = ?1 AND finished_at IS NULL)",
                [id], |row| row.get(0),
            )?;
            if active {
                return Err(Error::conflict("workflow_active", "Wait for the workflow run to finish before deleting it."));
            }
            if tx.execute("DELETE FROM workflows WHERE id = ?1", [id])? == 0 {
                return Err(Error::NotFound { what: "workflow" });
            }
            tx.commit()?;
        }
        self.emit(vec![Change::new(Collection::Workflows, id, ChangeKind::Deleted)]);
        Ok(())
    }

    /// A copy with " copy" after the name. It is off and has no run records.
    pub fn duplicate_workflow(&self, id: &str) -> Result<Workflow> {
        validate::id("id", id)?;
        let (copy_id, now) = (new_id(), now_ms());
        let workflow = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            ensure_room(&tx)?;
            let source = load(&tx, id)?;
            let keep = TITLE_MAX - COPY_SUFFIX.chars().count();
            let name = format!("{}{COPY_SUFFIX}", source.name.chars().take(keep).collect::<String>());
            let (kind, value) = trigger_columns(&source.trigger);
            tx.execute(
                "INSERT INTO workflows (id, name, enabled, trigger_kind, trigger_value, project_id, created_at, updated_at) VALUES (?1, ?2, 0, ?3, ?4, ?5, ?6, ?6)",
                params![copy_id, name, kind, value, source.project_id, now],
            )?;
            tx.execute(
                "INSERT INTO workflow_steps (workflow_id, step_id, position, agent_id, prompt, depends_on)
                 SELECT ?2, step_id, position, agent_id, prompt, depends_on FROM workflow_steps WHERE workflow_id = ?1",
                params![id, copy_id],
            )?;
            tx.execute(
                "INSERT INTO workflow_nodes (workflow_id, node_id, x, y) SELECT ?2, node_id, x, y FROM workflow_nodes WHERE workflow_id = ?1",
                params![id, copy_id],
            )?;
            tx.commit()?;
            load(&conn, &copy_id)?
        };
        self.emit(vec![Change::new(Collection::Workflows, &copy_id, ChangeKind::Created)]);
        Ok(workflow)
    }
}
