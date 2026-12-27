//! Screen-learning memory (Clicky-inspired): remembers observed UI landmarks and
//! proven action sequences per app so repeated CUA sessions run faster without
//! redundant exploration.

use crate::{Change, ChangeKind, Collection, Result, Store};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

const MAX_CONTROLS: usize = 48;
const MAX_RECIPES: usize = 12;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScreenControl {
    pub role: String,
    pub label: String,
    pub hits: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScreenRecipeStep {
    pub kind: String,
    pub label: Option<String>,
    pub role: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScreenRecipe {
    #[serde(default)]
    pub replayable: bool,
    pub goal: String,
    pub steps: Vec<ScreenRecipeStep>,
    pub hits: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScreenMemoryEntry {
    pub app_key: String,
    pub controls: Vec<ScreenControl>,
    pub recipes: Vec<ScreenRecipe>,
    pub summary: String,
    pub seen_count: u32,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct ScreenControlInput {
    pub role: String,
    pub label: String,
}

#[derive(Debug, Clone)]
pub struct ScreenRecipeInput {
    pub replayable: bool,
    pub goal: String,
    pub steps: Vec<ScreenRecipeStep>,
}

fn norm_key(app_key: &str) -> Option<String> {
    let trimmed = app_key.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 200 {
        None
    } else {
        Some(trimmed.to_lowercase())
    }
}

fn clean_text(raw: &str, max_chars: usize) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max_chars).collect()
}

fn merge_controls(existing: Vec<ScreenControl>, incoming: &[ScreenControlInput]) -> Vec<ScreenControl> {
    let mut map: HashMap<(String, String), ScreenControl> = HashMap::new();
    for item in existing {
        let key = (item.role.to_lowercase(), item.label.to_lowercase());
        map.insert(key, item);
    }
    for obs in incoming {
        let role = clean_text(&obs.role, 40);
        let label = clean_text(&obs.label, 80);
        if label.is_empty() || role.is_empty() {
            continue;
        }
        let key = (role.to_lowercase(), label.to_lowercase());
        map.entry(key)
            .and_modify(|c| c.hits = c.hits.saturating_add(1))
            .or_insert(ScreenControl { role, label, hits: 1 });
    }
    let mut out: Vec<ScreenControl> = map.into_values().collect();
    out.sort_by(|a, b| b.hits.cmp(&a.hits).then_with(|| a.label.cmp(&b.label)));
    out.truncate(MAX_CONTROLS);
    out
}

fn merge_recipes(existing: Vec<ScreenRecipe>, incoming: Option<ScreenRecipeInput>) -> Vec<ScreenRecipe> {
    let mut out = existing;
    if let Some(inc) = incoming && !inc.steps.is_empty()
        && serde_json::to_vec(&inc.steps).is_ok_and(|rows| rows.len() <= 32 * 1024)
    {
        let goal = clean_text(&inc.goal, 120);
        let steps: Vec<ScreenRecipeStep> = inc
            .steps
            .iter()
            .cloned()
            .map(|s| ScreenRecipeStep {
                kind: clean_text(&s.kind, 24),
                label: s.label.map(|l| clean_text(&l, 80)).filter(|l| !l.is_empty()),
                role: s.role.map(|r| clean_text(&r, 32)).filter(|r| !r.is_empty()),
            })
            .collect();
        let replayable = inc.replayable
            && !goal.is_empty()
            && goal == inc.goal
            && steps == inc.steps
            && steps.len() > 1
            && steps.iter().all(|s| s.kind == "click" && s.label.is_some());
        if let Some(found) = out.iter_mut().find(|r| r.steps == steps && r.goal == goal) {
            found.hits = found.hits.saturating_add(1);
            found.replayable = replayable;
        } else {
            out.push(ScreenRecipe { replayable, goal: if goal.is_empty() { "Workflow".to_owned() } else { goal }, steps, hits: 1 });
        }
    }
    out.sort_by(|a, b| b.hits.cmp(&a.hits).then_with(|| a.goal.cmp(&b.goal)));
    out.truncate(MAX_RECIPES);
    out
}

fn build_summary(app_key: &str, seen_count: u32, controls: &[ScreenControl], recipes: &[ScreenRecipe]) -> String {
    let top_controls = controls
        .iter()
        .take(8)
        .map(|c| format!("{} \"{}\"", c.role, c.label))
        .collect::<Vec<_>>()
        .join(", ");
    let top_recipes = recipes
        .iter()
        .take(3)
        .map(|r| format!("{} ({}x)", r.goal, r.hits))
        .collect::<Vec<_>>()
        .join("; ");
    let mut parts = vec![format!("{app_key} seen {seen_count}x")];
    if !top_controls.is_empty() {
        parts.push(format!("controls: {top_controls}"));
    }
    if !top_recipes.is_empty() {
        parts.push(format!("workflows: {top_recipes}"));
    }
    parts.join(" · ")
}

impl Store {
    pub fn record_screen_observation(
        &self,
        app_key: &str,
        controls_in: &[ScreenControlInput],
        recipe_in: Option<ScreenRecipeInput>,
        now: i64,
    ) -> Result<()> {
        let Some(key) = norm_key(app_key) else {
            return Ok(());
        };
        if controls_in.is_empty() && recipe_in.is_none() {
            return Ok(());
        }
        {
            let conn = self.lock();
            let tx = conn.unchecked_transaction()?;
            let existing: Option<(String, String, u32)> = tx
                .query_row(
                    "SELECT controls_json, recipes_json, seen_count FROM screen_memory WHERE app_key = ?1",
                    params![key],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, u32>(2)?)),
                )
                .optional()?;
            let (prev_controls_json, prev_recipes_json, prev_seen) = existing.unwrap_or_else(|| ("[]".into(), "[]".into(), 0));
            let prev_controls: Vec<ScreenControl> = serde_json::from_str(&prev_controls_json).unwrap_or_default();
            let prev_recipes: Vec<ScreenRecipe> = serde_json::from_str(&prev_recipes_json).unwrap_or_default();
            let controls = merge_controls(prev_controls, controls_in);
            let recipes = merge_recipes(prev_recipes, recipe_in);
            let seen_count = prev_seen.saturating_add(1);
            let summary = build_summary(&key, seen_count, &controls, &recipes);
            let controls_json = serde_json::to_string(&controls).unwrap_or_else(|_| "[]".into());
            let recipes_json = serde_json::to_string(&recipes).unwrap_or_else(|_| "[]".into());
            tx.execute(
                "INSERT INTO screen_memory (app_key, controls_json, recipes_json, summary, seen_count, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(app_key) DO UPDATE SET
                   controls_json = excluded.controls_json,
                   recipes_json = excluded.recipes_json,
                   summary = excluded.summary,
                   seen_count = excluded.seen_count,
                   updated_at = excluded.updated_at",
                params![key, controls_json, recipes_json, summary, seen_count, now],
            )?;
            tx.commit()?;
        }
        self.emit(vec![Change::new(Collection::Brain, &key, ChangeKind::Updated)]);
        Ok(())
    }

    pub fn claim_screen_recipe(&self, app: &str, goal: &str) -> Result<Option<ScreenRecipe>> {
        let Some(key) = norm_key(app) else { return Ok(None) };
        let conn = self.lock();
        let tx = conn.unchecked_transaction()?;
        let Some(raw) =
            tx.query_row("SELECT recipes_json FROM screen_memory WHERE app_key=?1", params![key], |r| r.get::<_, String>(0)).optional()?
        else {
            return Ok(None);
        };
        let Ok(mut recipes) = serde_json::from_str::<Vec<ScreenRecipe>>(&raw) else { return Ok(None) };
        let mut matches = recipes.iter_mut().filter(|r| r.replayable && r.goal == goal);
        let Some(recipe) = matches.next() else { return Ok(None) };
        if matches.next().is_some() || recipe.steps.is_empty() || recipe.steps.iter().any(|s| s.kind != "click" || s.label.is_none()) {
            return Ok(None);
        }
        let result = recipe.clone();
        recipe.replayable = false;
        let Ok(encoded) = serde_json::to_string(&recipes) else { return Ok(None) };
        tx.execute("UPDATE screen_memory SET recipes_json=?1 WHERE app_key=?2", params![encoded, key])?;
        tx.commit()?;
        Ok(Some(result))
    }

    pub fn get_screen_memory(&self, app_key: &str) -> Result<Option<ScreenMemoryEntry>> {
        let Some(key) = norm_key(app_key) else {
            return Ok(None);
        };
        let conn = self.lock();
        let row: Option<(String, String, String, String, u32, i64)> = conn
            .query_row(
                "SELECT app_key, controls_json, recipes_json, summary, seen_count, updated_at FROM screen_memory WHERE app_key = ?1",
                params![key],
                |r| Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, u32>(4)?,
                    r.get::<_, i64>(5)?,
                )),
            )
            .optional()?;
        Ok(row.map(|(app_key, cj, rj, summary, seen_count, updated_at)| ScreenMemoryEntry {
            app_key,
            controls: serde_json::from_str(&cj).unwrap_or_default(),
            recipes: serde_json::from_str(&rj).unwrap_or_default(),
            summary,
            seen_count,
            updated_at,
        }))
    }

    pub fn list_screen_memory(&self) -> Result<Vec<ScreenMemoryEntry>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT app_key, controls_json, recipes_json, summary, seen_count, updated_at
             FROM screen_memory ORDER BY updated_at DESC LIMIT 60",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, u32>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })?;
        let mut out = Vec::new();
        for item in rows {
            let (app_key, cj, rj, summary, seen_count, updated_at) = item?;
            out.push(ScreenMemoryEntry {
                app_key,
                controls: serde_json::from_str(&cj).unwrap_or_default(),
                recipes: serde_json::from_str(&rj).unwrap_or_default(),
                summary,
                seen_count,
                updated_at,
            });
        }
        Ok(out)
    }

    pub fn delete_screen_memory(&self, app_key: &str) -> Result<bool> {
        let Some(key) = norm_key(app_key) else {
            return Ok(false);
        };
        let changed = {
            let conn = self.lock();
            conn.execute("DELETE FROM screen_memory WHERE app_key = ?1", params![key])?
        };
        if changed > 0 {
            self.emit(vec![Change::new(Collection::Brain, &key, ChangeKind::Deleted)]);
        }
        Ok(changed > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Store;
    use std::sync::Arc;

    #[test]
    fn only_complete_exact_recipes_are_claimed_once() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
        let legacy: ScreenRecipe = serde_json::from_str(r#"{"goal":"Review sheet","steps":[],"hits":1}"#).unwrap();
        assert!(!legacy.replayable);
        for (goal, label) in [("Review sheet", "Next".to_owned()), ("Long", "x".repeat(90))] {
            let recipe = ScreenRecipeInput {
                goal: goal.into(),
                replayable: true,
                steps: vec![ScreenRecipeStep { kind: "click".into(), label: Some(label), role: None }; 2],
            };
            store.record_screen_observation("org.foo", &[], Some(recipe), 1).unwrap();
        }
        assert!(store.claim_screen_recipe("org.foo", "Long").unwrap().is_none());
        assert!(store.claim_screen_recipe("org.bar", "Review sheet").unwrap().is_none());
        assert!(store.claim_screen_recipe("org.foo", "review sheet").unwrap().is_none());
        assert!(store.claim_screen_recipe("org.foo", "Review sheet").unwrap().is_some());
        assert!(store.claim_screen_recipe("org.foo", "Review sheet").unwrap().is_none());
    }

    #[test]
    fn screen_memory_learns_controls_and_recipes() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
        let controls = vec![
            ScreenControlInput { role: "AXButton".into(), label: "Compose".into() },
            ScreenControlInput { role: "AXTextField".into(), label: "Search".into() },
        ];
        let recipe = ScreenRecipeInput {
            replayable: false,
            goal: "Compose note".into(),
            steps: vec![
                ScreenRecipeStep { kind: "click".into(), label: Some("Compose".into()), role: Some("AXButton".into()) },
                ScreenRecipeStep { kind: "set_value".into(), label: Some("Title".into()), role: Some("AXTextField".into()) },
            ],
        };
        store.record_screen_observation("com.apple.Notes", &controls, Some(recipe.clone()), 1000).unwrap();
        store.record_screen_observation("com.apple.Notes", &controls, Some(recipe), 2000).unwrap();
        let entry = store.get_screen_memory("com.apple.Notes").unwrap().unwrap();
        assert_eq!(entry.seen_count, 2);
        assert_eq!(entry.controls[0].hits, 2);
        assert_eq!(entry.recipes[0].hits, 2);
        assert!(store.list_screen_memory().unwrap().len() == 1);
        assert!(store.delete_screen_memory("com.apple.Notes").unwrap());
        assert!(store.get_screen_memory("com.apple.Notes").unwrap().is_none());
    }
}
