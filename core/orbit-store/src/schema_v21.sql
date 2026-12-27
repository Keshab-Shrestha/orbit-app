-- Neural RAG embeddings for memory items, brain notes, and synced source documents.
CREATE TABLE rag_embeddings (
    node_id     TEXT PRIMARY KEY,
    model       TEXT NOT NULL,
    dims        INTEGER NOT NULL,
    vector_json TEXT NOT NULL,
    token_count INTEGER NOT NULL DEFAULT 0,
    updated_at  INTEGER NOT NULL
) STRICT;
