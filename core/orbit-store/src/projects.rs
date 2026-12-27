//! Orbit's own notes about a project (ADR-027). The project itself (name, folder, archive state) belongs to the sidecar.
//! This table holds only what the sidecar has no place for: source folders and a remote address. Nothing here is read from disk.
use crate::{
    Change, ChangeKind, Collection, Result, Store,
    time::now_ms,
    validate::{self, PROJECT_SOURCES_MAX},
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMeta {
    pub remote_url: Option<String>,
    pub sources: Vec<String>,
}

fn load(conn: &Connection, project_id: &str) -> Result<ProjectMeta> {
    let remote_url = conn
        .query_row("SELECT remote_url FROM project_meta WHERE project_id = ?1", [project_id], |r| r.get::<_, Option<String>>(0))
        .optional()?
        .flatten();
    let mut stmt = conn.prepare("SELECT path FROM project_sources WHERE project_id = ?1 ORDER BY position")?;
    let sources = stmt.query_map([project_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok(ProjectMeta { remote_url, sources })
}

fn touch(tx: &Transaction<'_>, project_id: &str) -> Result<()> {
    tx.execute(
        "INSERT INTO project_meta (project_id, updated_at) VALUES (?1, ?2) ON CONFLICT (project_id) DO UPDATE SET updated_at = ?2",
        params![project_id, now_ms()],
    )?;
    Ok(())
}

impl Store {
    /// The notes of every project that has any, by project id.
    pub fn project_meta(&self) -> Result<HashMap<String, ProjectMeta>> {
        let conn = self.lock();
        let mut ids = conn.prepare("SELECT project_id FROM project_meta")?;
        let ids: Vec<String> = ids.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        ids.into_iter().map(|id| Ok((id.clone(), load(&conn, &id)?))).collect()
    }

    /// Replace the source folders of a project. At most 20, all different. Only the text is checked: nothing is read.
    pub fn set_project_sources(&self, project_id: &str, sources: &[String]) -> Result<ProjectMeta> {
        let project_id = validate::project_id("id", project_id)?;
        if sources.len() > PROJECT_SOURCES_MAX {
            return Err(crate::Error::invalid("sources", format!("at most {PROJECT_SOURCES_MAX} folders")));
        }
        let mut clean: Vec<String> = Vec::with_capacity(sources.len());
        for source in sources {
            let folder = validate::source_folder("sources", source)?;
            if clean.contains(&folder) {
                return Err(crate::Error::invalid("sources", "folders must be different"));
            }
            clean.push(folder);
        }
        let meta = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            touch(&tx, &project_id)?;
            tx.execute("DELETE FROM project_sources WHERE project_id = ?1", [&project_id])?;
            for (position, path) in clean.iter().enumerate() {
                tx.execute("INSERT INTO project_sources (project_id, position, path) VALUES (?1, ?2, ?3)", params![project_id, i64::try_from(position).unwrap_or(0), path])?;
            }
            tx.commit()?;
            load(&conn, &project_id)?
        };
        self.emit(vec![Change::new(Collection::Projects, &project_id, ChangeKind::Updated)]);
        Ok(meta)
    }

    /// Set or clear (`None`) the remote address of a project. A note only: Orbit does not fetch from it.
    pub fn set_project_remote_url(&self, project_id: &str, url: Option<&str>) -> Result<ProjectMeta> {
        let project_id = validate::project_id("id", project_id)?;
        let url = url.map(|u| validate::remote_url("remoteUrl", u)).transpose()?;
        let meta = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            touch(&tx, &project_id)?;
            tx.execute("UPDATE project_meta SET remote_url = ?2 WHERE project_id = ?1", params![project_id, url])?;
            tx.commit()?;
            load(&conn, &project_id)?
        };
        self.emit(vec![Change::new(Collection::Projects, &project_id, ChangeKind::Updated)]);
        Ok(meta)
    }

    /// Drop the notes of a project that the sidecar removed. A real delete (secure_delete is on).
    pub fn forget_project(&self, project_id: &str) -> Result<()> {
        let project_id = validate::project_id("id", project_id)?;
        let removed = self.lock().execute("DELETE FROM project_meta WHERE project_id = ?1", [&project_id])?;
        if removed > 0 {
            self.scrub()?;
        }
        self.emit(vec![Change::new(Collection::Projects, &project_id, ChangeKind::Deleted)]);
        Ok(())
    }
}
