//! Key chords for the pure policy (ADR-036): the canonical key form, `Chord`, the safe chord list and the key rule.
//! `policy.rs` re-exports the public items.
use super::*;

pub(super) const MODS: &[&str] = &["cmd", "ctrl", "option", "shift", "fn"];

pub(super) fn canonical_key(key: &str) -> String {
    let k = key.trim().to_lowercase();
    if k.is_empty() && !key.is_empty() {
        return "space".into();
    }
    match k.as_str() {
        "⌫" | "backspace" | "forward_delete" | "forwarddelete" | "forward delete" | "del" | "⌦" => "delete",
        "command" | "⌘" | "super" | "meta" => "cmd",
        "control" | "⌃" => "ctrl",
        "opt" | "alt" | "⌥" => "option",
        "⇧" => "shift",
        "esc" => "escape",
        "⏎" | "↩" => "return",
        "kp_enter" | "kpenter" | "keypadenter" | "numpadenter" | "numpad enter" | "keypad enter" => "enter",
        "spacebar" => "space",
        other => return other.to_string(),
    }
    .into()
}

#[derive(Debug, PartialEq, Eq)]
pub struct Chord {
    pub mods: BTreeSet<String>,
    pub keys: Vec<String>,
}

impl Chord {
    pub fn parse(keys: &[String]) -> Chord {
        let mut mods = BTreeSet::new();
        let mut plain = Vec::new();
        for k in keys {
            let parts: Vec<String> = if k.chars().count() > 1 && k.contains('+') { k.split('+').map(str::to_string).collect() } else { vec![k.clone()] };
            for n in parts.iter().map(|p| canonical_key(p)) {
                if MODS.contains(&n.as_str()) {
                    mods.insert(n);
                } else {
                    plain.push(n);
                }
            }
        }
        Chord { mods, keys: plain }
    }

    fn has(&self, m: &str) -> bool {
        self.mods.contains(m)
    }

    /// A modifier that makes a shortcut (shift alone only changes case).
    fn shortcut(&self) -> bool {
        self.mods.iter().any(|m| m != "shift")
    }

    /// One canonical string, mods sorted, for the task-allow key and for cards.
    pub fn name(&self) -> String {
        self.mods.iter().chain(self.keys.iter()).cloned().collect::<Vec<_>>().join("+")
    }
}

pub(super) const SAFE_CHORDS: &[&str] = &["cmd+c", "cmd+a", "cmd+z", "cmd+shift+z", "cmd+f", "cmd+n", "cmd+s"];

pub(super) enum KeyRule {
    Free,
    Ask(Code),
    Deny(Code),
}

pub(super) fn key_rule(f: &Facts, c: &Chord) -> KeyRule {
    if f.focused_secret {
        return KeyRule::Deny(Code::SecretFocus);
    }
    let Some(key) = c.keys.first().map(String::as_str) else { return KeyRule::Free };
    if c.keys.len() > 1 {
        return KeyRule::Ask(Code::KeyUnknownChord);
    }
    match key {
        "delete" if c.has("cmd") => KeyRule::Deny(Code::KeyDeleteChord),
        "delete" => KeyRule::Ask(Code::RiskyKey),
        "q" if c.has("cmd") => KeyRule::Deny(Code::KeySessionEnd),
        "escape" if c.has("cmd") && c.has("option") => KeyRule::Deny(Code::KeySessionEnd),
        "power" | "eject" if c.shortcut() => KeyRule::Deny(Code::KeySessionEnd),
        "space" | "tab" if c.has("cmd") => KeyRule::Deny(Code::KeyLauncher),
        "return" | "enter" | "space" => {
            if f.just_typed_in_search && !c.shortcut() { KeyRule::Free } else { KeyRule::Ask(Code::RiskyKey) }
        }
        "v" if c.has("cmd") => KeyRule::Ask(Code::KeyPaste),
        _ if c.shortcut() && !SAFE_CHORDS.contains(&c.name().as_str()) => KeyRule::Ask(Code::KeyUnknownChord),
        _ => KeyRule::Free,
    }
}
