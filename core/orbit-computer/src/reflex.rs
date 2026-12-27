use crate::{
    action::Action,
    driver::{Element, WindowSnapshot},
};

fn unique<'a>(snapshot: &'a WindowSnapshot, label: &str) -> Option<&'a Element> {
    if label.trim().is_empty() {
        return None;
    }
    let mut matches = snapshot
        .elements
        .iter()
        .filter(|e| e.label.trim().eq_ignore_ascii_case(label.trim()));
    let found = matches.next()?;
    if matches.next().is_some()
        || snapshot
            .elements
            .iter()
            .filter(|e| e.id == found.id)
            .count()
            != 1
    {
        return None;
    }
    Some(found)
}

pub fn resolve(words: &str, snapshot: &WindowSnapshot) -> Option<Action> {
    if !snapshot.safe_for_shortcuts() || words.chars().any(char::is_control) {
        return None;
    }
    let (verb, object) = words.trim().split_once(' ')?;
    let object = object.trim();
    if object.is_empty() {
        return None;
    }
    let action = match verb.to_ascii_lowercase().as_str() {
        "click" | "press" => {
            let key = ["up", "down", "left", "right", "escape", "tab"]
                .into_iter()
                .find(|k| object.eq_ignore_ascii_case(k));
            if let Some(key) = key
                && verb.eq_ignore_ascii_case("press")
            {
                if snapshot
                    .elements
                    .iter()
                    .any(|e| e.label.trim().eq_ignore_ascii_case(key))
                {
                    return None;
                }
                Action::Key {
                    keys: vec![key.to_owned()],
                }
            } else {
                Action::Click {
                    element: unique(snapshot, object)?.id,
                }
            }
        }
        "open" => {
            let app = snapshot.app.bundle_id.as_ref()?;
            if !snapshot.app.name.eq_ignore_ascii_case(object) && !app.eq_ignore_ascii_case(object)
            {
                return None;
            }
            Action::Open { app: app.clone() }
        }
        "type" => {
            let (text, field) = object.split_once(" into ")?;
            if text.trim().is_empty() || field.contains(" into ") {
                return None;
            }
            let target = unique(snapshot, field)?;
            if !matches!(
                target.role.as_str(),
                "AXTextField" | "AXTextArea" | "AXSearchField"
            ) {
                return None;
            }
            Action::Type {
                element: Some(target.id),
                text: text.to_string(),
            }
        }
        "scroll" => Action::Scroll {
            element: None,
            dy: match object.to_ascii_lowercase().as_str() {
                "up" => -3,
                "down" => 3,
                _ => return None,
            },
        },
        _ => return None,
    };
    Some(action)
}
