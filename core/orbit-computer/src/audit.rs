//! Audit rows, in memory. A row is content free: the action kind, the app name, the decision and its code, and the effect.
//! It never holds typed text, element labels, window titles or the goal.
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AuditRow {
    pub step: u32,
    pub kind: &'static str,
    pub app: String,
    pub verdict: &'static str,
    pub code: &'static str,
    pub effect: Option<&'static str>,
    /// ADR-060: content-free timing in ms. `driver_ms` is None when no driver call ran.
    pub driver_ms: Option<u64>,
    pub step_ms: Option<u64>,
}

#[derive(Debug, Clone, Default)]
pub struct AuditLog {
    rows: Vec<AuditRow>,
}

impl AuditLog {
    pub fn push(&mut self, row: AuditRow) {
        self.rows.push(row);
    }

    pub fn last_mut(&mut self) -> Option<&mut AuditRow> {
        self.rows.last_mut()
    }

    pub fn rows(&self) -> &[AuditRow] {
        &self.rows
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(&self.rows).unwrap_or_else(|_| "[]".into())
    }
}

/// An app name is the one free text that a row holds. Cut it and drop control characters.
pub fn clean_app_name(name: &str) -> String {
    name.chars().filter(|c| !c.is_control()).take(64).collect()
}
