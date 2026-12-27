//! Parsing of one `get_window_state` answer (driver 0.51.5): the elements and tokens, the focus, the window title, the path hints, the window
//! pick of `list_windows` and the static text rows (ADR-060). Pure functions on JSON. A shape that does not parse gives `None` or an empty value.
use crate::cua_args::{WindowCtx, valid_token};
use crate::cua_text::parse_static_text;
use crate::driver::{Element, Frame, OtherWindow, TextRow};
use crate::action::MAX_ELEMENT;
use crate::policy::is_secret_field;
use serde_json::Value;
use std::collections::HashSet;

pub(crate) const MAX_ELEMENTS: usize = 250;
pub(crate) const MAX_TEXT: usize = 200;
/// The longest element value that Orbit keeps for the read-back compare. A longer value stays unverifiable.
pub(crate) const MAX_VALUE: usize = 4096;
/// A window this high or lower is a menu-bar strip, not something to read.
const MIN_WINDOW_HEIGHT: f64 = 40.0;

/// What one `get_window_state` answer gives besides the tokens.
pub(crate) struct Fresh {
    pub(crate) complete: bool,
    pub(crate) pid: u32,
    pub(crate) window_id: u32,
    pub(crate) elements: Vec<Element>,
    pub(crate) focused: Option<u32>,
    pub(crate) title: String,
    pub(crate) paths: Vec<String>,
    pub(crate) texts: Vec<TextRow>,
    pub(crate) frames: std::collections::BTreeMap<u32, Frame>,
}


/// The parts of an answer that the snapshot needs. The static text rows come from `tree_markdown` (ADR-060).
pub(crate) fn fresh_of(structured: &Value, pid: u32, window_id: u32, elements: Vec<Element>, ctx: &WindowCtx) -> Fresh {
    let (title, paths) = window_meta(structured);
    let secure: HashSet<u32> = elements.iter().filter(|e| is_secret_field(&e.role, &e.label)).map(|e| e.id).collect();
    let texts = structured.get("tree_markdown").and_then(Value::as_str).map(|t| parse_static_text(t, &secure)).unwrap_or_default();
    let complete = records(structured, &["elements"]).is_some_and(|rows| {
        let window_root = rows.first().is_some_and(|r| {
            r["role"] == "AXWindow" && r["element_index"].as_u64() == Some(0)
                && r["index"].as_u64().is_none_or(|id| id == 0)
                && r["focused"] != true && !row_is_secret(r)
        });
        rows.len() == elements.len() + usize::from(window_root)
    })
        && structured["truncation_reason"].is_null()
        && ["truncated", "is_truncated", "elements_truncated"].iter()
            .all(|field| structured[*field].is_null() || structured[*field] == false);
    Fresh { complete, pid, window_id, focused: ctx.focused, elements, title, paths, texts, frames: ctx.frames.clone() }
}

/// ADR-070: the `frame {x,y,w,h}` of an element, in points. A missing, non-finite, empty or absurd frame gives `None`: no guess.
pub(crate) fn parse_frame(v: Option<&Value>) -> Option<Frame> {
    let obj = v?.as_object()?;
    let num = |k: &str| obj.get(k).and_then(Value::as_f64).filter(|n| n.is_finite());
    let (x, y, w, h) = (num("x")?, num("y")?, num("w")?, num("h")?);
    if !(1.0..=MAX_FRAME_SIDE).contains(&w) || !(1.0..=MAX_FRAME_SIDE).contains(&h) || x.abs() > MAX_FRAME_POS || y.abs() > MAX_FRAME_POS {
        return None;
    }
    Some(Frame { x: x.round() as i32, y: y.round() as i32, w: w.round() as u32, h: h.round() as u32 })
}

const MAX_FRAME_SIDE: f64 = 20_000.0;
const MAX_FRAME_POS: f64 = 100_000.0;

pub(crate) fn records<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a Vec<Value>> {
    v.as_array().or_else(|| keys.iter().find_map(|k| v.get(*k)?.as_array()))
}

/// The on-screen layer 0 window of the process with the highest `z_index`. With none on screen, the best window that is on the
/// current Space but not on screen (a minimized or hidden document window: the driver reads it, live check of 2026-11-16).
/// A window on another Space is never picked: input there would fail.
pub(crate) fn pick_window(structured: &Value, pid: u32) -> Option<u32> {
    let mut best: Option<(i64, u32)> = None;
    let mut best_off_screen: Option<(i64, u32)> = None;
    for w in records(structured, &["windows", "records"])? {
        let same_pid = w.get("pid").and_then(Value::as_u64) == Some(u64::from(pid));
        let layer0 = w.get("layer").and_then(Value::as_i64).is_none_or(|l| l == 0);
        let visible = w.get("is_on_screen").and_then(Value::as_bool).unwrap_or(true);
        let this_space = w.get("on_current_space").and_then(Value::as_bool) == Some(true);
        // A thin strip (a menu-bar piece) is no window to read. A record with no height is kept.
        let tall = w.get("bounds").and_then(|b| b.get("height")).and_then(Value::as_f64).is_none_or(|h| h > MIN_WINDOW_HEIGHT);
        let Some(id) = w.get("window_id").and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok()).filter(|n| *n > 0) else { continue };
        if !(same_pid && layer0 && tall && (visible || this_space)) {
            continue;
        }
        let z = w.get("z_index").and_then(Value::as_i64).unwrap_or(i64::MIN);
        let slot = if visible { &mut best } else { &mut best_off_screen };
        if slot.is_none_or(|(bz, _)| z > bz) {
            *slot = Some((z, id));
        }
    }
    best.or(best_off_screen).map(|(_, id)| id)
}

/// The most other windows that a look names.
const MAX_OTHER_WINDOWS: usize = 6;
/// A window smaller than this on a side is a strip or a tooltip piece, not a popup worth naming.
const MIN_OTHER_SIDE: f64 = 40.0;

fn window_side(w: &Value, field: &str) -> Option<f64> {
    w.get("bounds").and_then(|b| b.get(field)).and_then(Value::as_f64).filter(|n| n.is_finite())
}

/// ADR-074: the other on-screen windows of the process (a popup, a permission bubble, a dialog), newest on top first. The window that
/// the look picked is left out. Only an id, a size and a layer: no title and no text.
pub(crate) fn other_windows(structured: &Value, pid: u32, picked: u32) -> Vec<OtherWindow> {
    let Some(rows) = records(structured, &["windows", "records"]) else { return Vec::new() };
    let mut found: Vec<(i64, OtherWindow)> = rows
        .iter()
        .filter(|w| w.get("pid").and_then(Value::as_u64) == Some(u64::from(pid)) && w.get("is_on_screen").and_then(Value::as_bool) == Some(true))
        .filter_map(|w| {
            let id = w.get("window_id").and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok()).filter(|n| *n > 0 && *n != picked)?;
            let (width, height) = (window_side(w, "width")?, window_side(w, "height")?);
            if width < MIN_OTHER_SIDE || height < MIN_OTHER_SIDE || width > 20_000.0 || height > 20_000.0 {
                return None;
            }
            let layer = w.get("layer").and_then(Value::as_i64).and_then(|l| i32::try_from(l).ok()).unwrap_or(0);
            let z = w.get("z_index").and_then(Value::as_i64).unwrap_or(i64::MIN);
            Some((z, OtherWindow { id, w: width.round() as u32, h: height.round() as u32, layer }))
        })
        .collect();
    found.sort_by_key(|(z, _)| std::cmp::Reverse(*z));
    found.into_iter().take(MAX_OTHER_WINDOWS).map(|(_, w)| w).collect()
}

/// ADR-074: this window id belongs to this process and is on screen. A look of a chosen window needs it.
pub(crate) fn window_listed(structured: &Value, pid: u32, window_id: u32) -> bool {
    records(structured, &["windows", "records"]).is_some_and(|rows| {
        rows.iter().any(|w| {
            w.get("pid").and_then(Value::as_u64) == Some(u64::from(pid))
                && w.get("window_id").and_then(Value::as_u64) == Some(u64::from(window_id))
                && w.get("is_on_screen").and_then(Value::as_bool) == Some(true)
        })
    })
}

pub(crate) fn short(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).filter(|s| s.chars().count() <= MAX_TEXT).map(str::to_owned)
}

/// Element number 0 is never a real element (they start at 1). It stands for a dropped row with no valid number.
pub(crate) const UNSEEN: u32 = 0;

fn row_id(row: &Value) -> Option<u32> {
    let idx = row.get("element_index").or_else(|| row.get("index")).and_then(Value::as_u64);
    idx.and_then(|n| u32::try_from(n).ok()).filter(|n| (1..=MAX_ELEMENT).contains(n))
}

/// A row that is a secret input by its full role and label, before any length limit.
fn row_is_secret(row: &Value) -> bool {
    let text = |k: &str| row.get(k).and_then(Value::as_str).unwrap_or_default();
    let role = if text("subrole") == "AXSecureTextField" { "AXSecureTextField" } else { text("role") };
    crate::policy::is_secret_input(role, text("label"))
}

/// Elements, tokens and the focused element of one `get_window_state` answer. An element with an over-long role or
/// label is dropped: Orbit never shows the policy a cut-off label.
/// Fail closed: `focused` may name a row that was dropped (past `MAX_ELEMENTS`, an over-long label, a bad number). It is then
/// not in `elements`, and a key or a type with no element counts as going to a secret field. With no focus named, a dropped
/// secret input is named as the focus for the same reason: ADR-060 cannot see it among the kept elements.
pub(crate) fn parse_snapshot(structured: &Value, pid: u32, window_id: u32) -> Option<(Vec<Element>, WindowCtx)> {
    let rows = records(structured, &["elements"])?;
    let snapshot_id = structured.get("snapshot_id").and_then(Value::as_str).unwrap_or_default().to_owned();
    let mut ctx = WindowCtx { pid, window_id, snapshot_id: snapshot_id.clone(), ..WindowCtx::default() };
    let mut elements = Vec::new();
    for row in rows.iter().take(MAX_ELEMENTS) {
        let Some(id) = row_id(row) else { continue };
        let label = match row.get("label") {
            None | Some(Value::Null) => Some(String::new()),
            other => short(other),
        };
        // The driver marks a password field with the subrole only. The policy reads the role, so the subrole wins here.
        let role = if row.get("subrole").and_then(Value::as_str) == Some("AXSecureTextField") {
            Some("AXSecureTextField".to_owned())
        } else {
            short(row.get("role"))
        };
        let (Some(role), Some(label)) = (role, label) else { continue };
        if let Some(t) = row.get("element_token").and_then(Value::as_str)
            && valid_token(t, id)
            && (snapshot_id.is_empty() || t.starts_with(&format!("{snapshot_id}:")))
        {
            ctx.tokens.insert(id, t.to_owned());
        }
        let value = row.get("value").and_then(Value::as_str).filter(|v| v.chars().count() <= MAX_VALUE);
        if let Some(v) = value.filter(|_| !is_secret_field(&role, &label)) {
            ctx.values.insert(id, v.to_owned());
        }
        if let Some(frame) = parse_frame(row.get("frame")) {
            ctx.frames.insert(id, frame);
        }
        elements.push(Element { id, role, label });
    }
    let named = ["focused_element_index", "focused_index"].iter().find_map(|k| structured.get(*k)?.as_u64());
    // Every row is read for the focus flag, not only the kept ones.
    let flagged = rows.iter().rev().find(|r| r.get("focused").and_then(Value::as_bool) == Some(true)).map(|r| row_id(r).unwrap_or(UNSEEN));
    let kept = |r: &Value| row_id(r).is_some_and(|id| elements.iter().any(|e| e.id == id));
    let hidden_secret = || rows.iter().find(|r| !kept(r) && row_is_secret(r)).map(|r| row_id(r).unwrap_or(UNSEEN));
    ctx.focused = named.map(|n| u32::try_from(n).unwrap_or(UNSEEN)).or(flagged).or_else(hidden_secret);
    ctx.elements = elements.clone();
    Some((elements, ctx))
}

pub(crate) const PATH_KEYS: &[&str] = &["document", "url", "path", "AXDocument", "AXURL"];
pub(crate) const MAX_PATHS: usize = 8;

/// The window title and the path hints of one `get_window_state` answer (ADR-055). `window_title` is confirmed (seen in a real
/// 0.51.5 answer) and is read first. The fallback `title` and the path keys in `PATH_KEYS` are UNCONFIRMED: no real answer has shown them.
/// A hint is a document or address attribute on the window or on an element, and the value of the focused element when it is
/// a path. A shape that is missing gives an empty title and no path: the root guard then has nothing to match.
pub(crate) fn window_meta(structured: &Value) -> (String, Vec<String>) {
    let title = ["window_title", "title"].iter().find_map(|k| short(structured.get(*k))).unwrap_or_default();
    let mut paths: Vec<String> = PATH_KEYS.iter().filter_map(|k| short(structured.get(*k))).collect();
    for row in records(structured, &["elements"]).into_iter().flatten().take(MAX_ELEMENTS) {
        paths.extend(PATH_KEYS.iter().filter_map(|k| short(row.get(*k))));
        if row.get("focused").and_then(Value::as_bool) == Some(true)
            && let Some(v) = short(row.get("value")).filter(|v| v.starts_with(['/', '~']) || v.starts_with("file://"))
        {
            paths.push(v);
        }
    }
    paths.truncate(MAX_PATHS);
    (title, paths)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_complete_windows_allow_shortcuts() {
        let complete = |data: Value| {
            let (elements, ctx) = parse_snapshot(&data, 1, 2).unwrap();
            fresh_of(&data, 1, 2, elements, &ctx).complete
        };
        let row = json!({"element_index":1,"label":"OK","role":"AXButton"});
        assert!(complete(json!({"elements":[row]})));
        let root = json!({"element_index":0,"role":"AXWindow","label":"Practice"});
        assert!(complete(json!({"elements":[root,row]})));
        assert!(!complete(json!({"elements":[root,row,{}]})));
        assert!(!complete(json!({"elements":[root,root,row]})));
        assert!(!complete(json!({"elements":[root,row],"truncated":true})));
        assert!(!complete(json!({"elements":[{"element_index":0,"role":"AXButton"},row]})));
        assert!(!complete(json!({"elements":[row,{}]})));
        assert!(!complete(json!({"elements":[row],"truncation_reason":"node_budget"})));
        assert!(!complete(json!({"elements":[row],"truncated":true})));
        assert!(!complete(json!({"elements":vec![row; MAX_ELEMENTS + 1]})));
    }

    /// The shape of a real `get_window_state` answer (driver 0.51.5): the password field has the marker in `subrole`.
    fn real_shape() -> Value {
        json!({
            "snapshot_id": "s00000001",
            "elements": [
                {"element_index": 4, "element_token": "s00000001:4", "role": "AXButton", "label": "Press me"},
                {"element_index": 5, "element_token": "s00000001:5", "role": "AXTextField", "label": "Test field"},
                {"element_index": 6, "element_token": "s00000001:6", "role": "AXTextField", "subrole": "AXSecureTextField", "label": "Entry"}
            ]
        })
    }

    #[test]
    fn a_password_field_is_read_as_secure_even_with_a_neutral_label() {
        let (elements, _) = parse_snapshot(&real_shape(), 1, 2).expect("snapshot");
        assert_eq!(elements.iter().find(|e| e.id == 5).unwrap().role, "AXTextField");
        assert_eq!(elements.iter().find(|e| e.id == 6).unwrap().role, "AXSecureTextField");
    }

    #[test]
    fn the_title_and_path_hints_are_read() {
        let v = json!({"window_title": "System", "document": "file:///System/Library", "elements": [
            {"element_index": 1, "role": "AXTextField", "label": "Go", "focused": true, "value": "/usr/bin"},
            {"element_index": 2, "role": "AXTextField", "label": "Name", "value": "/not/focused"}]});
        let (title, paths) = window_meta(&v);
        assert_eq!(title, "System");
        assert_eq!(paths, ["file:///System/Library", "/usr/bin"]);
        assert_eq!(window_meta(&json!({"elements": []})), (String::new(), vec![]));
    }


    #[test]
    fn other_windows_of_the_process_are_named_by_id_size_and_layer_only() {
        // ADR-074
        let listed = json!({"windows": [
            {"pid": 7, "window_id": 10, "layer": 0, "is_on_screen": true, "z_index": 0, "bounds": {"width": 1400.0, "height": 900.0}},
            {"pid": 7, "window_id": 11, "layer": 3, "is_on_screen": true, "z_index": 5, "bounds": {"width": 320.4, "height": 180.0}},
            {"pid": 7, "window_id": 12, "layer": 0, "is_on_screen": true, "z_index": 2, "bounds": {"width": 600.0, "height": 400.0}},
            {"pid": 7, "window_id": 13, "layer": 103, "is_on_screen": true, "z_index": 9, "bounds": {"width": 400.0, "height": 20.0}},
            {"pid": 7, "window_id": 14, "layer": 0, "is_on_screen": false, "z_index": 3, "bounds": {"width": 600.0, "height": 400.0}},
            {"pid": 8, "window_id": 15, "layer": 0, "is_on_screen": true, "z_index": 4, "bounds": {"width": 600.0, "height": 400.0}},
            {"pid": 7, "window_id": 16, "layer": 0, "is_on_screen": true, "z_index": 1}]});
        let others = other_windows(&listed, 7, 10);
        assert_eq!(others, vec![OtherWindow { id: 11, w: 320, h: 180, layer: 3 }, OtherWindow { id: 12, w: 600, h: 400, layer: 0 }], "newest on top first; a strip, an off-screen window, another process and a window with no size are left out");
        assert!(window_listed(&listed, 7, 11));
        assert!(!window_listed(&listed, 7, 14), "off screen");
        assert!(!window_listed(&listed, 8, 11), "another process");
        assert!(!window_listed(&listed, 7, 99));
        let many: Vec<Value> = (20..40).map(|i| json!({"pid": 7, "window_id": i, "layer": 0, "is_on_screen": true, "z_index": i, "bounds": {"width": 100.0, "height": 100.0}})).collect();
        assert_eq!(other_windows(&json!({"windows": many}), 7, 1).len(), 6, "at most six");
    }

    #[test]
    fn only_a_valid_element_frame_is_kept_for_the_pointer() {
        // ADR-070: a missing, empty, non-finite or absurd frame gives no pointer place. Orbit never guesses.
        let v = json!({"elements": [
            {"element_index": 1, "role": "AXButton", "label": "A", "frame": {"x": 100.4, "y": 200.6, "w": 40.2, "h": 20.0}},
            {"element_index": 2, "role": "AXButton", "label": "B", "frame": {"x": -1440.0, "y": 10.0, "w": 80.0, "h": 30.0}},
            {"element_index": 3, "role": "AXButton", "label": "C"},
            {"element_index": 4, "role": "AXButton", "label": "D", "frame": {"x": 1.0, "y": 1.0, "w": 0.0, "h": 5.0}},
            {"element_index": 5, "role": "AXButton", "label": "E", "frame": {"x": 1.0, "y": 1.0, "w": 5.0}},
            {"element_index": 6, "role": "AXButton", "label": "F", "frame": {"x": 1e9, "y": 1.0, "w": 5.0, "h": 5.0}},
            {"element_index": 7, "role": "AXButton", "label": "G", "frame": "100,100"}]});
        let (_, ctx) = parse_snapshot(&v, 1, 2).expect("snapshot");
        assert_eq!(ctx.frames.get(&1), Some(&Frame { x: 100, y: 201, w: 40, h: 20 }));
        assert_eq!(ctx.frames.get(&2), Some(&Frame { x: -1440, y: 10, w: 80, h: 30 }), "a display left of the primary has a negative x");
        assert_eq!(ctx.frames.len(), 2);
        assert_eq!(Frame { x: -1440, y: 10, w: 80, h: 30 }.centre(), (-1400.0, 25.0));
    }

    #[test]
    fn a_secure_or_secret_field_keeps_no_value_for_the_read_back() {
        let v = json!({"snapshot_id": "s00000001", "elements": [
            {"element_index": 1, "element_token": "s00000001:1", "role": "AXTextField", "label": "Name", "value": "ok"},
            {"element_index": 2, "element_token": "s00000001:2", "role": "AXTextField", "subrole": "AXSecureTextField", "label": "Entry", "value": "pw"},
            {"element_index": 3, "element_token": "s00000001:3", "role": "AXTextField", "label": "API key", "value": "k"}]});
        let (_, ctx) = parse_snapshot(&v, 1, 2).expect("snapshot");
        assert_eq!(ctx.values.len(), 1);
        assert_eq!(ctx.values.get(&1).map(String::as_str), Some("ok"));
    }

    fn rows(n: u32) -> Vec<Value> {
        (1..=n).map(|i| json!({"element_index": i, "role": "AXButton", "label": format!("B{i}")})).collect()
    }

    #[test]
    fn a_focused_password_field_past_the_kept_rows_stays_the_focus() {
        // Fail closed: row 300 is cut off by MAX_ELEMENTS, but the focus still names it, outside `elements`.
        let mut all = rows(299);
        all.push(json!({"element_index": 300, "role": "AXTextField", "subrole": "AXSecureTextField", "label": "Password", "focused": true}));
        let (elements, ctx) = parse_snapshot(&json!({ "elements": all }), 1, 2).expect("snapshot");
        assert_eq!(elements.len(), MAX_ELEMENTS);
        assert_eq!(ctx.focused, Some(300));
        assert!(!elements.iter().any(|e| e.id == 300));
        let named = json!({"focused_element_index": 300, "elements": rows(300)});
        assert_eq!(parse_snapshot(&named, 1, 2).unwrap().1.focused, Some(300));
    }

    #[test]
    fn a_focused_field_dropped_for_a_long_label_stays_the_focus() {
        let v = json!({"elements": [
            {"element_index": 1, "role": "AXButton", "label": "OK"},
            {"element_index": 2, "role": "AXSecureTextField", "label": "x".repeat(MAX_TEXT + 1), "focused": true}]});
        let (elements, ctx) = parse_snapshot(&v, 1, 2).expect("snapshot");
        assert_eq!(elements.len(), 1);
        assert_eq!(ctx.focused, Some(2));
    }

    #[test]
    fn with_no_focus_named_a_dropped_secret_field_is_taken_as_the_focus() {
        // ADR-060 checks only kept elements. A secret field cut off the list may hold the focus unseen.
        let mut all = rows(299);
        all.push(json!({"element_index": 300, "role": "AXSecureTextField", "label": "Pass"}));
        assert_eq!(parse_snapshot(&json!({ "elements": all }), 1, 2).unwrap().1.focused, Some(300));
        assert_eq!(parse_snapshot(&json!({"elements": rows(300)}), 1, 2).unwrap().1.focused, None, "no secret field: ADR-060 as before");
    }

    #[test]
    fn a_kept_focused_text_field_is_the_focus_as_before() {
        let v = json!({"elements": [
            {"element_index": 1, "role": "AXButton", "label": "OK"},
            {"element_index": 2, "role": "AXTextField", "label": "Name", "focused": true}]});
        let (elements, ctx) = parse_snapshot(&v, 1, 2).expect("snapshot");
        assert_eq!(elements.len(), 2);
        assert_eq!(ctx.focused, Some(2));
    }

    #[test]
    fn a_window_that_is_not_on_screen_is_not_picked() {
        let listed = json!({"windows": [{"pid": 7, "window_id": 9, "layer": 0, "is_on_screen": false, "z_index": 0}]});
        assert_eq!(pick_window(&listed, 7), None);
        let shown = json!({"windows": [{"pid": 7, "window_id": 9, "layer": 0, "is_on_screen": true, "z_index": 0}]});
        assert_eq!(pick_window(&shown, 7), Some(9));
    }

    #[test]
    fn an_off_screen_window_of_this_space_is_the_last_choice() {
        let hidden = json!({"windows": [{"pid": 7, "window_id": 5, "layer": 0, "is_on_screen": false, "on_current_space": true, "z_index": 0, "bounds": {"height": 505.0}}]});
        assert_eq!(pick_window(&hidden, 7), Some(5), "a minimized document window is still read");
        let other_space = json!({"windows": [{"pid": 7, "window_id": 5, "layer": 0, "is_on_screen": false, "on_current_space": false, "z_index": 0}]});
        assert_eq!(pick_window(&other_space, 7), None, "a window of another Space is never picked");
        let both = json!({"windows": [
            {"pid": 7, "window_id": 5, "layer": 0, "is_on_screen": false, "on_current_space": true, "z_index": 9},
            {"pid": 7, "window_id": 6, "layer": 0, "is_on_screen": true, "z_index": 1}]});
        assert_eq!(pick_window(&both, 7), Some(6), "a window on screen wins over a hidden one");
    }

    #[test]
    fn a_thin_menu_bar_strip_is_not_a_window() {
        let strip = json!({"windows": [{"pid": 7, "window_id": 3, "layer": 0, "is_on_screen": true, "bounds": {"height": 30.0}}]});
        assert_eq!(pick_window(&strip, 7), None);
        let both = json!({"windows": [
            {"pid": 7, "window_id": 3, "layer": 0, "is_on_screen": true, "z_index": 9, "bounds": {"height": 30.0}},
            {"pid": 7, "window_id": 4, "layer": 0, "is_on_screen": true, "z_index": 1, "bounds": {"height": 400.0}}]});
        assert_eq!(pick_window(&both, 7), Some(4), "the tall window wins over a higher strip");
    }
}
