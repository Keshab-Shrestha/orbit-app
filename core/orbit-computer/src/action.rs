//! Parse and bound every action. The model proposes JSON; nothing else enters the policy.
use serde_json::Value;
use std::fmt;

pub const MAX_APP_CHARS: usize = 200;
/// Hard parse cap (ADR-058). The policy refuses text above `policy::MAX_TEXT_CHARS` (200 000) with a reason code; above this cap
/// (1 000 000 characters) the action is not parsed at all. It only keeps a malformed message from using all memory.
pub const MAX_PARSE_TEXT_CHARS: usize = 1_000_000;
pub const MAX_KEYS: usize = 6;
pub const MAX_KEY_CHARS: usize = 32;
pub const MAX_ELEMENT: u32 = 100_000;
pub const MAX_SCROLL: i32 = 50;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    /// `window_id` (ADR-074) reads one chosen window of the app, for example a popup that the last look named. None reads the main window.
    Look { app: String, window_id: Option<u32> },
    Open { app: String },
    Click { element: u32 },
    Type { element: Option<u32>, text: String },
    Key { keys: Vec<String> },
    Scroll { element: Option<u32>, dy: i32 },
    SetValue { element: u32, value: String },
    /// ADR-070: show the owner where an element is. A pointer flies there and an optional label shows. It sends no input.
    Point { element: u32, label: Option<String>, shape: Option<String> },
}

impl Action {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Point { .. } => "point",
            Self::Look { .. } => "look",
            Self::Open { .. } => "open",
            Self::Click { .. } => "click",
            Self::Type { .. } => "type",
            Self::Key { .. } => "key",
            Self::Scroll { .. } => "scroll",
            Self::SetValue { .. } => "set_value",
        }
    }

    /// Every action except `look` and `point` can change something on the Mac.
    pub fn is_input(&self) -> bool {
        !matches!(self, Self::Look { .. } | Self::Point { .. })
    }

    pub fn element(&self) -> Option<u32> {
        match self {
            Self::Click { element } | Self::SetValue { element, .. } | Self::Point { element, .. } => Some(*element),
            Self::Type { element, .. } | Self::Scroll { element, .. } => *element,
            _ => None,
        }
    }

    pub fn parse(value: &Value) -> Result<Action, ParseError> {
        let obj = value.as_object().ok_or(ParseError::NotObject)?;
        let kind = obj.get("kind").and_then(Value::as_str).ok_or(ParseError::Missing("kind"))?;
        let allowed: &[&str] = match kind {
            "look" => &["kind", "app", "window_id"],
            "open" => &["kind", "app"],
            "click" => &["kind", "element"],
            "type" => &["kind", "element", "text"],
            "key" => &["kind", "keys"],
            "scroll" => &["kind", "element", "dy"],
            "set_value" => &["kind", "element", "value"],
            "point" => &["kind", "element", "label", "shape"],
            _ => return Err(ParseError::UnknownKind),
        };
        if let Some(extra) = obj.keys().find(|k| !allowed.contains(&k.as_str())) {
            return Err(ParseError::UnknownField(extra.chars().take(32).collect()));
        }
        Ok(match kind {
            "look" => Action::Look { app: app_name(obj)?, window_id: window_id(obj)? },
            "open" => Action::Open { app: open_app_name(obj)? },
            "click" => Action::Click { element: element(obj, true)?.unwrap_or(0) },
            "type" => Action::Type { element: element(obj, false)?, text: text(obj, "text")? },
            "key" => Action::Key { keys: keys(obj)? },
            "scroll" => Action::Scroll { element: element(obj, false)?, dy: scroll(obj)? },
            "point" => Action::Point { element: element(obj, true)?.unwrap_or(0), label: point_label(obj)?, shape: point_shape(obj)? },
            _ => Action::SetValue { element: element(obj, true)?.unwrap_or(0), value: text(obj, "value")? },
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParseError {
    NotObject,
    UnknownKind,
    UnknownField(String),
    Missing(&'static str),
    WrongType(&'static str),
    TooLong(&'static str),
    TooMany(&'static str),
    OutOfRange(&'static str),
    BadChars(&'static str),
    /// ADR-059: an `open` app that is not a name or a bundle id (a path, a flag or a symbol).
    BadApp,
    /// ADR-060: a batch step must be click, type, key or set_value.
    BatchKind,
    /// ADR-072: a step names its target by element or by label, not by both.
    BadTarget,
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotObject => write!(f, "the action is not an object"),
            Self::UnknownKind => write!(f, "unknown action kind"),
            Self::UnknownField(x) => write!(f, "unknown field `{x}`"),
            Self::Missing(x) => write!(f, "missing field `{x}`"),
            Self::WrongType(x) => write!(f, "field `{x}` has the wrong type"),
            Self::TooLong(x) => write!(f, "field `{x}` is too long"),
            Self::TooMany(x) => write!(f, "field `{x}` has too many items"),
            Self::OutOfRange(x) => write!(f, "field `{x}` is out of range"),
            Self::BadChars(x) => write!(f, "field `{x}` has control characters"),
            Self::BadApp => write!(f, "field `app` must be an app name or a bundle id, not a path"),
            Self::BatchKind => write!(f, "a batch step must be click, type, key or set_value"),
            Self::BadTarget => write!(f, "a step names its target by `element` or by `label`, not both"),
        }
    }
}

type Obj = serde_json::Map<String, Value>;

fn short_string(obj: &Obj, field: &'static str, max: usize) -> Result<String, ParseError> {
    let s = obj.get(field).ok_or(ParseError::Missing(field))?.as_str().ok_or(ParseError::WrongType(field))?;
    if s.chars().count() > max {
        return Err(ParseError::TooLong(field));
    }
    if s.chars().any(char::is_control) {
        return Err(ParseError::BadChars(field));
    }
    Ok(s.to_string())
}

fn app_name(obj: &Obj) -> Result<String, ParseError> {
    let s = short_string(obj, "app", MAX_APP_CHARS)?;
    if s.trim().is_empty() { Err(ParseError::Missing("app")) } else { Ok(s) }
}

/// `open` is stricter than `look`: the string goes to the driver, so a path, a flag or a symbol is refused here.
fn open_app_name(obj: &Obj) -> Result<String, ParseError> {
    let s = app_name(obj)?;
    crate::cua_launch::classify(&s).map(|_| s.trim().to_owned()).ok_or(ParseError::BadApp)
}

/// Typed text may hold line breaks (the policy asks about them). Other control characters are the policy's job too.
fn text(obj: &Obj, field: &'static str) -> Result<String, ParseError> {
    let s = obj.get(field).ok_or(ParseError::Missing(field))?.as_str().ok_or(ParseError::WrongType(field))?;
    if s.chars().count() > MAX_PARSE_TEXT_CHARS { Err(ParseError::TooLong(field)) } else { Ok(s.to_string()) }
}

/// The longest label of a `point` action, in characters.
pub const MAX_POINT_LABEL_CHARS: usize = 60;
/// The shapes that a `point` may draw around the element.
pub const POINT_SHAPES: &[&str] = &["ring", "box", "underline", "arrow"];

/// A `point` label is short plain text for the owner. Absent or null means none.
fn point_label(obj: &Obj) -> Result<Option<String>, ParseError> {
    match obj.get("label") {
        None | Some(Value::Null) => Ok(None),
        Some(_) => {
            let s = short_string(obj, "label", MAX_POINT_LABEL_CHARS)?;
            if s.trim().is_empty() { Err(ParseError::Missing("label")) } else { Ok(Some(s.trim().to_owned())) }
        }
    }
}

fn point_shape(obj: &Obj) -> Result<Option<String>, ParseError> {
    match obj.get("shape") {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let s = v.as_str().ok_or(ParseError::WrongType("shape"))?;
            if POINT_SHAPES.contains(&s) { Ok(Some(s.to_owned())) } else { Err(ParseError::OutOfRange("shape")) }
        }
    }
}

/// The largest window id that Orbit accepts. A window number of the system is a small integer.
const MAX_WINDOW_ID: u64 = 1_000_000_000;

/// An optional window number for `look`. Absent or null means the main window.
fn window_id(obj: &Obj) -> Result<Option<u32>, ParseError> {
    match obj.get("window_id") {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let n = v.as_u64().ok_or(ParseError::WrongType("window_id"))?;
            if (1..=MAX_WINDOW_ID).contains(&n) { Ok(Some(n as u32)) } else { Err(ParseError::OutOfRange("window_id")) }
        }
    }
}

fn element(obj: &Obj, required: bool) -> Result<Option<u32>, ParseError> {
    match obj.get("element") {
        None | Some(Value::Null) if !required => Ok(None),
        None | Some(Value::Null) => Err(ParseError::Missing("element")),
        Some(v) => {
            let n = v.as_u64().ok_or(ParseError::WrongType("element"))?;
            if n > u64::from(MAX_ELEMENT) { Err(ParseError::OutOfRange("element")) } else { Ok(Some(n as u32)) }
        }
    }
}

fn keys(obj: &Obj) -> Result<Vec<String>, ParseError> {
    let arr = obj.get("keys").ok_or(ParseError::Missing("keys"))?.as_array().ok_or(ParseError::WrongType("keys"))?;
    if arr.is_empty() {
        return Err(ParseError::Missing("keys"));
    }
    if arr.len() > MAX_KEYS {
        return Err(ParseError::TooMany("keys"));
    }
    arr.iter()
        .map(|v| {
            let s = v.as_str().ok_or(ParseError::WrongType("keys"))?;
            if s.chars().count() > MAX_KEY_CHARS {
                return Err(ParseError::TooLong("keys"));
            }
            // A bare space is a valid key name; other control characters are not.
            if s.chars().any(char::is_control) { Err(ParseError::BadChars("keys")) } else { Ok(s.to_string()) }
        })
        .collect()
}

fn scroll(obj: &Obj) -> Result<i32, ParseError> {
    let n = obj.get("dy").ok_or(ParseError::Missing("dy"))?.as_i64().ok_or(ParseError::WrongType("dy"))?;
    if n == 0 || n.abs() > i64::from(MAX_SCROLL) { Err(ParseError::OutOfRange("dy")) } else { Ok(n as i32) }
}
