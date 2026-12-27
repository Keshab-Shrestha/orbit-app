CREATE TABLE screen_memory (
  app_key TEXT PRIMARY KEY,
  controls_json TEXT NOT NULL DEFAULT '[]',
  recipes_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  seen_count INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
) STRICT;
