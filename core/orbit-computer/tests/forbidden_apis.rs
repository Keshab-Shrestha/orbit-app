//! This crate must hold no code that can post input to the Mac. This test reads every file of the crate (except this one)
//! and fails if a name of a forbidden input or capture API appears.
use std::path::{Path, PathBuf};

const FORBIDDEN: &[&str] = &["CGEvent", "CGEventPost", "AXUIElement", "ScreenCaptureKit", "IOHID", "enigo", "rdev"];

fn files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).expect("read_dir") {
        let path = entry.expect("entry").path();
        if path.is_dir() {
            if path.file_name().is_some_and(|n| n == "target") {
                continue;
            }
            files(&path, out);
        } else {
            out.push(path);
        }
    }
}

#[test]
fn no_forbidden_input_api_name_appears_in_the_crate() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let this = root.join("tests").join("forbidden_apis.rs");
    let mut all = Vec::new();
    files(root, &mut all);
    assert!(all.iter().any(|p| p.ends_with("src/policy.rs")), "the scan sees the sources");
    let mut hits = Vec::new();
    for path in all.into_iter().filter(|p| *p != this) {
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        for word in FORBIDDEN {
            if text.contains(word) {
                hits.push(format!("{} holds `{word}`", path.display()));
            }
        }
    }
    assert!(hits.is_empty(), "forbidden API names: {hits:?}");
}
