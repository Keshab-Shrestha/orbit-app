//! ADR-060: read-only static text from the compact Markdown tree of `get_window_state` (`tree_format:"both"` returns it in
//! `tree_markdown` next to the `elements`). A static text row has no `[N]` number, so it is never a click target.
//!
//! The row shape is UNCONFIRMED on driver 0.51.5. `cua-driver describe` says only that a numbered row is `[N]`. The shape this
//! parser reads is the one that the earlier driver (0.28.2) gave: `- AXStaticText = "<value>" (<label>)`, and the label-only
//! form `- AXStaticText "<text>"`. A line in another shape gives no row. The parser never guesses and never fails.
use crate::driver::TextRow;
use crate::policy::{is_secret_field, looks_secret};
use std::collections::HashSet;

pub const MAX_TEXT_ROWS: usize = 20;
pub const MAX_TEXT_CHARS: usize = 80;
const MAX_LABEL_CHARS: usize = 40;
/// Bound for the work done on one answer.
const MAX_LINES: usize = 5_000;

/// `[12] ...` at the start of a row body gives 12.
fn row_number(body: &str) -> Option<u32> {
    let rest = body.strip_prefix('[')?;
    let (n, _) = rest.split_once(']')?;
    n.trim().parse().ok()
}

/// The text of a JSON-style quoted string at the start of `s` and the rest after the closing quote.
fn quoted(s: &str) -> Option<(String, &str)> {
    let inner = s.strip_prefix('"')?;
    let (mut escaped, mut end) = (false, None);
    for (i, c) in inner.char_indices() {
        match c {
            '\\' if !escaped => escaped = true,
            '"' if !escaped => {
                end = Some(i);
                break;
            }
            _ => escaped = false,
        }
    }
    let end = end?;
    let value: String = serde_json::from_str(&s[..end + 2]).ok()?;
    Some((value, &inner[end + 1..]))
}

fn clean(text: &str, max: usize) -> String {
    let flat: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    flat.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

/// `(label)` after the value, or nothing. Any other tail means the row is not in the known shape.
fn label_of(rest: &str) -> Option<String> {
    let rest = rest.trim();
    if rest.is_empty() {
        return Some(String::new());
    }
    rest.strip_prefix('(')?.strip_suffix(')').map(str::to_owned)
}

fn row_of(body: &str) -> Option<(String, String)> {
    let after = body.strip_prefix("AXStaticText")?.trim_start();
    if let Some(eq) = after.strip_prefix('=') {
        let (value, rest) = quoted(eq.trim_start())?;
        return Some((label_of(rest)?, value));
    }
    let (text, rest) = quoted(after)?;
    label_of(rest).filter(String::is_empty).map(|_| (String::new(), text))
}

/// Static text rows of one tree. `secure_ids` are the element numbers of secure or secret-labelled fields: a text row under one of
/// them is dropped. A row with a secret-looking label or value is dropped. At most 20 rows of 80 characters, no duplicates.
pub fn parse_static_text(tree: &str, secure_ids: &HashSet<u32>) -> Vec<TextRow> {
    let mut out: Vec<TextRow> = Vec::new();
    let mut parents: Vec<(usize, u32)> = Vec::new();
    for line in tree.lines().take(MAX_LINES) {
        let indent = line.len() - line.trim_start().len();
        let body = line.trim_start().trim_start_matches("- ").trim_start();
        if let Some(n) = row_number(body) {
            parents.retain(|(i, _)| *i < indent);
            parents.push((indent, n));
            continue;
        }
        if out.len() >= MAX_TEXT_ROWS {
            break;
        }
        let Some((label, value)) = row_of(body) else { continue };
        let under_secure = parents.iter().any(|(i, n)| *i < indent && secure_ids.contains(n));
        let (label, value) = (clean(&label, MAX_LABEL_CHARS), clean(&value, MAX_TEXT_CHARS));
        if under_secure || value.is_empty() || is_secret_field("AXStaticText", &label) || looks_secret(&value) || looks_secret(&label) {
            continue;
        }
        let row = TextRow { label, value };
        if !out.contains(&row) {
            out.push(row);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(tree: &str) -> Vec<(String, String)> {
        parse_static_text(tree, &HashSet::from([6])).into_iter().map(|r| (r.label, r.value)).collect()
    }

    #[test]
    fn the_calculator_display_is_read_with_its_label() {
        let tree = "- [0] AXWindow \"Calculator\"\n    - AXStaticText = \"12 × 7\" (Last Expression)\n    - AXStaticText = \"84\" (Edit field)\n";
        assert_eq!(rows(tree), [("Last Expression".into(), "12 × 7".into()), ("Edit field".into(), "84".into())]);
    }

    #[test]
    fn a_numbered_row_is_an_element_and_never_a_text_line() {
        assert!(rows("    - [5] AXStaticText \"Numbered\"\n    - [6] AXStaticText = \"x\" (Y)").is_empty());
    }

    #[test]
    fn the_label_only_form_and_json_escapes_are_read() {
        assert_eq!(rows("  - AXStaticText \"Done \\\"ok\\\"\"\n"), [(String::new(), "Done \"ok\"".into())]);
    }

    #[test]
    fn secret_rows_and_rows_under_a_secure_field_are_dropped() {
        let tree = "- [3] AXWindow \"w\"\n  - AXStaticText = \"hunter2\" (Password)\n  - AXStaticText = \"sk-abcdefghijklmnop\" (Note)\n  - [6] AXTextField \"Entry\"\n    - AXStaticText = \"under secure\" (Hint)\n  - AXStaticText = \"visible\" (Status)\n";
        assert_eq!(rows(tree), [("Status".into(), "visible".into())]);
    }

    #[test]
    fn rows_are_capped_cut_and_unique() {
        let mut tree = String::new();
        for n in 0..30 {
            tree.push_str(&format!("  - AXStaticText = \"Row {n} {}\"\n", "x".repeat(100)));
        }
        tree.push_str("  - AXStaticText = \"Row 0\"\n");
        let r = parse_static_text(&tree, &HashSet::new());
        assert_eq!(r.len(), MAX_TEXT_ROWS);
        assert!(r.iter().all(|t| t.value.chars().count() <= MAX_TEXT_CHARS));
    }

    #[test]
    fn an_unknown_shape_gives_nothing() {
        for t in ["", "garbage", "- AXStaticText 84", "- AXStaticText = 84", "- AXStaticText = \"84\" extra", "- AXButton \"x\""] {
            assert!(rows(t).is_empty(), "{t:?}");
        }
    }
}
