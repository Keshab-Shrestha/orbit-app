//! Hybrid Graph-RAG retrieval over Orbit memory items (`fact`, `episode`, `note`),
//! brain notes (`brain_notes`), and synced source documents (`brain_docs`).
//!
//! Combines:
//! 1. BM25 lexical scoring with IDF & title boost,
//! 2. Dense 256-d signed subword/bigram semantic feature-hashing cosine similarity,
//! 3. Reciprocal Rank Fusion (RRF) + recency prior,
//! 4. 1-hop Graph-RAG expansion across `[[wikilinks]]` and semantic links,
//! 5. Maximal Marginal Relevance (MMR) diversity re-ranking.
//!
//! Memory text is private: no log line and no error message holds stored text.

use crate::{
    Result, Store,
    brain::{BrainNodeKind, edges_of},
    index,
    time::now_ms,
    validate::SEARCH_MAX,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    time::Instant,
};

const EMBED_DIMS: usize = 256;
const CHUNK_TARGET_CHARS: usize = 360;
const CHUNK_OVERLAP_CHARS: usize = 60;
const DEFAULT_LIMIT: usize = 8;
const MAX_LIMIT: usize = 30;
const BM25_K1: f64 = 1.5;
const BM25_B: f64 = 0.75;
const RRF_K: f64 = 60.0;
const MMR_LAMBDA: f64 = 0.72;
const SEMANTIC_EDGE_THRESHOLD: f64 = 0.42;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RagRequest {
    pub query: String,
    pub limit: Option<usize>,
    pub include_neighbors: Option<bool>,
    pub kinds: Option<Vec<String>>,
    pub source_ids: Option<Vec<String>>,
    pub query_embedding: Option<Vec<f32>>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RagEmbeddingInput {
    pub node_id: String,
    pub model: String,
    pub vector: Vec<f32>,
    pub token_count: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RagEmbedBatch {
    pub items: Vec<RagEmbeddingInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnembeddedRagNode {
    pub node_id: String,
    pub kind: String,
    pub title: String,
    pub text: String,
    pub token_estimate: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RagNeighbor {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub relation: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RagHit {
    pub id: String,
    pub node_id: String,
    pub kind: String,
    pub title: String,
    pub chunk: String,
    pub score: f64,
    pub bm25_score: f64,
    pub semantic_score: f64,
    pub graph_boost: f64,
    pub matched_terms: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_id: Option<String>,
    pub neighbors: Vec<RagNeighbor>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RagStats {
    pub total_chunks: usize,
    pub total_nodes: usize,
    pub embedding_count: usize,
    pub indexed_tokens: usize,
    pub elapsed_ms: u64,
    pub strategy: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RagResponse {
    pub items: Vec<RagHit>,
    pub stats: RagStats,
    pub context_block: String,
}

#[derive(Clone)]
struct ChunkDoc {
    chunk_id: String,
    node_id: String,
    kind: String,
    title: String,
    text: String,
    source: Option<String>,
    source_id: Option<String>,
    updated_at: i64,
    title_tokens: Vec<String>,
    body_tokens: Vec<String>,
    vec: [f32; EMBED_DIMS],
}

fn cosine_slice(a: &[f32], b: &[f32]) -> f64 {
    if a.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let mut dot = 0.0_f64;
    let mut na = 0.0_f64;
    let mut nb = 0.0_f64;
    for (&x, &y) in a.iter().zip(b.iter()) {
        let fx = f64::from(x);
        let fy = f64::from(y);
        dot += fx * fy;
        na += fx * fx;
        nb += fy * fy;
    }
    let denom = na.sqrt() * nb.sqrt();
    if denom <= 0.0 {
        0.0
    } else {
        (dot / denom).clamp(0.0, 1.0)
    }
}

fn is_stopword(w: &str) -> bool {
    matches!(
        w,
        "a" | "an"
            | "and"
            | "are"
            | "as"
            | "at"
            | "be"
            | "by"
            | "for"
            | "from"
            | "has"
            | "have"
            | "in"
            | "is"
            | "it"
            | "of"
            | "on"
            | "or"
            | "that"
            | "the"
            | "to"
            | "was"
            | "with"
    )
}

fn tokenize(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for ch in text.chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                cur.push(lc);
            }
        } else if !cur.is_empty() {
            if cur.len() > 1 && !is_stopword(&cur) {
                out.push(std::mem::take(&mut cur));
            } else {
                cur.clear();
            }
        }
    }
    if cur.len() > 1 && !is_stopword(&cur) {
        out.push(cur);
    }
    out
}

fn fnv1a(bytes: &[u8], seed: u64) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325 ^ seed;
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn add_feature(vec: &mut [f32; EMBED_DIMS], feature: &[u8], weight: f32) {
    let h = fnv1a(feature, 0x9e3779b97f4a7c15);
    let idx = (h as usize) % EMBED_DIMS;
    let sign = if ((h >> 32) & 1) == 0 { 1.0 } else { -1.0 };
    vec[idx] += sign * weight;
}

fn embed_text(title: &str, body: &str) -> [f32; EMBED_DIMS] {
    let mut vec = [0.0_f32; EMBED_DIMS];
    let title_toks = tokenize(title);
    let body_toks = tokenize(body);

    for tok in &title_toks {
        add_feature(&mut vec, tok.as_bytes(), 2.2);
        add_shingles(&mut vec, tok, 0.9);
    }
    for tok in &body_toks {
        add_feature(&mut vec, tok.as_bytes(), 1.4);
        add_shingles(&mut vec, tok, 0.55);
    }
    for pair in body_toks.windows(2) {
        let mut buf = Vec::with_capacity(pair[0].len() + pair[1].len() + 1);
        buf.extend_from_slice(pair[0].as_bytes());
        buf.push(b'_');
        buf.extend_from_slice(pair[1].as_bytes());
        add_feature(&mut vec, &buf, 1.1);
    }

    let norm: f32 = vec.iter().map(|v| v * v).sum::<f32>().sqrt();
    if norm > 0.0 {
        for v in &mut vec {
            *v /= norm;
        }
    }
    vec
}

fn add_shingles(vec: &mut [f32; EMBED_DIMS], tok: &str, weight: f32) {
    let bytes = tok.as_bytes();
    if bytes.len() < 3 {
        return;
    }
    for win in bytes.windows(3) {
        add_feature(vec, win, weight);
    }
    if bytes.len() >= 4 {
        for win in bytes.windows(4) {
            add_feature(vec, win, weight * 0.75);
        }
    }
}

fn cosine(a: &[f32; EMBED_DIMS], b: &[f32; EMBED_DIMS]) -> f64 {
    let dot: f32 = a.iter().zip(b.iter()).map(|(x, y)| x * y).sum();
    f64::from(dot.clamp(0.0, 1.0))
}

fn chunk_text(text: &str) -> Vec<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= CHUNK_TARGET_CHARS {
        return vec![trimmed.to_owned()];
    }

    let mut chunks = Vec::new();
    let mut start = 0;
    while start < chars.len() {
        let mut end = (start + CHUNK_TARGET_CHARS).min(chars.len());
        if end < chars.len() {
            // Prefer breaking on newline or whitespace near the end of the window.
            let lookback_start = end.saturating_sub(80);
            if let Some(pos) = chars[lookback_start..end]
                .iter()
                .rposition(|&c| c == '\n' || c == '.' || c == ' ')
            {
                let candidate = lookback_start + pos + 1;
                if candidate > start + 80 {
                    end = candidate;
                }
            }
        }
        let slice: String = chars[start..end].iter().collect();
        let clean = slice.trim();
        if !clean.is_empty() {
            chunks.push(clean.to_owned());
        }
        if end >= chars.len() {
            break;
        }
        start = end.saturating_sub(CHUNK_OVERLAP_CHARS);
    }
    chunks
}

fn short_title(text: &str) -> String {
    let line = text.lines().next().unwrap_or("").trim();
    let chars: Vec<char> = line.chars().collect();
    if chars.len() <= 60 {
        line.to_owned()
    } else {
        let mut out: String = chars[..59].iter().collect();
        out.push('…');
        out
    }
}

/// Delete the neural vectors of the nodes that `nodes` selects (a static `SELECT id ...`). Call it in the
/// transaction that deletes those nodes, before the delete: a forgotten text keeps no vector (ADR-024).
pub(crate) fn forget_embeddings(conn: &rusqlite::Connection, nodes: &'static str, params: impl rusqlite::Params) -> Result<()> {
    conn.execute(&format!("DELETE FROM rag_embeddings WHERE node_id IN ({nodes})"), params)?;
    Ok(())
}

impl Store {
    /// Save dense neural embeddings generated by an AI provider into SQLite.
    pub fn upsert_rag_embeddings(&self, batch: RagEmbedBatch) -> Result<usize> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let now = now_ms();
        let mut count = 0usize;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO rag_embeddings (node_id, model, dims, vector_json, token_count, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(node_id) DO UPDATE SET
                   model = excluded.model,
                   dims = excluded.dims,
                   vector_json = excluded.vector_json,
                   token_count = excluded.token_count,
                   updated_at = excluded.updated_at",
            )?;
            for item in batch.items {
                if item.vector.is_empty() || item.node_id.trim().is_empty() {
                    continue;
                }
                let dims = i64::try_from(item.vector.len()).unwrap_or(0);
                let tokens = i64::try_from(item.token_count).unwrap_or(0);
                let json = serde_json::to_string(&item.vector)
                    .map_err(|_| crate::Error::invalid("vector", "invalid embedding vector"))?;
                stmt.execute(rusqlite::params![item.node_id, item.model, dims, json, tokens, now])?;
                count += 1;
            }
        }
        tx.commit()?;
        Ok(count)
    }

    /// Return up to `limit` memory/note/source nodes that do not yet have a current neural embedding.
    pub fn list_unembedded_rag_nodes(&self, limit: usize) -> Result<Vec<UnembeddedRagNode>> {
        let cap = limit.clamp(1, 100);
        let conn = self.lock();
        let mut out = Vec::new();
        let mut existing = HashSet::new();
        {
            let mut stmt = conn.prepare("SELECT node_id FROM rag_embeddings")?;
            for row in stmt.query_map([], |r| r.get::<_, String>(0))? {
                existing.insert(row?);
            }
        }
        {
            let mut stmt = conn.prepare("SELECT id, title, body FROM brain_notes ORDER BY updated_at DESC")?;
            for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))? {
                let (id, title, body) = row?;
                if existing.contains(&id) {
                    continue;
                }
                let text = format!("{title}\n{body}").chars().take(3500).collect::<String>();
                let token_estimate = (text.len() / 4).max(1);
                out.push(UnembeddedRagNode { node_id: id, kind: "note".to_owned(), title, text, token_estimate });
                if out.len() >= cap {
                    return Ok(out);
                }
            }
        }
        for doc in index::document_nodes(&conn)? {
            if existing.contains(&doc.id) {
                continue;
            }
            let text = format!("{}\n{}", doc.title, doc.body).chars().take(3500).collect::<String>();
            let token_estimate = (text.len() / 4).max(1);
            out.push(UnembeddedRagNode { node_id: doc.id, kind: "source".to_owned(), title: doc.title, text, token_estimate });
            if out.len() >= cap {
                return Ok(out);
            }
        }
        {
            let mut stmt = conn.prepare("SELECT id, kind, text FROM memory_items ORDER BY updated_at DESC")?;
            for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))? {
                let (id, kind, text) = row?;
                if existing.contains(&id) {
                    continue;
                }
                let title = short_title(&text);
                let clean = text.chars().take(3500).collect::<String>();
                let token_estimate = (clean.len() / 4).max(1);
                out.push(UnembeddedRagNode { node_id: id, kind, title, text: clean, token_estimate });
                if out.len() >= cap {
                    break;
                }
            }
        }
        Ok(out)
    }

    /// Execute a hybrid Graph-RAG query over memory items (`fact`, `episode`, `note`),
    /// brain notes (`brain_notes`), and synced source documents (`brain_docs`).
    pub fn rag_query(&self, req: RagRequest) -> Result<RagResponse> {
        let started = Instant::now();
        let query = req.query.trim();
        if query.chars().count() > SEARCH_MAX {
            return Err(crate::Error::invalid(
                "query",
                format!("must have at most {SEARCH_MAX} characters"),
            ));
        }

        let limit = req.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
        let include_neighbors = req.include_neighbors.unwrap_or(true);
        let allowed_kinds: Option<HashSet<String>> = req
            .kinds
            .filter(|k| !k.is_empty())
            .map(|k| k.into_iter().map(|s| s.to_lowercase()).collect());
        let allowed_sources: Option<HashSet<String>> = req
            .source_ids
            .filter(|s| !s.is_empty())
            .map(|s| s.into_iter().collect());
        let query_embedding = req.query_embedding;

        let conn = self.lock();
        let mut docs: Vec<ChunkDoc> = Vec::new();
        let mut node_meta: HashMap<String, (String, String, [f32; EMBED_DIMS])> = HashMap::new();
        let mut total_nodes = 0usize;

        // Load stored neural embeddings + token stats.
        let mut neural_vecs: HashMap<String, Vec<f32>> = HashMap::new();
        let mut indexed_tokens = 0usize;
        {
            let mut stmt = conn.prepare("SELECT node_id, vector_json, token_count FROM rag_embeddings")?;
            for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))? {
                let (nid, vjson, tok) = row?;
                indexed_tokens += usize::try_from(tok.max(0)).unwrap_or(0);
                if let Ok(vec) = serde_json::from_str::<Vec<f32>>(&vjson) {
                    neural_vecs.insert(nid, vec);
                }
            }
        }
        let embedding_count = neural_vecs.len();

        // 1. Load memory items (facts, episodes, notes). When filtering by `source_ids`, skip memory items unless requested.
        if allowed_sources.is_none() {
            let mut stmt = conn.prepare(
                "SELECT id, kind, text, source, updated_at FROM memory_items ORDER BY updated_at DESC",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            })?;
            for row in rows {
                let (id, kind, text, source, updated_at) = row?;
                total_nodes += 1;
                if let Some(ref allow) = allowed_kinds
                    && !allow.contains(&kind)
                {
                    continue;
                }
                let title = short_title(&text);
                let vec = embed_text(&title, &text);
                node_meta.insert(id.clone(), (title.clone(), kind.clone(), vec));
                for (ci, chunk) in chunk_text(&text).into_iter().enumerate() {
                    docs.push(ChunkDoc {
                        chunk_id: format!("{id}#c{ci}"),
                        node_id: id.clone(),
                        kind: kind.clone(),
                        title: title.clone(),
                        title_tokens: tokenize(&title),
                        body_tokens: tokenize(&chunk),
                        vec: embed_text(&title, &chunk),
                        text: chunk,
                        source: Some(source.clone()),
                        source_id: None,
                        updated_at,
                    });
                }
            }
        }

        // 2. Load brain notes (skipped only when scoped strictly to specific source folders).
        if allowed_sources.is_none() {
            let mut stmt =
                conn.prepare("SELECT id, title, body, updated_at FROM brain_notes ORDER BY updated_at DESC")?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })?;
            for row in rows {
                let (id, title, body, updated_at) = row?;
                total_nodes += 1;
                if let Some(ref allow) = allowed_kinds
                    && !allow.contains("note")
                {
                    continue;
                }
                let vec = embed_text(&title, &body);
                node_meta.insert(id.clone(), (title.clone(), "note".to_owned(), vec));
                let chunks = if body.trim().is_empty() {
                    vec![title.clone()]
                } else {
                    chunk_text(&body)
                };
                for (ci, chunk) in chunks.into_iter().enumerate() {
                    docs.push(ChunkDoc {
                        chunk_id: format!("{id}#c{ci}"),
                        node_id: id.clone(),
                        kind: "note".to_owned(),
                        title: title.clone(),
                        title_tokens: tokenize(&title),
                        body_tokens: tokenize(&chunk),
                        vec: embed_text(&title, &chunk),
                        text: chunk,
                        source: None,
                        source_id: None,
                        updated_at,
                    });
                }
            }
        }

        // 3. Load enabled source documents.
        let doc_nodes = index::document_nodes(&conn)?;
        let doc_links = index::document_links(&conn)?;
        for node in &doc_nodes {
            total_nodes += 1;
            if let Some(ref allow_src) = allowed_sources {
                let matches_src = node.source_id.as_ref().is_some_and(|sid| allow_src.contains(sid));
                if !matches_src {
                    continue;
                }
            }
            if let Some(ref allow) = allowed_kinds
                && !allow.contains("source")
            {
                continue;
            }
            let vec = embed_text(&node.title, &node.body);
            node_meta.insert(node.id.clone(), (node.title.clone(), "source".to_owned(), vec));
            let chunks = if node.body.trim().is_empty() {
                vec![node.title.clone()]
            } else {
                chunk_text(&node.body)
            };
            for (ci, chunk) in chunks.into_iter().enumerate() {
                docs.push(ChunkDoc {
                    chunk_id: format!("{}#c{ci}", node.id),
                    node_id: node.id.clone(),
                    kind: "source".to_owned(),
                    title: node.title.clone(),
                    title_tokens: tokenize(&node.title),
                    body_tokens: tokenize(&chunk),
                    vec: embed_text(&node.title, &chunk),
                    text: chunk,
                    source: node.path.clone(),
                    source_id: node.source_id.clone(),
                    updated_at: node.updated_at,
                });
            }
        }

        // Load explicit graph edges for 1-hop Graph-RAG expansion.
        let mut graph_nodes = Vec::new();
        {
            let mut stmt = conn.prepare("SELECT id, title, body, updated_at FROM brain_notes")?;
            let rows = stmt.query_map([], |r| {
                Ok(crate::BrainNode {
                    id: r.get(0)?,
                    kind: BrainNodeKind::Note,
                    title: r.get(1)?,
                    body: r.get(2)?,
                    updated_at: r.get(3)?,
                    source_id: None,
                    path: None,
                    snippet: None,
                })
            })?;
            for row in rows {
                graph_nodes.push(row?);
            }
        }
        graph_nodes.extend(doc_nodes);
        let explicit_edges = edges_of(&graph_nodes, &doc_links);
        drop(conn);

        if query.is_empty() || docs.is_empty() {
            return Ok(RagResponse {
                items: Vec::new(),
                stats: RagStats {
                    total_chunks: docs.len(),
                    total_nodes,
                    embedding_count,
                    indexed_tokens,
                    elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(0),
                    strategy: if query_embedding.is_some() && embedding_count > 0 {
                        "hybrid-neural-bm25-rrf-mmr-graph".to_owned()
                    } else {
                        "hybrid-bm25-vector-rrf-mmr-graph".to_owned()
                    },
                },
                context_block: String::new(),
            });
        }

        let query_tokens = tokenize(query);
        let query_lower = query.to_lowercase();
        let query_vec = embed_text(query, query);

        // Build adjacency map from explicit links + semantic edges between nodes.
        let mut adj: HashMap<String, Vec<(String, String)>> = HashMap::new();
        for edge in explicit_edges {
            if let Some(to) = edge.to
                && edge.from != to
            {
                adj.entry(edge.from.clone())
                    .or_default()
                    .push((to.clone(), "link".to_owned()));
                adj.entry(to)
                    .or_default()
                    .push((edge.from, "backlink".to_owned()));
            }
        }
        let node_ids: Vec<String> = node_meta.keys().cloned().collect();
        if node_ids.len() <= 250 {
            for a_idx in 0..node_ids.len() {
                for b_idx in (a_idx + 1)..node_ids.len() {
                    let a_id = &node_ids[a_idx];
                    let b_id = &node_ids[b_idx];
                    let sim = cosine(&node_meta[a_id].2, &node_meta[b_id].2);
                    if sim >= SEMANTIC_EDGE_THRESHOLD {
                        adj.entry(a_id.clone())
                            .or_default()
                            .push((b_id.clone(), "semantic".to_owned()));
                        adj.entry(b_id.clone())
                            .or_default()
                            .push((a_id.clone(), "semantic".to_owned()));
                    }
                }
            }
        }

        // Compute DF and average length for BM25.
        let n_docs = docs.len() as f64;
        let avg_len = (docs.iter().map(|d| d.body_tokens.len() + d.title_tokens.len()).sum::<usize>() as f64 / n_docs).max(1.0);
        let mut df: HashMap<&str, usize> = HashMap::new();
        for qt in &query_tokens {
            let count = docs
                .iter()
                .filter(|d| {
                    d.body_tokens.iter().any(|t| t == qt || t.starts_with(qt))
                        || d.title_tokens.iter().any(|t| t == qt || t.starts_with(qt))
                })
                .count();
            df.insert(qt.as_str(), count);
        }

        let now = now_ms();
        struct Scored {
            idx: usize,
            bm25: f64,
            semantic: f64,
            graph_boost: f64,
            fused: f64,
            matched: Vec<String>,
        }

        let mut scored: Vec<Scored> = Vec::with_capacity(docs.len());
        for (idx, doc) in docs.iter().enumerate() {
            let doc_len = (doc.body_tokens.len() + doc.title_tokens.len()) as f64;
            let mut bm25 = 0.0_f64;
            let mut matched = Vec::new();
            for qt in &query_tokens {
                let tf_body = doc
                    .body_tokens
                    .iter()
                    .filter(|t| *t == qt || t.starts_with(qt))
                    .count() as f64;
                let tf_title = doc
                    .title_tokens
                    .iter()
                    .filter(|t| *t == qt || t.starts_with(qt))
                    .count() as f64
                    * 1.8;
                let tf = tf_body + tf_title;
                if tf > 0.0 {
                    matched.push(qt.clone());
                    let n_qi = *df.get(qt.as_str()).unwrap_or(&0) as f64;
                    let idf = ((n_docs - n_qi + 0.5) / (n_qi + 0.5) + 1.0).ln();
                    bm25 += idf * ((tf * (BM25_K1 + 1.0)) / (tf + BM25_K1 * (1.0 - BM25_B + BM25_B * (doc_len / avg_len))));
                }
            }
            if doc.text.to_lowercase().contains(&query_lower) || doc.title.to_lowercase().contains(&query_lower) {
                bm25 += 1.25;
            }
            let local_sem = cosine(&query_vec, &doc.vec);
            let neural_sem = query_embedding
                .as_ref()
                .and_then(|qe| neural_vecs.get(&doc.node_id).map(|nv| cosine_slice(qe, nv)))
                .unwrap_or(0.0);
            let semantic = if neural_sem > 0.0 {
                (neural_sem * 0.65 + local_sem * 0.35).min(1.0)
            } else {
                local_sem
            };
            scored.push(Scored {
                idx,
                bm25,
                semantic,
                graph_boost: 0.0,
                fused: 0.0,
                matched,
            });
        }

        // Compute RRF ranks for BM25 and Semantic separately.
        let mut bm25_order: Vec<usize> = (0..scored.len()).collect();
        bm25_order.sort_by(|&a, &b| scored[b].bm25.total_cmp(&scored[a].bm25));
        let mut bm25_rank = vec![scored.len(); scored.len()];
        for (rank, &i) in bm25_order.iter().enumerate() {
            if scored[i].bm25 > 0.0 {
                bm25_rank[i] = rank;
            }
        }

        let mut sem_order: Vec<usize> = (0..scored.len()).collect();
        sem_order.sort_by(|&a, &b| scored[b].semantic.total_cmp(&scored[a].semantic));
        let mut sem_rank = vec![scored.len(); scored.len()];
        for (rank, &i) in sem_order.iter().enumerate() {
            if scored[i].semantic > 0.05 {
                sem_rank[i] = rank;
            }
        }

        let max_bm25 = scored.iter().map(|s| s.bm25).fold(0.0_f64, f64::max).max(1e-6);
        for (i, s) in scored.iter_mut().enumerate() {
            let rrf_b = if s.bm25 > 0.0 { 1.0 / (RRF_K + bm25_rank[i] as f64) } else { 0.0 };
            let rrf_s = if s.semantic > 0.05 { 1.0 / (RRF_K + sem_rank[i] as f64) } else { 0.0 };
            let age_days = ((now - docs[s.idx].updated_at).max(0) as f64) / 86_400_000.0;
            let recency = (-age_days / 45.0).exp() * 0.04;
            let norm_bm25 = (s.bm25 / max_bm25) * 0.42;
            let norm_sem = s.semantic * 0.46;
            s.fused = norm_bm25 + norm_sem + (rrf_b + rrf_s) * 4.5 + recency;
        }

        // 1-hop Graph-RAG boost from top seed nodes.
        if include_neighbors {
            let mut seed_order: Vec<usize> = (0..scored.len()).collect();
            seed_order.sort_by(|&a, &b| scored[b].fused.total_cmp(&scored[a].fused));
            let mut node_boost: HashMap<String, f64> = HashMap::new();
            for &si in seed_order.iter().take(4) {
                let seed = &scored[si];
                if seed.bm25 <= 0.0 && seed.semantic < 0.16 {
                    continue;
                }
                let seed_node = &docs[seed.idx].node_id;
                if let Some(nbrs) = adj.get(seed_node) {
                    for (nbr_id, rel) in nbrs {
                        let weight = if rel == "semantic" { 0.08 } else { 0.14 };
                        let entry = node_boost.entry(nbr_id.clone()).or_insert(0.0);
                        *entry = (*entry + weight * seed.fused).min(0.22);
                    }
                }
            }
            for s in &mut scored {
                if let Some(&boost) = node_boost.get(&docs[s.idx].node_id) {
                    s.graph_boost = boost;
                    s.fused += boost;
                }
            }
        }

        // Filter candidates with real signal, then select top `limit` via MMR diversity.
        let mut candidates: Vec<Scored> = scored
            .into_iter()
            .filter(|s| s.bm25 > 0.0 || s.semantic >= 0.12 || s.graph_boost > 0.0)
            .collect();
        candidates.sort_by(|a, b| b.fused.total_cmp(&a.fused));
        candidates.truncate(limit * 4);

        let mut chosen = vec![false; candidates.len()];
        let mut selected_final: Vec<&Scored> = Vec::with_capacity(limit);
        while selected_final.len() < limit {
            let mut best_pos = None;
            let mut best_mmr = f64::NEG_INFINITY;
            for (pos, cand) in candidates.iter().enumerate() {
                if chosen[pos] {
                    continue;
                }
                let redundancy = selected_final
                    .iter()
                    .map(|sel| {
                        let sim = cosine(&docs[cand.idx].vec, &docs[sel.idx].vec);
                        if docs[cand.idx].node_id == docs[sel.idx].node_id {
                            sim.max(0.88)
                        } else {
                            sim
                        }
                    })
                    .fold(0.0_f64, f64::max);
                let mmr = MMR_LAMBDA * cand.fused - (1.0 - MMR_LAMBDA) * redundancy;
                if mmr > best_mmr {
                    best_mmr = mmr;
                    best_pos = Some(pos);
                }
            }
            let Some(pos) = best_pos else { break };
            chosen[pos] = true;
            selected_final.push(&candidates[pos]);
        }

        let top_score = selected_final.first().map(|s| s.fused).unwrap_or(1.0).max(1e-6);
        let mut items = Vec::with_capacity(selected_final.len());
        let mut context_lines = Vec::with_capacity(selected_final.len());
        for (rank, s) in selected_final.iter().enumerate() {
            let doc = &docs[s.idx];
            let norm_score = ((s.fused / top_score) * 0.96).min(1.0);
            let mut neighbors = Vec::new();
            if include_neighbors && let Some(nbrs) = adj.get(&doc.node_id) {
                let mut seen_nbr = HashSet::new();
                for (nid, rel) in nbrs {
                    if seen_nbr.insert(nid.clone())
                        && let Some((ntitle, nkind, _)) = node_meta.get(nid)
                    {
                        neighbors.push(RagNeighbor {
                            id: nid.clone(),
                            title: ntitle.clone(),
                            kind: nkind.clone(),
                            relation: rel.clone(),
                        });
                        if neighbors.len() >= 4 {
                            break;
                        }
                    }
                }
            }
            context_lines.push(format!(
                "[{}] ({} · {} · score {:.2}) {}",
                rank + 1,
                doc.kind,
                doc.title,
                norm_score,
                doc.text
            ));
            items.push(RagHit {
                id: doc.chunk_id.clone(),
                node_id: doc.node_id.clone(),
                kind: doc.kind.clone(),
                title: doc.title.clone(),
                chunk: doc.text.clone(),
                score: (norm_score * 1000.0).round() / 1000.0,
                bm25_score: (s.bm25 * 1000.0).round() / 1000.0,
                semantic_score: (s.semantic * 1000.0).round() / 1000.0,
                graph_boost: (s.graph_boost * 1000.0).round() / 1000.0,
                matched_terms: s.matched.clone(),
                source: doc.source.clone(),
                source_id: doc.source_id.clone(),
                neighbors,
                updated_at: doc.updated_at,
            });
        }

        Ok(RagResponse {
            items,
            stats: RagStats {
                total_chunks: docs.len(),
                total_nodes,
                embedding_count,
                indexed_tokens,
                elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(0),
                strategy: if query_embedding.is_some() && embedding_count > 0 {
                    "hybrid-neural-bm25-rrf-mmr-graph".to_owned()
                } else {
                    "hybrid-bm25-vector-rrf-mmr-graph".to_owned()
                },
            },
            context_block: context_lines.join("\n"),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{NewMemoryItem, NewNote};

    fn open() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), std::sync::Arc::new(|_| {})).unwrap();
        (dir, store)
    }

    #[test]
    fn hybrid_rag_searches_facts_notes_and_expands_graph_neighbors() {
        let (_dir, store) = open();
        store
            .add_memory(NewMemoryItem {
                text: "Owner prefers dark mode with floating glass panels and high-contrast monospace telemetry.".to_owned(),
                kind: None,
                source: Some("onboarding".to_owned()),
            })
            .unwrap();
        let hub = store
            .create_note(NewNote {
                title: "Orbit Architecture".to_owned(),
                body: "See [[Memory Graph]] for how obsidian-style orb physics connects notes and facts.".to_owned(),
            })
            .unwrap();
        store
            .create_note(NewNote {
                title: "Memory Graph".to_owned(),
                body: "Interactive glowing orbs with repulsion, spring tension, and semantic auto-linking.".to_owned(),
            })
            .unwrap();

        let res = store
            .rag_query(RagRequest {
                query: "obsidian orb physics".to_owned(),
                limit: Some(5),
                include_neighbors: Some(true),
                kinds: None,
                source_ids: None,
                query_embedding: None,
            })
            .unwrap();

        assert!(!res.items.is_empty());
        assert_eq!(res.stats.total_nodes, 3);
        assert!(res.items.iter().any(|h| h.node_id == hub.id));
        assert!(res.items.iter().any(|h| !h.neighbors.is_empty()));
        assert!(!res.context_block.is_empty());

        let mem_res = store
            .rag_query(RagRequest {
                query: "monospace telemetry".to_owned(),
                limit: Some(3),
                include_neighbors: Some(false),
                kinds: Some(vec!["fact".to_owned()]),
                source_ids: None,
                query_embedding: None,
            })
            .unwrap();
        assert_eq!(mem_res.items.len(), 1);
        assert_eq!(mem_res.items[0].kind, "fact");

        // Neural embedding storage & retrieval blending test
        let saved = store
            .upsert_rag_embeddings(RagEmbedBatch {
                items: vec![RagEmbeddingInput {
                    node_id: hub.id.clone(),
                    model: "text-embedding-3-small".to_owned(),
                    vector: vec![0.9, 0.1, 0.0],
                    token_count: 14,
                }],
            })
            .unwrap();
        assert_eq!(saved, 1);
        let neural_res = store
            .rag_query(RagRequest {
                query: "obsidian".to_owned(),
                limit: Some(3),
                include_neighbors: Some(false),
                kinds: None,
                source_ids: None,
                query_embedding: Some(vec![0.9, 0.1, 0.0]),
            })
            .unwrap();
        assert_eq!(neural_res.stats.embedding_count, 1);
        assert_eq!(neural_res.stats.indexed_tokens, 14);
        assert_eq!(neural_res.stats.strategy, "hybrid-neural-bm25-rrf-mmr-graph");
    }

    #[test]
    fn chunker_splits_long_notes_with_overlap() {
        let long = (0..120).map(|i| format!("token{i}")).collect::<Vec<_>>().join(" ");
        let chunks = chunk_text(&long);
        assert!(chunks.len() >= 2);
    }
}
