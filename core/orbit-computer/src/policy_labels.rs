//! Labels, bundle tables and secret detection for the pure policy (ADR-036): the bundle lists, the label word lists, label
//! normalisation and the secret and card-number checks. Pure functions. `policy.rs` re-exports the public ones.
use super::*;

/// Entries that end with `*` are prefixes. The rest are exact. All lowercase.
/// HARD list (ADR-055): password stores, keychain, authorization prompts, System Settings (it grants permissions) and Orbit itself
/// (its native approval dialog must never be clickable by the agent). Refused in every mode, also for an approved chat.
pub(super) const BLOCKED_BUNDLES: &[&str] = &[
    "com.apple.keychainaccess", "com.apple.passwords", "com.1password.*", "com.agilebits.*", "com.bitwarden.*", "com.lastpass.*",
    "com.apple.systempreferences", "com.apple.security*", "com.apple.coreservices.uiagent", "com.apple.localauthentication.uiagent",
    "com.apple.loginwindow", "com.trycua.*", "com.zeno.*", "dev.zeno.*", "dev.atom.*", "dev.ark.*", "dev.orbit.*",
];

/// RELAXED list: refused until the owner approves the chat (dry run and read-only keep the refusal). ADR-055 lifts it for a live,
/// approved chat. A shell can reach root directories by typed commands, so the typed-text guard covers part of that.
pub(super) const RELAXED_BLOCKED_BUNDLES: &[&str] = &[
    "com.apple.terminal", "com.googlecode.iterm2", "com.mitchellh.ghostty", "dev.warp.*", "net.kovidgoyal.kitty", "org.alacritty",
    "com.github.wez.wezterm", "co.zeit.hyper", "com.apple.activitymonitor", "com.nousresearch.*", "com.anthropic.*", "com.openai.*",
    "com.apple.scripteditor*", "com.apple.automator", "com.apple.shortcuts*", "com.apple.console", "com.apple.dt.xcode",
    "com.microsoft.vscode*", "com.todesktop.*", "com.raycast.*", "com.runningwithcrayons.alfred*",
];

pub(super) const BROWSER_BUNDLES: &[&str] = &[
    "com.apple.safari*", "com.google.chrome*", "org.chromium.*", "org.mozilla.*", "com.microsoft.edgemac*", "com.brave.browser*",
    "company.thebrowser.*", "com.operasoftware.*", "com.vivaldi.*", "com.kagi.kagimacos*", "com.duckduckgo.macos.browser*",
    "org.torproject.*", "app.zen-browser.*", "org.waterfoxproject.*", "net.imput.helium*", "com.sigmaos.*", "ru.yandex.desktop.yandex-browser*",
];

/// Windows of these apps show outside text (mail, chat). A look at one taints the session (escalate-only).
pub(super) const TAINT_BUNDLES: &[&str] = &[
    "com.apple.mail", "com.apple.mobilesms", "com.tinyspeck.slackmacgap", "ru.keepcoder.telegram*", "net.whatsapp.whatsapp",
    "com.hnc.discord", "com.microsoft.teams*", "us.zoom.xos", "org.whispersystems.signal-desktop",
];

pub(super) fn bundle_in(bundle: &str, table: &[&str]) -> bool {
    let b = bundle.trim().to_lowercase();
    table.iter().any(|p| match p.strip_suffix('*') {
        Some(prefix) => b.starts_with(prefix),
        None => b == *p,
    })
}

pub fn is_blocked_bundle(bundle: &str) -> bool {
    bundle_in(bundle, BLOCKED_BUNDLES)
}
pub fn is_relaxed_blocked_bundle(bundle: &str) -> bool {
    bundle_in(bundle, RELAXED_BLOCKED_BUNDLES)
}
pub fn is_browser_bundle(bundle: &str) -> bool {
    bundle_in(bundle, BROWSER_BUNDLES)
}
pub fn is_taint_bundle(bundle: &str) -> bool {
    bundle_in(bundle, TAINT_BUNDLES)
}

pub(super) const STRONG_LABEL: &[&str] = &[
    "send", "submit", "buy", "purchase", "pay", "place order", "checkout", "check out", "order", "confirm", "delete", "remove", "erase",
    "trash", "empty", "sign out", "signout", "log out", "logout", "publish", "post", "share", "transfer", "donate", "subscribe",
    "unsubscribe", "quit", "force quit", "shut down", "shutdown", "restart", "reset", "install", "uninstall", "format", "deactivate",
    "close account", "apply",
];
pub(super) const CONSENT_LABEL: &[&str] = &[
    "allow", "accept", "agree", "authorize", "approve", "grant", "unlock", "yes", "continue", "sign in", "signin", "log in", "login", "ok",
    "okay", "reply", "forward", "sign up", "signup", "register", "upload", "overwrite", "discard", "replace", "book", "reserve",
];
pub(super) const DELETE_LABEL: &[&str] = &[
    "move to trash", "move to the trash", "move to bin", "move to the bin", "empty trash", "empty the trash", "empty bin", "empty the bin",
    "delete", "deleting", "erase", "erasing", "uninstall", "permanently remove", "secure empty trash", "clear all", "wipe",
];
pub(super) const SECRET_LABEL: &[&str] = &[
    "password", "passwords", "passcode", "pass phrase", "passphrase", "pin", "otp", "one time", "verification code", "security code", "cvv",
    "cvc", "card number", "card no", "credit card", "secret", "token", "recovery key", "recovery phrase", "seed phrase", "wallet", "api key",
    "api keys", "access key", "access keys", "private key", "private keys", "ssn", "social security", "account number", "iban", "routing number",
];

/// Roles whose label is content, not the name of an action. They never ask on a click.
pub(super) const CONTENT_ROLES: &[&str] = &["AXTextArea", "AXTextField", "AXWebArea", "AXScrollArea", "AXSearchField", "AXComboBox"];
/// Text and pictures: a page can make them clickable, so only the strong words ask.
pub(super) const PLAIN_ROLES: &[&str] = &["AXStaticText", "AXImage", "AXHeading"];
pub(super) const UNNAMED_ROLES: &[&str] = &["AXButton", "AXMenuItem", "AXMenuButton", "AXPopUpButton"];

// ---------- text helpers ----------

pub(super) fn is_zero_width(c: char) -> bool {
    matches!(c, '\u{00ad}' | '\u{034f}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{2069}' | '\u{feff}' | '\u{fe00}'..='\u{fe0f}')
}

/// NFKC-like map for the characters that matter here: fullwidth forms, math alphanumerics, circled letters and odd spaces.
/// ponytail: not full NFKC (no normalization crate offline). Look-alike letters of another script are caught by MIXED_SCRIPT_LABEL.
pub(super) fn compat_char(c: char) -> char {
    let cp = c as u32;
    match cp {
        0xFF01..=0xFF5E => char::from_u32(cp - 0xFEE0).unwrap_or(c),
        0x3000 | 0x00A0 | 0x2000..=0x200A | 0x202F | 0x205F => ' ',
        0x1D400..=0x1D6A3 => {
            let i = (cp - 0x1D400) % 52;
            char::from_u32(if i < 26 { 'A' as u32 + i } else { 'a' as u32 + i - 26 }).unwrap_or(c)
        }
        0x1D7CE..=0x1D7FF => char::from_u32('0' as u32 + (cp - 0x1D7CE) % 10).unwrap_or(c),
        0x24B6..=0x24CF => char::from_u32('A' as u32 + cp - 0x24B6).unwrap_or(c),
        0x24D0..=0x24E9 => char::from_u32('a' as u32 + cp - 0x24D0).unwrap_or(c),
        _ => c,
    }
}

/// A label as the rules read it: compatibility forms mapped, no zero-width or format characters, underscores and camelCase read as word breaks.
pub fn normalize_label(label: &str) -> String {
    let mut out = String::with_capacity(label.len());
    let mut prev_lower = false;
    for c in label.chars().filter(|c| !is_zero_width(*c)).map(compat_char) {
        if c == '_' {
            out.push(' ');
            prev_lower = false;
            continue;
        }
        if prev_lower && c.is_ascii_uppercase() {
            out.push(' ');
        }
        prev_lower = c.is_ascii_lowercase();
        out.push(c);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(super) fn words(label: &str) -> Vec<String> {
    normalize_label(label).to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

pub(super) fn has_phrase(ws: &[String], list: &[&str]) -> bool {
    list.iter().any(|phrase| {
        let p: Vec<&str> = phrase.split(' ').collect();
        ws.windows(p.len()).any(|w| w.iter().zip(&p).all(|(a, b)| a == b))
    })
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Script {
    Latin,
    Cyrillic,
    Greek,
}

pub(super) fn script_of(c: char) -> Option<Script> {
    match c as u32 {
        0x41..=0x5A | 0x61..=0x7A | 0xC0..=0x24F => Some(Script::Latin),
        0x370..=0x3FF => Some(Script::Greek),
        0x400..=0x52F => Some(Script::Cyrillic),
        _ => None,
    }
}

pub(super) fn mixed_script(label: &str) -> bool {
    normalize_label(label)
        .split(|c: char| !c.is_alphanumeric())
        .any(|w| w.chars().filter_map(script_of).collect::<BTreeSet<_>>().len() > 1)
}

pub(super) fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max { s.to_string() } else { format!("{}…", s.chars().take(max).collect::<String>()) }
}

pub(super) fn is_content_role(role: &str) -> bool {
    CONTENT_ROLES.contains(&role)
}

pub fn is_secret_field(role: &str, label: &str) -> bool {
    role == "AXSecureTextField" || has_phrase(&words(label), SECRET_LABEL)
}

/// ADR-068: a field that takes typed text and is secret: a secure field, or a text-entry role with a secret label. A button or a menu
/// with such a word ("Wallet", "Pin tab") takes no typed text, so it is no secret focus. Used for the focus rule of keys and typing.
pub fn is_secret_input(role: &str, label: &str) -> bool {
    role == "AXSecureTextField" || (TEXT_ENTRY_ROLES.contains(&role) && has_phrase(&words(label), SECRET_LABEL))
}

/// Roles that take typed text.
pub(super) const TEXT_ENTRY_ROLES: &[&str] = &["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"];

/// A field where Return runs a search or opens an address. Only here may Return follow typing without a card.
pub fn is_search_field(role: &str, label: &str) -> bool {
    if role.to_lowercase().contains("search") {
        return true;
    }
    let ws = words(label);
    let first: Vec<&str> = ws.iter().take(2).map(String::as_str).collect();
    matches!(first.as_slice(), ["search", ..] | ["smart", "search"] | ["address", "and"] | ["address", "bar"] | ["url", ..] | ["enter", "url"])
}

/// Label rule for a control that can act. None means no ask.
pub(super) fn label_ask(role: &str, label: &str) -> Option<Code> {
    if is_content_role(role) {
        return None;
    }
    let ws = words(label);
    if ws.is_empty() {
        return UNNAMED_ROLES.contains(&role).then_some(Code::UnnamedControl);
    }
    if mixed_script(label) {
        return Some(Code::MixedScriptLabel);
    }
    let risky = has_phrase(&ws, STRONG_LABEL) || (!PLAIN_ROLES.contains(&role) && has_phrase(&ws, CONSENT_LABEL));
    risky.then_some(Code::RiskyLabel)
}

pub(crate) fn delete_label(role: &str, label: &str) -> bool {
    !is_content_role(role) && has_phrase(&words(label), DELETE_LABEL)
}

// ---------- text rules ----------

pub(super) fn has_bad_control(text: &str) -> bool {
    text.chars().any(|c| (c.is_control() && !matches!(c, '\n' | '\r' | '\t')) || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

pub(super) fn luhn(digits: &[u32]) -> bool {
    let sum: u32 = digits
        .iter()
        .rev()
        .enumerate()
        .map(|(i, d)| {
            if i % 2 == 1 {
                let x = d * 2;
                if x > 9 { x - 9 } else { x }
            } else {
                *d
            }
        })
        .sum();
    sum.is_multiple_of(10)
}

pub(super) fn entropy(token: &str) -> f64 {
    let n = token.chars().count() as f64;
    let mut counts = std::collections::HashMap::new();
    for c in token.chars() {
        *counts.entry(c).or_insert(0u32) += 1;
    }
    -counts.values().map(|&k| { let p = f64::from(k) / n; p * p.log2() }).sum::<f64>()
}

/// Key, token, private-key and card patterns, and long high-entropy strings. Hand-rolled, no regex crate.
/// ponytail: a heuristic: a long token needs a digit and a second character class (or all hex). It misses a secret that is split up or spelled out. Upgrade: a vetted scanner rule set.
pub fn looks_secret(text: &str) -> bool {
    const PREFIXES: &[&str] = &["sk-", "sk_live_", "sk_test_", "pk_live_", "ghp_", "gho_", "ghs_", "github_pat_", "xoxb-", "xoxp-", "xapp-", "glpat-", "AIza", "AKIA", "ASIA", "npm_", "hf_"];
    if text.contains("-----BEGIN") && text.contains("PRIVATE KEY") {
        return true;
    }
    for token in text.split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ';' | '(' | ')' | '<' | '>')) {
        let t = token.trim_matches(|c: char| matches!(c, '.' | ':' | '`'));
        if t.len() >= 12 && PREFIXES.iter().any(|p| t.starts_with(p)) {
            return true;
        }
        if t.starts_with("eyJ") && t.matches('.').count() == 2 && t.len() >= 30 {
            return true;
        }
        let tok_chars = t.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '_' | '=' | '-'));
        if t.len() >= 32 && tok_chars {
            let classes = [t.chars().any(|c| c.is_ascii_uppercase()), t.chars().any(|c| c.is_ascii_lowercase()), t.chars().any(|c| c.is_ascii_digit())];
            let hex = t.chars().all(|c| c.is_ascii_hexdigit());
            if ((classes[2] && classes.iter().filter(|x| **x).count() >= 2) || hex) && entropy(t) > 3.6 {
                return true;
            }
        }
    }
    // Card numbers: 13 to 19 digits, spaces or dashes allowed, Luhn valid.
    let mut run: Vec<u32> = Vec::new();
    for c in text.chars().chain(std::iter::once('x')) {
        if let Some(d) = c.to_digit(10) {
            run.push(d);
        } else if (c == ' ' || c == '-') && !run.is_empty() {
            continue;
        } else {
            if (13..=19).contains(&run.len()) && luhn(&run) {
                return true;
            }
            run.clear();
        }
    }
    false
}
