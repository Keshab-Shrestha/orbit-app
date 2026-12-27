//! ADR-059: the `open` action. Orbit builds the `launch_app` call from a checked app string and nothing else.
//!
//! The driver tool `launch_app` starts an app in the background: the app does not come to the foreground, and the driver
//! demotes a self-activation (`cua-driver describe launch_app`, 0.51.5). Orbit sends only `bundle_id` or `name`. It never sends
//! `additional_arguments`, `webkit_inspector_port` or `creates_new_application_instance`. The one use of `urls` is the Finder
//! window call of ADR-067 (`cua_args::finder_window_call`): the folder is the owner's home, built by Orbit, never model text.
use crate::policy::is_blocked_bundle;

const EXTRA_NAME_CHARS: &str = " .-_'&()+";

/// What the app string is: a bundle id (the driver prefers it) or a display name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppRef<'a> {
    BundleId(&'a str),
    Name(&'a str),
}

impl<'a> AppRef<'a> {
    pub fn arg(self) -> (&'static str, &'a str) {
        match self {
            Self::BundleId(b) => ("bundle_id", b),
            Self::Name(n) => ("name", n),
        }
    }
}

fn is_bundle_id(s: &str) -> bool {
    s.contains('.')
        && !s.starts_with('.')
        && !s.ends_with('.')
        && !s.contains("..")
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

/// A name has letters, digits and a few marks. A path (`/`), a flag (`-x`), `~` and every other symbol are refused.
pub fn classify(app: &str) -> Option<AppRef<'_>> {
    let s = app.trim();
    if s.is_empty() || s.starts_with('-') {
        return None;
    }
    if is_bundle_id(s) {
        return Some(AppRef::BundleId(s));
    }
    let marks_only_or_symbol = !s.chars().any(char::is_alphanumeric) || !s.chars().all(|c| c.is_alphanumeric() || EXTRA_NAME_CHARS.contains(c));
    (!marks_only_or_symbol).then_some(AppRef::Name(s))
}

/// Display names of the hard-blocked apps (the bundle list of `policy.rs`). Used when the app is not running, so only the name is known.
const BLOCKED_NAME_PREFIXES: &[&str] =
    &["keychain", "passwords", "1password", "bitwarden", "lastpass", "system settings", "system preferences", "loginwindow", "orbit", "cua"];

/// True when an `open` of this string must be refused before any launch. A running app is judged by its real bundle id instead.
pub fn open_target_blocked(app: &str) -> bool {
    match classify(app) {
        Some(AppRef::BundleId(b)) => is_blocked_bundle(b),
        Some(AppRef::Name(n)) => {
            let n = n.to_lowercase();
            let n = n.strip_suffix(".app").unwrap_or(&n).trim();
            BLOCKED_NAME_PREFIXES.iter().any(|p| n.starts_with(p))
        }
        None => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundle_ids_and_names_are_told_apart() {
        assert_eq!(classify("com.apple.finder"), Some(AppRef::BundleId("com.apple.finder")));
        assert_eq!(classify(" Brave Browser "), Some(AppRef::Name("Brave Browser")));
        assert_eq!(classify("Finder").map(AppRef::arg), Some(("name", "Finder")));
        assert_eq!(classify("com.brave.Browser").map(AppRef::arg), Some(("bundle_id", "com.brave.Browser")));
    }

    #[test]
    fn paths_flags_and_symbols_are_refused() {
        for bad in ["", "  ", "/Applications/Safari.app", "~/x", "-n", "a;b", "a|b", "a`b", "$(x)", "a/b", "..", "x\\y"] {
            assert_eq!(classify(bad), None, "{bad:?}");
            assert!(open_target_blocked(bad), "{bad:?}");
        }
    }

    #[test]
    fn hard_blocked_apps_are_blocked_by_bundle_id_and_by_name() {
        for b in ["com.apple.keychainaccess", "com.1password.1password", "com.apple.systempreferences", "dev.orbit.app", "com.trycua.driver"] {
            assert!(open_target_blocked(b), "{b}");
        }
        for n in ["Keychain Access", "keychain access.app", "Passwords", "1Password 7", "System Settings", "system preferences", "Orbit", "loginwindow", "cua-driver", "Bitwarden"] {
            assert!(open_target_blocked(n), "{n}");
        }
        for ok in ["Finder", "com.apple.finder", "Brave Browser", "com.brave.Browser", "TextEdit", "Terminal", "Notes"] {
            assert!(!open_target_blocked(ok), "{ok}");
        }
    }
}
