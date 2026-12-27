//! Stage 5 (ADR-053): the only way to build the arguments of a driver call. Orbit builds each call from a validated
//! [`Action`] and the current snapshot. Model JSON never passes through. Every field name comes from the driver schema
//! (`cua-driver describe <tool>`, version 0.51.5).
use crate::action::Action;
use crate::cua_allow::is_model_tool;
use crate::driver::Element;
use crate::policy::Chord;
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// The 9 tools that the owner approved. A name outside this enum cannot be called.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tool {
    GetWindowState,
    ListWindows,
    Click,
    TypeText,
    PressKey,
    Scroll,
    SetValue,
    MoveCursor,
    LaunchApp,
}

impl Tool {
    pub fn name(self) -> &'static str {
        match self {
            Self::GetWindowState => "get_window_state",
            Self::ListWindows => "list_windows",
            Self::Click => "click",
            Self::TypeText => "type_text",
            Self::PressKey => "press_key",
            Self::Scroll => "scroll",
            Self::SetValue => "set_value",
            Self::MoveCursor => "move_cursor",
            Self::LaunchApp => "launch_app",
        }
    }

    /// Runtime check for a name that comes from outside. Anything not on the allowlist is `None`.
    pub fn from_name(name: &str) -> Option<Tool> {
        if !is_model_tool(name) {
            return None;
        }
        [
            Self::GetWindowState,
            Self::ListWindows,
            Self::Click,
            Self::TypeText,
            Self::PressKey,
            Self::Scroll,
            Self::SetValue,
            Self::MoveCursor,
            Self::LaunchApp,
        ]
        .into_iter()
        .find(|t| t.name() == name)
    }
}

/// One driver call. The fields are crate-private: only this module and the driver build one.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolCall {
    pub(crate) tool: Tool,
    pub(crate) args: Value,
}

impl ToolCall {
    pub fn tool(&self) -> Tool {
        self.tool
    }
    pub fn args(&self) -> &Value {
        &self.args
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BuildError {
    /// The snapshot has no valid token for this element number.
    NoToken(u32),
    /// The action needs the focused element and the snapshot does not name one.
    FocusUnknown,
    /// The action has no call that needs a snapshot (`look`, and `open`, which uses [`launch_call`]).
    Unsupported,
    /// The key or the modifier is not in the driver key list.
    BadKey(String),
}

impl std::fmt::Display for BuildError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoToken(id) => write!(f, "the snapshot has no element token for element {id}"),
            Self::FocusUnknown => write!(f, "the snapshot does not name the focused element"),
            Self::Unsupported => write!(f, "this action has no driver tool"),
            Self::BadKey(k) => write!(f, "key `{k}` is not in the driver key list"),
        }
    }
}

impl std::error::Error for BuildError {}

/// What the last look knows about the target window. Tokens belong to one snapshot only.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WindowCtx {
    pub pid: u32,
    pub window_id: u32,
    pub snapshot_id: String,
    /// Element number to driver token, for tokens that passed [`valid_token`].
    pub tokens: BTreeMap<u32, String>,
    /// May name a dropped row with no token (see `parse_snapshot`). A call then goes by pid, and the policy refuses a key or a type to it.
    pub focused: Option<u32>,
    /// The element list of the snapshot, for the read-back that checks the list did not move.
    pub elements: Vec<Element>,
    /// The `value` text of rows that may be read back (never a secure or secret-labelled field), for the read-back compare.
    pub values: BTreeMap<u32, String>,
    /// ADR-070: the screen place of each element that came with a valid `frame`. Only the pointer reads it.
    pub frames: BTreeMap<u32, crate::driver::Frame>,
}

/// `s` + 8 hex digits + `:` + the row number, and the row number must equal the element number.
pub fn valid_token(token: &str, row: u32) -> bool {
    let Some((snap, n)) = token.split_once(':') else { return false };
    snap.len() == 9
        && snap.starts_with('s')
        && snap[1..].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && n.parse::<u32>() == Ok(row)
}

impl WindowCtx {
    fn token(&self, id: u32) -> Result<&str, BuildError> {
        self.tokens.get(&id).map(String::as_str).ok_or(BuildError::NoToken(id))
    }

    fn focused_token(&self) -> Result<&str, BuildError> {
        self.token(self.focused.ok_or(BuildError::FocusUnknown)?)
    }
}

/// `list_windows` for one process.
pub fn list_windows_call(pid: u32) -> ToolCall {
    ToolCall { tool: Tool::ListWindows, args: json!({ "pid": pid }) }
}

/// ADR-059: `launch_app` with the bundle id or the name only. The driver starts the app in the background.
pub fn launch_call(app: crate::cua_launch::AppRef<'_>) -> ToolCall {
    let (field, value) = app.arg();
    ToolCall { tool: Tool::LaunchApp, args: json!({ field: value }) }
}

/// ADR-067: Finder that runs with no window. `launch_app` with a folder in `urls` opens a backgrounded Finder window there
/// (`cua-driver describe launch_app`, 0.51.5). Orbit builds the folder itself and it is never model text: only the owner's home
/// folder under `/Users`. Anything else gives no call.
pub fn finder_window_call(home: &str) -> Option<ToolCall> {
    let ok = home.starts_with("/Users/") && !home.contains("..") && !home.bytes().any(|b| b < 0x20);
    ok.then(|| ToolCall { tool: Tool::LaunchApp, args: json!({ "bundle_id": FINDER_BUNDLE, "urls": [home] }) })
}

/// The bundle id of Finder.
pub const FINDER_BUNDLE: &str = "com.apple.finder";

/// Walk limits of one look. The driver default (250 nodes, depth 25, 1 s) cut the tree of a real browser window
/// (`truncation_reason: node_budget`) and hid controls. A real Brave window read complete with these limits in 30 ms.
pub const LOOK_MAX_ELEMENTS: u32 = 2000;
pub const LOOK_MAX_DEPTH: u32 = 60;
pub const LOOK_TIMEOUT_MS: u32 = 5000;

/// A look. The structured tree has the element tokens. No screenshot: Orbit does not use pixels in this stage.
pub fn look_call(pid: u32, window_id: u32) -> ToolCall {
    ToolCall {
        tool: Tool::GetWindowState,
        args: json!({
            "pid": pid, "window_id": window_id, "tree_format": "both", "include_screenshot": false,
            "max_elements": LOOK_MAX_ELEMENTS, "max_depth": LOOK_MAX_DEPTH, "timeout_ms": LOOK_TIMEOUT_MS,
        }),
    }
}

const NAMED_KEYS: [&str; 14] =
    ["return", "tab", "escape", "up", "down", "left", "right", "space", "delete", "home", "end", "pageup", "pagedown", "enter"];

fn key_name(k: &str) -> Result<String, BuildError> {
    let single = k.chars().count() == 1 && k.chars().all(|c| c.is_ascii_alphanumeric());
    let fkey = k.strip_prefix('f').and_then(|n| n.parse::<u8>().ok()).is_some_and(|n| (1..=12).contains(&n));
    if single || fkey || NAMED_KEYS.contains(&k) { Ok(k.to_string()) } else { Err(BuildError::BadKey(k.chars().take(16).collect())) }
}

fn modifier_name(m: &str) -> Result<&'static str, BuildError> {
    match m {
        "cmd" => Ok("cmd"),
        "ctrl" => Ok("ctrl"),
        "option" => Ok("option"),
        "shift" => Ok("shift"),
        other => Err(BuildError::BadKey(other.chars().take(16).collect())),
    }
}

/// The call for one input action. `Look` is built by [`look_call`] and `Open` by [`launch_call`].
pub fn call_for_action(action: &Action, ctx: &WindowCtx) -> Result<ToolCall, BuildError> {
    let base = |mut v: Value| {
        v["pid"] = ctx.pid.into();
        v["window_id"] = ctx.window_id.into();
        v
    };
    Ok(match action {
        Action::Click { element } => ToolCall { tool: Tool::Click, args: base(json!({ "element_token": ctx.token(*element)? })) },
        Action::Type { element, text } => {
            let mut args = base(json!({ "text": text }));
            // ADR-060: with no named element and no focused token, the call goes by pid and the driver types into the focused
            // element of the window (`type_text` documents this). The policy has already refused a window with a secret field.
            match element {
                Some(id) => args["element_token"] = ctx.token(*id)?.into(),
                None => {
                    if let Ok(t) = ctx.focused_token() {
                        args["element_token"] = t.into();
                    }
                }
            }
            ToolCall { tool: Tool::TypeText, args }
        }
        Action::SetValue { element, value } => {
            ToolCall { tool: Tool::SetValue, args: base(json!({ "value": value, "element_token": ctx.token(*element)? })) }
        }
        Action::Key { keys } => {
            let chord = Chord::parse(keys);
            let [key] = chord.keys.as_slice() else { return Err(BuildError::BadKey(format!("{} keys", chord.keys.len()))) };
            let modifiers = chord.mods.iter().map(|m| modifier_name(m)).collect::<Result<Vec<_>, _>>()?;
            // The key goes to the focused element. With a known focused token the call names it (the driver focuses it first). With
            // none, the call goes by pid and the driver uses the focused element of the window (ADR-060, `press_key` documents it).
            let mut args = base(json!({ "key": key_name(key)?, "modifiers": modifiers }));
            if let Ok(focus) = ctx.focused_token() {
                args["element_token"] = focus.into();
            }
            ToolCall { tool: Tool::PressKey, args }
        }
        Action::Scroll { element, dy } => {
            let token = match element {
                Some(id) => ctx.token(*id)?,
                None => ctx.focused_token()?,
            };
            let direction = if *dy > 0 { "down" } else { "up" };
            ToolCall {
                tool: Tool::Scroll,
                args: base(json!({ "direction": direction, "amount": dy.unsigned_abs(), "by": "line", "element_token": token })),
            }
        }
        Action::Look { .. } | Action::Open { .. } | Action::Point { .. } => return Err(BuildError::Unsupported),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx() -> WindowCtx {
        WindowCtx {
            pid: 42,
            window_id: 7,
            snapshot_id: "s0000002a".into(),
            tokens: BTreeMap::from([(1, "s0000002a:1".into()), (2, "s0000002a:2".into())]),
            focused: Some(2),
            ..WindowCtx::default()
        }
    }

    #[test]
    fn tool_names_come_only_from_the_allowlist() {
        for n in crate::cua_allow::ALLOWED_TOOLS {
            assert_eq!(Tool::from_name(n).unwrap().name(), n);
        }
        for n in ["kill_app", "run_script", "hotkey", "check_permissions", "", "Click"] {
            assert_eq!(Tool::from_name(n), None, "{n}");
        }
    }

    #[test]
    fn click_has_exact_arguments() {
        let c = call_for_action(&Action::Click { element: 1 }, &ctx()).unwrap();
        assert_eq!(c.tool(), Tool::Click);
        assert_eq!(c.args(), &json!({ "element_token": "s0000002a:1", "pid": 42, "window_id": 7 }));
    }

    #[test]
    fn type_uses_the_named_or_the_focused_element() {
        let named = call_for_action(&Action::Type { element: Some(1), text: "hi".into() }, &ctx()).unwrap();
        assert_eq!(named.args(), &json!({ "text": "hi", "element_token": "s0000002a:1", "pid": 42, "window_id": 7 }));
        let focused = call_for_action(&Action::Type { element: None, text: "hi".into() }, &ctx()).unwrap();
        assert_eq!(focused.args()["element_token"], "s0000002a:2");
        // ADR-060: no focused token means a call by pid, with no element token.
        let none = WindowCtx { focused: None, ..ctx() };
        let by_pid = call_for_action(&Action::Type { element: None, text: "x".into() }, &none).unwrap();
        assert_eq!(by_pid.args(), &json!({ "text": "x", "pid": 42, "window_id": 7 }));
        let key = call_for_action(&Action::Key { keys: vec!["return".into()] }, &none).unwrap();
        assert_eq!(key.args(), &json!({ "key": "return", "modifiers": [], "pid": 42, "window_id": 7 }));
        assert_eq!(call_for_action(&Action::Scroll { element: None, dy: 2 }, &none), Err(BuildError::FocusUnknown));
    }

    #[test]
    fn key_scroll_and_set_value_have_exact_arguments() {
        let k = call_for_action(&Action::Key { keys: vec!["cmd".into(), "a".into()] }, &ctx()).unwrap();
        assert_eq!(k.args(), &json!({ "key": "a", "modifiers": ["cmd"], "element_token": "s0000002a:2", "pid": 42, "window_id": 7 }));
        let s = call_for_action(&Action::Scroll { element: Some(1), dy: -3 }, &ctx()).unwrap();
        assert_eq!(s.args(), &json!({ "direction": "up", "amount": 3, "by": "line", "element_token": "s0000002a:1", "pid": 42, "window_id": 7 }));
        let v = call_for_action(&Action::SetValue { element: 1, value: "v".into() }, &ctx()).unwrap();
        assert_eq!(v.args(), &json!({ "value": "v", "element_token": "s0000002a:1", "pid": 42, "window_id": 7 }));
    }

    #[test]
    fn a_missing_token_a_bad_key_and_open_are_refused_before_any_call() {
        assert_eq!(call_for_action(&Action::Click { element: 9 }, &ctx()), Err(BuildError::NoToken(9)));
        assert!(matches!(call_for_action(&Action::Key { keys: vec!["fn".into(), "a".into()] }, &ctx()), Err(BuildError::BadKey(_))));
        assert!(matches!(call_for_action(&Action::Key { keys: vec!["a".into(), "b".into()] }, &ctx()), Err(BuildError::BadKey(_))));
        assert!(matches!(call_for_action(&Action::Key { keys: vec!["⌘".into()] }, &ctx()), Err(BuildError::BadKey(_))));
        assert_eq!(call_for_action(&Action::Open { app: "x".into() }, &ctx()), Err(BuildError::Unsupported));
    }

    #[test]
    fn launch_sends_the_bundle_id_or_the_name_and_nothing_else() {
        use crate::cua_launch::AppRef;
        assert_eq!(launch_call(AppRef::BundleId("com.apple.finder")).args(), &json!({ "bundle_id": "com.apple.finder" }));
        assert_eq!(launch_call(AppRef::Name("Brave Browser")).args(), &json!({ "name": "Brave Browser" }));
        assert_eq!(launch_call(AppRef::Name("x")).tool().name(), "launch_app");
    }

    #[test]
    fn the_key_tokens_of_the_owner_scenarios_build() {
        let k = |keys: &[&str]| call_for_action(&Action::Key { keys: keys.iter().map(|s| (*s).to_owned()).collect() }, &ctx()).unwrap();
        assert_eq!(k(&["cmd", "shift", "l"]).args()["modifiers"], json!(["cmd", "shift"]));
        assert_eq!(k(&["cmd+shift+L"]).args()["key"], "l");
        assert_eq!(k(&["cmd", "L"]).args()["key"], "l");
        assert_eq!(k(&["return"]).args()["key"], "return");
        assert_eq!(k(&["Return"]).args()["key"], "return");
    }

    #[test]
    fn the_look_and_list_calls_are_fixed() {
        assert_eq!(list_windows_call(5).args(), &json!({ "pid": 5 }));
        assert_eq!(
            look_call(5, 9).args(),
            &json!({ "pid": 5, "window_id": 9, "tree_format": "both", "include_screenshot": false, "max_elements": 2000, "max_depth": 60, "timeout_ms": 5000 })
        );
    }

    #[test]
    fn the_finder_window_call_takes_only_a_home_folder_under_users() {
        let call = finder_window_call("/Users/someone").expect("a home folder");
        assert_eq!(call.args(), &json!({ "bundle_id": "com.apple.finder", "urls": ["/Users/someone"] }));
        for bad in ["", "/", "/System", "/Users/../etc", "/Users/a\nb", "relative", "~"] {
            assert!(finder_window_call(bad).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn tokens_must_match_the_row() {
        assert!(valid_token("s0000002a:11", 11));
        assert!(!valid_token("s0000002a:11", 12));
        assert!(!valid_token("0000002a:11", 11));
        assert!(!valid_token("s0000002A:11", 11));
        assert!(!valid_token("s0000002a:x", 11));
        assert!(!valid_token("s0000002a", 11));
    }
}
