//! SQL for the document tables (schema 3). The caller holds the connection lock and decides the transaction.
//! Text of files is private: nothing here logs it, and errors hold no text.
use super::parse::{LinkKind, Parsed};
use crate::{
    Result,
    brain::{BrainNode, BrainNodeKind},
    new_id,
};
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::HashMap;

/// Characters of a document that the graph and a search hit carry. The full text stays in the store.
const EXCERPT_CHARS: i64 = 400;

pub struct Known {
    pub size: i64,
    pub mtime_ms: i64,
    pub hash: String,
}

pub struct Doc {
    pub rel: String,
    pub size: i64,
    pub mtime_ms: i64,
    pub hash: String,
    pub parsed: Parsed,
}

pub enum Pending {
    Upsert(Doc),
    /// The file changed on disk but its text did not (same hash): keep the row, note the new size and time.
    Touch { rel: String, size: i64, mtime_ms: i64 },
}

/// A link of a document, as stored. `target` is a title (`Wiki`) or a relative path (`Path`).
pub struct DocLink {
    pub from: String,
    pub source_id: String,
    pub kind: LinkKind,
    pub target: String,
}

pub fn known(conn: &Connection, source_id: &str) -> Result<HashMap<String, Known>> {
    let mut stmt = conn.prepare("SELECT rel_path, size, mtime_ms, hash FROM brain_documents WHERE source_id = ?1")?;
    let rows = stmt.query_map([source_id], |r| Ok((r.get::<_, String>(0)?, Known { size: r.get(1)?, mtime_ms: r.get(2)?, hash: r.get(3)? })))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn apply(conn: &Connection, source_id: &str, pending: Pending) -> Result<()> {
    match pending {
        Pending::Touch { rel, size, mtime_ms } => {
            conn.execute("UPDATE brain_documents SET size = ?3, mtime_ms = ?4 WHERE source_id = ?1 AND rel_path = ?2", params![source_id, rel, size, mtime_ms])?;
        }
        Pending::Upsert(doc) => {
            let tags = doc.parsed.tags.join("\n");
            let seq: Option<i64> =
                conn.query_row("SELECT seq FROM brain_documents WHERE source_id = ?1 AND rel_path = ?2", params![source_id, doc.rel], |r| r.get(0)).optional()?;
            let seq = match seq {
                Some(seq) => {
                    conn.execute(
                        "UPDATE brain_documents SET size = ?2, mtime_ms = ?3, hash = ?4, title = ?5, tags = ?6, body = ?7 WHERE seq = ?1",
                        params![seq, doc.size, doc.mtime_ms, doc.hash, doc.parsed.title, tags, doc.parsed.text],
                    )?;
                    conn.execute("DELETE FROM brain_doc_links WHERE doc_seq = ?1", [seq])?;
                    seq
                }
                None => {
                    conn.execute(
                        "INSERT INTO brain_documents (id, source_id, rel_path, size, mtime_ms, hash, title, tags, body) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                        params![new_id(), source_id, doc.rel, doc.size, doc.mtime_ms, doc.hash, doc.parsed.title, tags, doc.parsed.text],
                    )?;
                    conn.last_insert_rowid()
                }
            };
            let mut link = conn.prepare_cached("INSERT INTO brain_doc_links (doc_seq, kind, target) VALUES (?1, ?2, ?3)")?;
            for l in &doc.parsed.links {
                link.execute(params![seq, l.kind.as_str(), l.target])?;
            }
        }
    }
    Ok(())
}

/// Merge the whole index, so that the old words leave the index file. Needed after every delete of documents.
fn merge_index(conn: &Connection) -> Result<()> {
    // ponytail: merges the whole index. Fine for 5 000 files per source; merge in steps if that grows.
    conn.execute("INSERT INTO brain_doc_fts (brain_doc_fts) VALUES ('optimize')", [])?;
    Ok(())
}

/// Delete every document of a source (links go with them). Returns how many.
pub fn purge_source(conn: &Connection, source_id: &str) -> Result<usize> {
    crate::rag::forget_embeddings(conn, "SELECT id FROM brain_documents WHERE source_id = ?1", [source_id])?;
    let n = conn.execute("DELETE FROM brain_documents WHERE source_id = ?1", [source_id])?;
    if n > 0 {
        merge_index(conn)?;
    }
    Ok(n)
}

/// Delete the documents of these relative paths. Returns how many.
pub fn remove(conn: &Connection, source_id: &str, rels: &[String]) -> Result<usize> {
    let mut n = 0;
    let mut stmt = conn.prepare_cached("DELETE FROM brain_documents WHERE source_id = ?1 AND rel_path = ?2")?;
    for rel in rels {
        crate::rag::forget_embeddings(conn, "SELECT id FROM brain_documents WHERE source_id = ?1 AND rel_path = ?2", params![source_id, rel])?;
        n += stmt.execute(params![source_id, rel])?;
    }
    if n > 0 {
        merge_index(conn)?;
    }
    Ok(n)
}

pub fn count(conn: &Connection, source_id: &str) -> Result<i64> {
    Ok(conn.query_row("SELECT COUNT(*) FROM brain_documents WHERE source_id = ?1", [source_id], |r| r.get(0))?)
}

fn node(r: &rusqlite::Row<'_>, snippet: Option<String>) -> rusqlite::Result<BrainNode> {
    Ok(BrainNode {
        id: r.get(0)?,
        kind: BrainNodeKind::Source,
        title: r.get(1)?,
        body: r.get(2)?,
        updated_at: r.get(3)?,
        source_id: Some(r.get(4)?),
        path: Some(r.get(5)?),
        snippet,
    })
}

// A document is read only while its source is enabled (the join). Purge on disable already removes them.
const NODE_COLS: &str = "d.id, d.title, substr(d.body, 1, ?1), d.mtime_ms, d.source_id, d.rel_path";
const ENABLED_JOIN: &str = "JOIN brain_sources s ON s.id = d.source_id AND s.enabled = 1";

/// Document nodes, by source (oldest first) then path. The body is an excerpt.
pub fn nodes(conn: &Connection) -> Result<Vec<BrainNode>> {
    let mut stmt = conn.prepare(&format!("SELECT {NODE_COLS} FROM brain_documents d {ENABLED_JOIN} ORDER BY s.created_at, s.rowid, d.rel_path"))?;
    Ok(stmt.query_map([EXCERPT_CHARS], |r| node(r, None))?.collect::<rusqlite::Result<_>>()?)
}

pub fn links(conn: &Connection) -> Result<Vec<DocLink>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT d.id, d.source_id, l.kind, l.target FROM brain_doc_links l JOIN brain_documents d ON d.seq = l.doc_seq {ENABLED_JOIN} ORDER BY d.seq, l.rowid"
    ))?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)))?;
    Ok(rows
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .filter_map(|(from, source_id, kind, target)| LinkKind::parse(&kind).map(|kind| DocLink { from, source_id, kind, target }))
        .collect())
}

/// Documents that match an FTS5 query, best first, each with a snippet of the text around the match.
pub fn search(conn: &Connection, fts: &str, limit: i64) -> Result<Vec<BrainNode>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {NODE_COLS}, snippet(brain_doc_fts, -1, '', '', '…', 12) FROM brain_doc_fts
         JOIN brain_documents d ON d.seq = brain_doc_fts.rowid {ENABLED_JOIN}
         WHERE brain_doc_fts MATCH ?2 ORDER BY rank LIMIT ?3"
    ))?;
    Ok(stmt.query_map(params![EXCERPT_CHARS, fts, limit], |r| node(r, Some(r.get(6)?)))?.collect::<rusqlite::Result<_>>()?)
}
