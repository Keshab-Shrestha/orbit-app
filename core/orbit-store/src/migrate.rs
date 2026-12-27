//! Versioned, forward-only migrations. Each runs in one transaction.
//! Before the first pending migration of an existing file, the file is copied to `orbit.sqlite.pre-v<N>`.
use crate::{Error, Result, time::now_ms};
use rusqlite::Connection;
use std::path::Path;

pub struct Migration {
    pub version: u32,
    pub sql: &'static str,
}

pub static MIGRATIONS: &[Migration] = &[
    Migration { version: 1, sql: include_str!("schema_v1.sql") },
    Migration { version: 2, sql: include_str!("schema_v2.sql") },
    Migration { version: 3, sql: include_str!("schema_v3.sql") },
    Migration { version: 4, sql: include_str!("schema_v4.sql") },
    Migration { version: 5, sql: include_str!("schema_v5.sql") },
    Migration { version: 6, sql: include_str!("schema_v6.sql") },
    Migration { version: 7, sql: include_str!("schema_v7.sql") },
    Migration { version: 8, sql: include_str!("schema_v8.sql") },
    Migration { version: 9, sql: include_str!("schema_v9.sql") },
    Migration { version: 10, sql: include_str!("schema_v10.sql") },
    Migration { version: 11, sql: include_str!("schema_v11.sql") },
    Migration { version: 12, sql: include_str!("schema_v12.sql") },
    Migration { version: 13, sql: include_str!("schema_v13.sql") },
    Migration { version: 14, sql: include_str!("schema_v14.sql") },
    Migration { version: 15, sql: include_str!("schema_v15.sql") },
    Migration { version: 16, sql: include_str!("schema_v16.sql") },
    Migration { version: 17, sql: include_str!("schema_v17.sql") },
    Migration { version: 18, sql: include_str!("schema_v18.sql") },
    Migration { version: 19, sql: include_str!("schema_v19.sql") },
    Migration { version: 20, sql: include_str!("schema_v20.sql") },
    Migration { version: 21, sql: include_str!("schema_v21.sql") },
    Migration { version: 22, sql: include_str!("schema_v22.sql") },
    Migration { version: 23, sql: include_str!("schema_v23.sql") },
    Migration { version: 24, sql: include_str!("schema_v24.sql") },
    Migration { version: 25, sql: include_str!("schema_v25.sql") },
    Migration { version: 26, sql: include_str!("schema_v26.sql") },
    Migration { version: 27, sql: include_str!("schema_v27.sql") },
    Migration { version: 28, sql: include_str!("schema_v28.sql") },
    Migration { version: 29, sql: include_str!("schema_v29.sql") },
    Migration { version: 30, sql: include_str!("schema_v30.sql") },
    Migration { version: 31, sql: include_str!("schema_v31.sql") },
    Migration { version: 32, sql: include_str!("schema_v32.sql") },
    Migration { version: 33, sql: include_str!("schema_v33.sql") },
    Migration { version: 34, sql: include_str!("schema_v34.sql") },
    Migration { version: 35, sql: include_str!("schema_v35.sql") },
    Migration { version: 36, sql: include_str!("schema_v36.sql") },
    Migration { version: 37, sql: include_str!("schema_v37.sql") },
    Migration { version: 38, sql: include_str!("schema_v38.sql") },
    Migration { version: 39, sql: include_str!("schema_v39.sql") },
    Migration { version: 40, sql: include_str!("schema_v40.sql") },
    Migration { version: 41, sql: include_str!("schema_v41.sql") },
    Migration { version: 42, sql: include_str!("schema_v42.sql") },
    Migration { version: 43, sql: include_str!("schema_v43.sql") },
];

pub const LATEST_SCHEMA_VERSION: u32 = MIGRATIONS[MIGRATIONS.len() - 1].version;

const CREATE_TABLE: &str = "CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL) STRICT";

pub(crate) fn version(conn: &Connection) -> Result<u32> {
    conn.execute_batch(CREATE_TABLE)?;
    Ok(conn.query_row("SELECT COALESCE(MAX(version), 0) FROM schema_migrations", [], |r| r.get(0))?)
}

pub(crate) fn run(conn: &mut Connection, path: &Path, migrations: &[Migration]) -> Result<()> {
    let current = version(conn)?;
    let known = migrations.iter().map(|m| m.version).max().unwrap_or(0);
    if current > known {
        return Err(Error::SchemaTooNew { found: current, known });
    }
    let mut backed_up = current == 0; // a new file has nothing to save
    for m in migrations.iter().filter(|m| m.version > current) {
        if !backed_up {
            backup(conn, path, current)?;
            backed_up = true;
        }
        let tx = conn.transaction()?;
        tx.execute_batch(m.sql)?;
        tx.execute("INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)", (m.version, now_ms()))?;
        tx.commit()?;
    }
    Ok(())
}

fn backup(conn: &Connection, path: &Path, from_version: u32) -> Result<()> {
    let target = path.with_file_name(format!("{}.pre-v{from_version}", path.file_name().and_then(|n| n.to_str()).unwrap_or("orbit.sqlite")));
    let _ = std::fs::remove_file(&target); // VACUUM INTO refuses an existing file
    conn.execute("VACUUM INTO ?1", [target.to_string_lossy().as_ref()])?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}
