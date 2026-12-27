//! Filters for agent-proposed facts. Run them both at proposal and approval.
use crate::{Error, Result};
use rusqlite::{Connection, params};
use std::hash::{DefaultHasher, Hash, Hasher};

/// The most facts that Orbit keeps.
pub const FACTS_MAX: usize = 500;
/// Lower case, one space between words, no dot or space at the end.
pub(crate) fn normal(text: &str) -> String {
    let words: Vec<String> = text.split_whitespace().map(str::to_lowercase).collect();
    words.join(" ").trim_end_matches(['.', ' ']).to_owned()
}

// ponytail: `DefaultHasher::new()` has fixed keys today. If a new Rust version changes the hash, old forgotten facts stop matching and a fact can come back once.
fn hash(text: &str) -> i64 {
    let mut hasher = DefaultHasher::new();
    normal(text).hash(&mut hasher);
    hasher.finish() as i64
}

/// Words that say the text is about a secret. Lower case.
const SECRET_WORDS: [&str; 17] = [
    "password", "passwd", "passcode", "api key", "apikey", "api_key", "secret", "private key", "access token", "auth token", "bearer ", "credit card",
    "card number", "social security", "one-time code", "recovery code", "seed phrase",
];
/// Starts of well known keys and tokens.
const SECRET_STARTS: [&str; 9] = ["sk-", "sk_", "ghp_", "gho_", "github_pat_", "xox", "akia", "aiza", "eyj"];

/// True when the text looks like it holds a secret: a word for one, a known key start, a key block, or a long mixed token.
pub fn looks_secret(text: &str) -> bool {
    let lower = text.to_lowercase();
    if lower.contains("-----begin")
        || SECRET_WORDS.iter().any(|w| lower.contains(w))
        || lower.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').any(|word| {
            matches!(word, "token" | "tokens" | "credential" | "credentials" | "passphrase" | "passphrases")
        })
    {
        return true;
    }
    lower.split_whitespace().any(|raw| {
        let token = raw.trim_matches(|c: char| !c.is_ascii_alphanumeric());
        let key_like = token.len() >= 20
            && token.chars().all(|c| c.is_ascii_alphanumeric() || "_-+/=".contains(c))
            && token.chars().any(|c| c.is_ascii_digit())
            && token.chars().any(|c| c.is_ascii_alphabetic());
        key_like || (token.len() >= 8 && SECRET_STARTS.iter().any(|s| token.starts_with(s)))
    })
}

/// Keep the hash of a fact that is going away. Nothing but the number stays.
pub(crate) fn forget_hash(conn: &Connection, text: &str) -> Result<()> {
    conn.execute("INSERT OR IGNORE INTO forgotten_facts (hash) VALUES (?1)", params![hash(text)])?;
    Ok(())
}

pub(crate) fn check_fact(conn: &Connection, text: &str) -> Result<()> {
    if looks_secret(text) {
        return Err(Error::rejected("secret", "This fact looks like it contains a secret."));
    }
    let mut stmt = conn.prepare("SELECT text FROM memory_items WHERE kind = 'fact'")?;
    let kept: Vec<String> = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    if kept.iter().any(|kept| normal(kept) == normal(text)) {
        return Err(Error::conflict("known", "This fact is already in memory."));
    }
    if conn.query_row("SELECT EXISTS (SELECT 1 FROM forgotten_facts WHERE hash = ?1)", [hash(text)], |r| r.get::<_, bool>(0))? {
        return Err(Error::conflict("forgotten", "This fact was already forgotten."));
    }
    if kept.len() >= FACTS_MAX {
        return Err(Error::conflict("full", "Memory is full. Forget some facts before keeping another."));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{MemoryItem, MemoryKind, Store, validate::MEMORY_TEXT_MAX};

    fn keep(store: &Store, text: &str, source: &str) -> Result<MemoryItem> {
        let queued = store.suggest_fact(text, source, None)?;
        store.accept_suggestion(&queued.id)
    }

    fn open() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), std::sync::Arc::new(|_| {})).unwrap();
        (dir, store)
    }

    #[test]
    fn secrets_are_found_by_word_start_block_and_shape() {
        let fixture: std::collections::HashMap<String, Vec<String>> =
            serde_json::from_str(include_str!("../../../scripts/fixtures/secret-filter.json")).unwrap();
        for text in &fixture["blocked"] {
            assert!(looks_secret(text), "{text}");
        }
        for text in &fixture["allowed"] {
            assert!(!looks_secret(text), "{text}");
        }
    }

    #[test]
    fn a_fact_is_saved_once() {
        let (_dir, s) = open();
        let item = keep(&s, "Alex prefers short answers.", "Chat: A").unwrap();
        assert_eq!((item.kind, item.source.as_str()), (MemoryKind::Fact, "Chat: A"));
        assert!(keep(&s, "  alex prefers   SHORT answers ", "").is_err());
        assert_eq!(s.list_memory().unwrap().len(), 1);
    }

    #[test]
    fn a_forgotten_fact_does_not_come_back_and_no_text_stays() {
        let (dir, s) = open();
        let item = keep(&s, "Alex likes black tea.", "Chat: A").unwrap();
        s.forget_memory(&item.id).unwrap();
        assert!(keep(&s, "alex likes black tea", "Chat: B").is_err());
        assert!(s.list_memory().unwrap().is_empty());
        let bytes = std::fs::read(dir.path().join(crate::DB_FILE)).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("likes black tea"), "the text is gone from the file");
    }

    #[test]
    fn clearing_the_facts_also_stops_them_from_coming_back() {
        let (_dir, s) = open();
        keep(&s, "First fact.", "").unwrap();
        s.clear_memory(Some(MemoryKind::Fact)).unwrap();
        assert!(keep(&s, "first fact", "").is_err());
        assert!(keep(&s, "A new fact.", "").is_ok());
    }

    #[test]
    fn bad_input_secrets_and_the_cap() {
        let (_dir, s) = open();
        assert!(keep(&s, "   ", "").is_err());
        assert!(keep(&s, &"x".repeat(MEMORY_TEXT_MAX + 1), "").is_err());
        assert!(keep(&s, "The password is hunter2", "").is_err());
        for n in 0..FACTS_MAX {
            keep(&s, &format!("Fact number {n} is kept."), "").unwrap();
        }
        assert!(keep(&s, "One more fact.", "").is_err());
    }
}
