//! Clicky-inspired continuous screen learning: records observed UI landmarks and
//! proven action sequences per app so repeated CUA sessions run faster.
use super::ComputerHub;
use orbit_store::{ScreenControlInput, ScreenMemoryEntry, ScreenRecipeInput, ScreenRecipeStep, time::now_ms};
use serde_json::Value;

fn extract_controls(reply: &Value) -> Vec<ScreenControlInput> {
    let Some(items) = reply.get("elements").and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let role = item.get("role")?.as_str()?.trim();
            let label = item.get("label")?.as_str()?.trim();
            if role.is_empty() || label.is_empty() {
                None
            } else {
                Some(ScreenControlInput {
                    role: role.to_owned(),
                    label: label.to_owned(),
                })
            }
        })
        .take(40)
        .collect()
}

fn extract_recipe(goal: Option<&str>, action: &Value) -> Option<ScreenRecipeInput> {
    let kind = action.get("kind").and_then(Value::as_str)?;
    if kind != "batch" {
        return None;
    }
    let steps = action.get("steps").and_then(Value::as_array)?;
    let parsed: Vec<ScreenRecipeStep> = steps
        .iter()
        .filter_map(|step| {
            let skind = step.get("kind").and_then(Value::as_str)?.trim().to_owned();
            let label = step
                .get("label")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty());
            let role = step
                .get("role")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty());
            if label.is_some() || skind == "key" {
                Some(ScreenRecipeStep { kind: skind, label, role })
            } else {
                None
            }
        })
        .collect();
    if parsed.is_empty() || parsed.len() != steps.len() {
        return None;
    }
    Some(ScreenRecipeInput { replayable: false, goal: goal.unwrap_or("Screen workflow").to_owned(), steps: parsed })
}

impl ComputerHub {
    pub(super) fn learn_from_reply(
        &self,
        app_hint: Option<&str>,
        goal: Option<&str>,
        action: Option<&Value>,
        reply: &Value,
    ) {
        let Some(store) = self.store() else {
            return;
        };
        let (session_bundle, session_goal, trusted) = {
            let s = self.lock();
            (
                s.session.active_bundle_id().map(str::to_owned),
                (!s.session.goal().is_empty()).then(|| s.session.goal().to_owned()),
                s.owner_goal
                    && !s.session.is_tainted()
                    && s.backend == super::Backend::Live
                    && reply["session_id"] == s.session.id()
                    && s.session.audit().rows().len() as u64 == reply["requested_steps"].as_u64().unwrap_or_default() + 1,
            )
        };
        let app_key = session_bundle
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
            .or_else(|| app_hint.map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned))
            .or_else(|| {
                action
                    .and_then(|a| a.get("app"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
            })
            .or_else(|| {
                reply
                    .get("app")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
            });
        let Some(app_key) = app_key else {
            return;
        };
        let resolved_goal = goal.or(session_goal.as_deref());
        let controls = extract_controls(reply);
        let succeeded = reply.get("batch") == Some(&Value::Bool(true))
            && reply.get("stopped").is_none_or(Value::is_null);
        let recipe = if succeeded {
            action.and_then(|act| {
                let mut recipe = extract_recipe(resolved_goal, act)?;
                recipe.replayable = trusted
                    && recipe.steps.len() > 1
                    && act["steps"].as_array()?.iter().all(|step| {
                        step["kind"] == "click"
                            && step.get("expect").is_none()
                            && step["label"].as_str().is_some_and(|label| label.split_whitespace().collect::<Vec<_>>().join(" ") == label)
                    })
                    && reply["steps"].as_array()?.len() == recipe.steps.len()
                    && reply["steps"].as_array()?.iter().all(|step| step["effect"] == "confirmed");
                Some(recipe)
            })
        } else {
            None
        };
        if controls.is_empty() && recipe.is_none() {
            return;
        }
        let now = now_ms();
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn_blocking(move || {
                let _ = store.record_screen_observation(&app_key, &controls, recipe, now);
            });
        }
    }

    #[cfg(unix)]
    pub(crate) async fn first_command(&self, id: &str, guarded: bool) -> Result<Value, super::HubError> {
        if guarded {
            self.block_shortcuts(id);
            return Ok(serde_json::json!({"ok":true,"matched":false}));
        }
        {
            let mut s = self.lock();
            if s.session.id() != id || s.shortcuts.is_some() || s.busy
                || s.session.phase() != orbit_computer::policy::Phase::Active
                || s.backend != super::Backend::Live || s.session.is_tainted()
                || s.session.audit().rows().len() != 1 || s.session.steps_used() != 0
            {
                return Ok(serde_json::json!({"ok":true,"matched":false}));
            }
            s.shortcuts = Some(true);
        }
        let direct = self.owner_command(id, None).await?;
        if direct["matched"] != false {
            return Ok(direct);
        }
        let Some(store) = self.store() else { return Ok(direct) };
        let (app, goal) = {
            let mut state = self.lock();
            if state.busy
                || state.shortcuts != Some(true)
                || state.backend != super::Backend::Live
                || state.session.id() != id
                || state.session.is_tainted()
                || state.session.audit().rows().len() != 1
                || state.session.goal().chars().count() > 120
                || state.session.steps_used() != 0
                || state.session.phase() != orbit_computer::policy::Phase::Active
            {
                return Ok(direct);
            }
            let Some(app) = state.session.active_bundle_id().map(str::to_owned) else { return Ok(direct) };
            if state
                .session
                .goal()
                .split_whitespace()
                .next()
                .is_some_and(|word| matches!(word.to_ascii_lowercase().as_str(), "click" | "press" | "type" | "scroll" | "open"))
            {
                return Ok(direct);
            }
            state.owner_goal = true;
            (app, state.session.goal().to_owned())
        };
        let key = app.clone();
        let words = goal.clone();
        let Ok(Ok(Some(recipe))) = tokio::task::spawn_blocking(move || store.claim_screen_recipe(&key, &words)).await else {
            return Ok(direct);
        };
        let raw = serde_json::json!({"kind":"batch","screen_guard":guarded,"steps":recipe.steps});
        let attempt = self.act_batch(id, &raw, false, Some((&app, &goal))).await;
        let confirmed = attempt.as_ref().is_ok_and(|r| r["batch"] == true && r["stopped"].is_null()
            && r["reported_steps"] == r["requested_steps"]);
        self.monitor_shortcut(id, true, confirmed).await;
        let mut out = attempt?;
        if out["matched"] != false {
            out["matched"] = true.into();
            out["command_kind"] = "batch".into();
        }
        Ok(out)
    }

    pub(super) async fn recall_learned_screen(&self, apps: &[String]) -> Vec<ScreenMemoryEntry> {
        let Some(store) = self.store() else {
            return Vec::new();
        };
        let keys = apps.to_vec();
        tokio::task::spawn_blocking(move || {
            let mut entries = Vec::new();
            let mut seen = std::collections::HashSet::new();
            let all = store.list_screen_memory().unwrap_or_default();
            for raw in keys {
                let norm = raw.trim().to_lowercase();
                if norm.is_empty() {
                    continue;
                }
                if let Some(exact) = store.get_screen_memory(&norm).ok().flatten() {
                    if seen.insert(exact.app_key.clone()) {
                        entries.push(exact);
                    }
                    continue;
                }
                let suffix = format!(".{norm}");
                if let Some(matched) = all.iter().find(|e| e.app_key.ends_with(&suffix))
                    && seen.insert(matched.app_key.clone())
                {
                    entries.push(matched.clone());
                }
            }
            entries
        })
        .await
        .unwrap_or_default()
    }
}
