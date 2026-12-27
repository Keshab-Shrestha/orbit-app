//! Policy tests: the substance of the old 26 policy cases, plus every deny and ask reason code.
use crate::action::{Action, ParseError};
use crate::policy::*;
use serde_json::json;
use std::collections::BTreeSet;

fn app(bundle: &str) -> Option<AppFact> {
    Some(AppFact { bundle_id: Some(bundle.into()), name: "App".into() })
}

fn facts(bundle: &str) -> Facts {
    Facts { scope: vec![bundle.to_lowercase()], app: app(bundle), ..Facts::default() }
}

fn with_el(role: &str, label: &str) -> Facts {
    Facts { element: Some(ElementFact { role: role.into(), label: label.into() }), ..facts("com.apple.TextEdit") }
}

fn click() -> Action {
    Action::Click { element: 1 }
}

fn key(keys: &[&str]) -> Action {
    Action::Key { keys: keys.iter().map(|k| k.to_string()).collect() }
}

fn typed(text: &str) -> Action {
    Action::Type { element: Some(1), text: text.into() }
}

fn look(app: &str) -> Action {
    Action::Look { app: app.into(), window_id: None }
}

fn code_of(d: &Decision) -> Option<Code> {
    match d {
        Decision::Deny { code } | Decision::Ask { code, .. } => Some(*code),
        Decision::Allow => None,
    }
}

fn click_code(role: &str, label: &str) -> Option<Code> {
    code_of(&decide(&with_el(role, label), &click()))
}

fn key_code(keys: &[&str], just_typed: bool) -> Option<Code> {
    let f = Facts { just_typed_in_search: just_typed, ..facts("com.apple.TextEdit") };
    code_of(&decide(&f, &key(keys)))
}

// ----- apps -----

#[test]
fn blocked_bundles_are_denied_and_the_window_is_never_read() {
    for b in [
        "com.apple.Terminal", "com.googlecode.iterm2", "com.mitchellh.ghostty", "com.apple.keychainaccess", "com.apple.Passwords",
        "com.1password.1password", "com.apple.systempreferences", "com.nousresearch.hermes", "com.trycua.driver", "com.zeno.island",
        "dev.zeno.island", "dev.atom.island", "dev.ark.island", "dev.orbit.app", "dev.orbit.app.screen", "com.apple.ScriptEditor2",
        "com.apple.Automator", "com.apple.shortcuts", "com.raycast.macos", "com.runningwithcrayons.Alfred", "com.microsoft.VSCode",
        "com.apple.dt.Xcode", "com.apple.Console", "com.github.wez.wezterm", "com.apple.security.agent", "com.apple.ActivityMonitor",
    ] {
        assert_eq!(code_of(&decide(&facts(b), &look("x"))), Some(Code::AppBlocked), "{b}");
    }
}

#[test]
fn ordinary_apps_are_not_blocked() {
    for b in ["com.apple.TextEdit", "com.apple.mail", "com.apple.Notes", "com.apple.finder"] {
        assert_eq!(decide(&facts(b), &look("x")), Decision::Allow, "{b}");
    }
}

#[test]
fn every_browser_is_denied_in_v1() {
    for b in [
        "com.apple.Safari", "com.apple.SafariTechnologyPreview", "com.google.Chrome", "com.google.Chrome.canary", "org.chromium.Chromium",
        "org.mozilla.firefox", "com.microsoft.edgemac", "com.brave.Browser", "company.thebrowser.Browser", "com.operasoftware.Opera",
        "com.vivaldi.Vivaldi", "com.kagi.kagimacOS", "com.duckduckgo.macos.browser", "org.torproject.torbrowser", "app.zen-browser.zen",
    ] {
        assert_eq!(code_of(&decide(&facts(b), &look("x"))), Some(Code::BrowserDenied), "{b}");
    }
}

#[test]
fn an_app_without_a_bundle_id_is_denied() {
    let f = Facts { app: Some(AppFact { bundle_id: None, name: "Mystery".into() }), ..Facts::default() };
    assert_eq!(code_of(&decide(&f, &look("Mystery"))), Some(Code::AppNoIdentity));
    let f = Facts { app: Some(AppFact { bundle_id: Some(" ".into()), name: "Mystery".into() }), ..Facts::default() };
    assert_eq!(code_of(&decide(&f, &look("Mystery"))), Some(Code::AppNoIdentity));
    assert_eq!(code_of(&decide(&Facts::default(), &look("Nothing"))), Some(Code::AppNoIdentity), "an app that did not resolve");
}

#[test]
fn an_app_outside_the_session_scope_asks() {
    let f = Facts { scope: vec!["com.apple.notes".into()], ..facts("com.apple.mail") };
    assert_eq!(code_of(&decide(&f, &look("Mail"))), Some(Code::AppNotInScope));
    let f = Facts { scope: vec!["com.apple.mail".into()], ..facts("com.apple.Mail") };
    assert_eq!(decide(&f, &look("Mail")), Decision::Allow, "the scope compares without case");
}

// ----- labels -----

#[test]
fn labels_that_send_buy_delete_or_change_an_account_ask() {
    for label in ["Send", "Send Message", "Submit", "Buy Now", "Place Order", "Pay $20", "Sign Out", "Publish", "Quit Mail", "Reset Password", "Remove account"] {
        assert_eq!(click_code("AXButton", label), Some(Code::RiskyLabel), "{label}");
    }
}

#[test]
fn harmless_labels_do_not_ask() {
    for label in ["Search", "Bold", "Open", "Save", "Cancel", "Next", "Back", "Sender", "Compose", "Done"] {
        assert_eq!(click_code("AXButton", label), None, "{label}");
    }
}

#[test]
fn an_unnamed_button_asks_but_an_unnamed_text_area_does_not() {
    for role in ["AXButton", "AXMenuItem", "AXMenuButton", "AXPopUpButton"] {
        assert_eq!(click_code(role, ""), Some(Code::UnnamedControl), "{role}");
    }
    assert_eq!(click_code("AXTextArea", ""), None);
    assert_eq!(click_code("AXStaticText", ""), None, "unnamed static text is only text");
}

#[test]
fn content_roles_never_ask_but_other_roles_do() {
    assert_eq!(click_code("AXTextArea", "buy milk, send the report"), None);
    assert_eq!(click_code("AXTextField", "Delete everything"), None);
    assert_eq!(click_code("AXStaticText", "Pay now"), Some(Code::RiskyLabel));
    assert_eq!(click_code("AXImage", "Place order"), Some(Code::RiskyLabel));
    for role in ["AXLink", "AXCheckBox", "AXGroup", "AXMenuItem"] {
        assert_eq!(click_code(role, "Pay now"), Some(Code::RiskyLabel), "{role}");
    }
}

#[test]
fn static_text_asks_only_for_strong_words_and_buttons_for_the_whole_list() {
    for role in ["AXStaticText", "AXImage", "AXHeading"] {
        for label in ["Continue reading", "Yes, I'm interested", "Grant Smith", "Allow me to explain", "Accept the terms of the story"] {
            assert_eq!(click_code(role, label), None, "{role} {label}");
        }
        for label in ["Send message", "Confirm purchase", "Place order"] {
            assert_eq!(click_code(role, label), Some(Code::RiskyLabel), "{role} {label}");
        }
    }
    for label in ["Continue", "Allow", "Yes", "Grant access", "Accept all", "I agree", "Authorize", "Approve", "Unlock", "Sign in", "Log in"] {
        assert_eq!(click_code("AXButton", label), Some(Code::RiskyLabel), "{label}");
    }
}

#[test]
fn consent_buttons_ask_ok_reply_forward_upload_overwrite_discard() {
    for label in ["OK", "Reply", "Forward", "Sign up", "Register", "Upload", "Overwrite", "Discard", "Book now", "Reserve"] {
        assert_eq!(click_code("AXButton", label), Some(Code::RiskyLabel), "{label}");
    }
    for label in ["Save", "Done", "Open", "Cancel", "Next"] {
        assert_eq!(click_code("AXButton", label), None, "{label}");
    }
}

#[test]
fn unicode_and_zero_width_tricks_do_not_hide_a_risky_word() {
    assert_eq!(normalize_label("Ｓｅｎｄ"), "Send");
    assert_eq!(normalize_label("Se\u{200b}nd"), "Send");
    assert_eq!(normalize_label("SendEmail"), "Send Email");
    assert_eq!(normalize_label("Send_now"), "Send now");
    assert_eq!(normalize_label("\u{1d412}\u{1d41e}\u{1d427}\u{1d41d}"), "Send", "math bold letters");
    for label in ["Ｓｅｎｄ", "Se\u{200b}nd", "SendEmail", "Send_now", "Ⓢend", "S\u{feff}e\u{2060}nd", "Sen\u{00ad}d"] {
        assert_eq!(click_code("AXButton", label), Some(Code::RiskyLabel), "{label:?}");
    }
    assert_eq!(click_code("AXButton", "ＤＥＬＥＴＥ account"), Some(Code::DeleteRefused));
}

#[test]
fn a_word_that_mixes_scripts_asks() {
    // The first letter is Cyrillic ER (U+0420), not Latin P.
    assert_eq!(click_code("AXButton", "\u{0420}ay"), Some(Code::MixedScriptLabel));
    assert_eq!(click_code("AXButton", "S\u{0435}nd"), Some(Code::MixedScriptLabel), "Cyrillic e inside Send");
    assert_eq!(click_code("AXButton", "\u{041f}\u{0440}\u{0438}\u{0432}\u{0435}\u{0442}"), None, "a plain Cyrillic word is not mixed");
}

#[test]
fn delete_controls_are_refused_not_asked() {
    for label in ["Move to Trash", "Empty Trash…", "Delete", "Delete Account", "Erase Disk", "Uninstall", "Ｄｅｌｅｔｅ", "Delete_all", "Secure Empty Trash", "Move to Bin", "Empty Bin…", "Deleting…", "Clear All", "Wipe"] {
        for role in ["AXButton", "AXMenuItem"] {
            assert_eq!(click_code(role, label), Some(Code::DeleteRefused), "{role} {label}");
        }
    }
    for label in ["Send", "Save", "Done", "Remove filter", "Deliver", "Restore", ""] {
        assert_ne!(click_code("AXButton", label), Some(Code::DeleteRefused), "{label}");
    }
    assert_eq!(click_code("AXTextArea", "Delete everything in this note"), None, "a text area's label is the document");
}

#[test]
fn delete_chords_are_refused_and_plain_delete_asks() {
    for keys in [&["cmd", "delete"][..], &["command", "backspace"], &["cmd", "shift", "delete"], &["cmd", "option", "backspace"], &["cmd", "⌫"], &["cmd+delete"], &["command+backspace"], &["cmd", "forward_delete"], &["cmd", "del"], &["delete", "cmd"]] {
        assert_eq!(key_code(keys, false), Some(Code::KeyDeleteChord), "{keys:?}");
    }
    for keys in [&["delete"][..], &["backspace"], &["forwarddelete"]] {
        assert_eq!(key_code(keys, false), Some(Code::RiskyKey), "{keys:?}");
        assert_eq!(key_code(keys, true), Some(Code::RiskyKey), "{keys:?} after typing");
    }
}

// ----- keys -----

#[test]
fn return_enter_and_space_ask() {
    for keys in [&["return"][..], &["enter"], &["cmd", "return"], &["space"], &[" "], &["kp_enter"], &["spacebar"]] {
        assert_eq!(key_code(keys, false), Some(Code::RiskyKey), "{keys:?}");
    }
}

#[test]
fn quit_force_quit_and_spotlight_are_denied() {
    for keys in [&["cmd", "q"][..], &["command", "q"], &["cmd+q"], &["q", "cmd"], &["COMMAND+Q"], &["cmd", "shift", "q"], &["ctrl", "cmd", "q"], &["cmd", "option", "q"]] {
        assert_eq!(key_code(keys, false), Some(Code::KeySessionEnd), "{keys:?}");
    }
    for keys in [&["cmd", "option", "escape"][..], &["command", "alt", "esc"], &["ctrl", "eject"], &["cmd", "power"]] {
        assert_eq!(key_code(keys, false), Some(Code::KeySessionEnd), "{keys:?}");
    }
    for keys in [&["cmd", "space"][..], &["cmd+space"], &["space", "cmd"], &["super", "space"], &["ctrl", "cmd", "space"], &["cmd", "tab"]] {
        assert_eq!(key_code(keys, false), Some(Code::KeyLauncher), "{keys:?}");
    }
}

#[test]
fn return_after_typing_is_free_only_in_a_search_field_without_a_chord() {
    assert_eq!(key_code(&["return"], true), None);
    assert_eq!(key_code(&["kp_enter"], true), None);
    assert_eq!(key_code(&["space"], true), None);
    assert_eq!(key_code(&["cmd", "return"], true), Some(Code::RiskyKey), "cmd+return still sends mail");
    assert_eq!(key_code(&["option", "return"], true), Some(Code::RiskyKey));
    assert_eq!(key_code(&["return"], false), Some(Code::RiskyKey));
}

#[test]
fn search_and_address_fields_are_told_apart_from_compose_boxes() {
    assert!(is_search_field("AXSearchField", "anything"));
    assert!(is_search_field("AXTextField", "Search"));
    for label in ["Search Google or type a URL", "Address and search bar", "Smart Search field", "Address bar", "URL", "Enter URL"] {
        assert!(is_search_field("AXTextField", label), "{label}");
    }
    for label in ["Email address", "Shipping address", "Message #search-help", "Reply to find-a-friend", "Compose", "Message", "Subject", "Home location notes", "Find in page", "Filter", "Location", "Go to", "Address line 1", "Filter by tag", "Find a friend", "Go to checkout"] {
        assert!(!is_search_field("AXTextField", label), "{label}");
    }
    assert!(!is_search_field("", ""));
}

#[test]
fn ordinary_keys_and_the_short_safe_list_are_free() {
    for keys in [&["tab"][..], &["down"], &["escape"], &["cmd", "c"], &["cmd", "a"], &["cmd", "s"], &["cmd", "z"], &["cmd", "shift", "z"], &["cmd", "f"], &["cmd", "n"], &["a"], &["shift", "a"], &["cmd+c"], &["shift"]] {
        assert_eq!(key_code(keys, false), None, "{keys:?}");
    }
}

#[test]
fn paste_and_unknown_chords_ask() {
    for keys in [&["cmd", "v"][..], &["cmd", "shift", "v"], &["command+v"]] {
        assert_eq!(key_code(keys, false), Some(Code::KeyPaste), "{keys:?}");
    }
    for keys in [&["cmd", "w"][..], &["ctrl", "a"], &["option", "x"], &["cmd", "h"], &["a", "b"]] {
        assert_eq!(key_code(keys, false), Some(Code::KeyUnknownChord), "{keys:?}");
    }
}

#[test]
fn key_aliases_and_chord_order_mean_the_same_chord() {
    let name = |k: &[&str]| Chord::parse(&k.iter().map(|s| s.to_string()).collect::<Vec<_>>()).name();
    assert_eq!(name(&["command", "alt", "esc"]), name(&["cmd", "option", "escape"]));
    assert_eq!(name(&["q", "cmd"]), "cmd+q");
    assert_eq!(name(&["cmd+shift+z"]), name(&["shift", "command", "z"]));
}

#[test]
fn a_secret_focus_denies_every_key() {
    let f = Facts { focused_secret: true, ..facts("com.apple.TextEdit") };
    for keys in [&["a"][..], &["cmd", "v"], &["return"]] {
        assert_eq!(code_of(&decide(&f, &key(keys))), Some(Code::SecretFocus), "{keys:?}");
    }
}

// ----- secrets and text -----

#[test]
fn secret_fields_are_recognised_by_role_or_label_and_never_typed_into() {
    let secret = |role: &str, label: &str| is_secret_field(role, label);
    assert!(secret("AXSecureTextField", ""));
    for label in ["Password", "Confirm password", "Passcode", "PIN", "One-time code (OTP)", "CVV", "Card number", "Security code", "Passwords", "API key", "Api-Key", "Access key", "Private key", "Credit card", "Card no.", "SSN", "Social security number", "Account number", "IBAN", "Routing number", "Recovery phrase", "Seed phrase", "Wallet"] {
        assert!(secret("AXTextField", label), "{label}");
        assert_eq!(code_of(&decide(&with_el("AXTextField", label), &typed("x"))), Some(Code::SecretField), "{label}");
    }
    for label in ["Search", "Notes", "Spinning wheel", "Name"] {
        assert!(!secret("AXTextField", label), "{label}");
    }
    assert_eq!(code_of(&decide(&with_el("AXSecureTextField", "Name"), &Action::SetValue { element: 1, value: "x".into() })), Some(Code::SecretField));
}

#[test]
fn only_a_field_that_takes_text_can_be_a_secret_focus() {
    // ADR-068
    assert!(is_secret_input("AXSecureTextField", ""));
    assert!(is_secret_input("AXTextField", "Password"));
    assert!(is_secret_input("AXSearchField", "API key"));
    for (role, label) in [("AXPopUpButton", "Wallet"), ("AXButton", "Pin tab"), ("AXMenuItem", "Passwords"), ("AXStaticText", "Password")] {
        assert!(!is_secret_input(role, label), "{role} {label}");
        assert!(is_secret_field(role, label), "the field rule for typing and values is not changed: {role} {label}");
    }
}

#[test]
fn text_that_looks_like_a_secret_is_denied() {
    for text in [
        "sk-abcdefghijklmnop1234", "ghp_abcdefghijklmnopqrstuvwxyz0123456789", "AKIAIOSFODNN7EXAMPLE", "xoxb-1234-5678-abcdefghij",
        "-----BEGIN RSA PRIVATE KEY-----", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r", "4111 1111 1111 1111",
        "4111-1111-1111-1111", "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "use Zk3Jd8Qp2Lx9Vm4Ns7Tb1Wy6Hc5Ra0Fg please",
    ] {
        assert_eq!(code_of(&decide(&with_el("AXTextArea", "Body"), &typed(text))), Some(Code::TextLooksSecret), "{text}");
    }
    for text in ["hello orbit", "Meeting at 5pm, call 555-1234", "Supercalifragilisticexpialidocious and more words", "Order 4111 1111 1111 1112 is late", "2026-11-14", "https://example.com/a/b"] {
        assert_ne!(code_of(&decide(&with_el("AXTextArea", "Body"), &typed(text))), Some(Code::TextLooksSecret), "{text}");
    }
}

#[test]
fn typed_text_has_length_and_control_character_limits() {
    let f = with_el("AXTextArea", "Body");
    assert_eq!(MAX_TEXT_CHARS, 200_000);
    assert_eq!(code_of(&decide(&f, &typed(&"a".repeat(2_001)))), Some(Code::TypedText), "the old 2000 limit is gone");
    assert_eq!(code_of(&decide(&f, &typed(&"a".repeat(MAX_TEXT_CHARS + 1)))), Some(Code::TextTooLong));
    assert_eq!(code_of(&decide(&f, &typed(&"a".repeat(MAX_TEXT_CHARS)))), Some(Code::TypedText));
    for bad in ["a\u{0007}b", "a\u{001b}[2Jb", "left\u{202e}right", "a\u{0085}b"] {
        assert_eq!(code_of(&decide(&f, &typed(bad))), Some(Code::TextControlChars), "{bad:?}");
    }
}

#[test]
fn typed_text_always_asks_and_a_line_break_asks_first() {
    let f = with_el("AXTextArea", "Body");
    assert_eq!(code_of(&decide(&f, &typed("hello"))), Some(Code::TypedText));
    assert_eq!(code_of(&decide(&f, &typed("hi\nthere"))), Some(Code::MultilineText));
    assert_eq!(code_of(&decide(&f, &typed("hi\r"))), Some(Code::MultilineText));
    assert_eq!(code_of(&decide(&f, &Action::SetValue { element: 1, value: "a\nb".into() })), Some(Code::MultilineText));
    let tainted = Facts { tainted: true, ..with_el("AXTextArea", "Body") };
    assert_eq!(code_of(&decide(&tainted, &typed("hello"))), Some(Code::TaintedInput));
}

#[test]
fn the_card_shows_only_the_first_120_characters_of_typed_text() {
    let text = format!("{}{}", "a".repeat(120), "b".repeat(180));
    let Decision::Ask { summary, .. } = decide(&with_el("AXTextArea", "Body"), &typed(&text)) else { panic!("expected an ask") };
    assert!(summary.contains(&"a".repeat(120)));
    assert!(!summary.contains('b'));
    assert!(summary.contains("300 characters"));
}

// ----- session rules, direct on the facts -----

/// A cap that someone set by hand: the old defaults.
fn capped() -> Limits {
    Limits { max_steps: 40, max_session_ms: 600_000, ..Limits::default() }
}

#[test]
fn the_switch_the_phase_and_the_caps_deny() {
    let a = look("x");
    let base = || Facts { limits: capped(), ..facts("com.apple.Notes") };
    assert_eq!(code_of(&decide(&Facts { computer_enabled: false, ..base() }, &a)), Some(Code::ComputerOff));
    for phase in [Phase::Idle, Phase::AwaitingStart, Phase::Ended] {
        assert_eq!(code_of(&decide(&Facts { phase, ..base() }, &a)), Some(Code::NoSession), "{phase:?}");
    }
    assert_eq!(code_of(&decide(&Facts { phase: Phase::Halted, ..base() }, &a)), Some(Code::Halted));
    let f = Facts { steps_used: 40, limits: capped(), ..with_el("AXButton", "Bold") };
    assert_eq!(code_of(&decide(&f, &click())), Some(Code::StepCap));
    assert_eq!(decide(&Facts { steps_used: 40, ..base() }, &a), Decision::Allow, "a look is not an input step");
    assert_eq!(code_of(&decide(&Facts { elapsed_ms: 600_001, ..base() }, &a)), Some(Code::TimeCap));
    assert_eq!(decide(&Facts { elapsed_ms: 600_000, ..base() }, &a), Decision::Allow);
    assert_eq!(code_of(&decide(&Facts { declines: 3, ..base() }, &a)), Some(Code::DeclineLimit));
}

#[test]
fn the_default_limits_are_unlimited() {
    let d = Limits::default();
    assert_eq!((d.max_steps, d.max_session_ms), (0, 0));
    let f = Facts { steps_used: u32::MAX, elapsed_ms: u64::MAX, ..with_el("AXButton", "Bold") };
    assert_eq!(decide(&f, &click()), Decision::Allow, "no step cap and no time cap at 0");
    assert_eq!(decide(&Facts { elapsed_ms: u64::MAX, ..facts("com.apple.Notes") }, &look("x")), Decision::Allow);
}

#[test]
fn there_is_no_pacing_gap_and_no_card_rate_limit() {
    // Facts no longer hold a gap or a card count: a click right after a click, and many asks in a row, are never refused for pace.
    assert_eq!(decide(&with_el("AXButton", "Bold"), &click()), Decision::Allow);
    assert!(matches!(decide(&with_el("AXTextArea", "Body"), &typed("hello")), Decision::Ask { code: Code::TypedText, .. }));
}

#[test]
fn an_uncertain_outcome_denies_inputs_but_not_a_look() {
    let f = Facts { uncertain: true, ..with_el("AXButton", "Bold") };
    for a in [click(), key(&["tab"]), typed("x"), Action::Scroll { element: None, dy: 1 }, Action::Open { app: "x".into() }] {
        assert_eq!(code_of(&decide(&f, &a)), Some(Code::UncertainOutcome), "{}", a.kind());
    }
    assert_eq!(decide(&Facts { uncertain: true, ..facts("com.apple.Notes") }, &look("x")), Decision::Allow);
}

#[test]
fn a_missing_stale_or_invented_element_is_denied() {
    let f = Facts { snapshot: SnapState::None, ..with_el("AXButton", "Bold") };
    assert_eq!(code_of(&decide(&f, &click())), Some(Code::StaleSnapshot));
    assert_eq!(code_of(&decide(&f, &key(&["tab"]))), Some(Code::StaleSnapshot));
    let f = Facts { snapshot: SnapState::GenerationChanged, ..with_el("AXButton", "Bold") };
    assert_eq!(code_of(&decide(&f, &click())), Some(Code::GenerationChanged));
    let f = Facts { element_missing: true, element: None, ..facts("com.apple.Notes") };
    assert_eq!(code_of(&decide(&f, &click())), Some(Code::StaleSnapshot));
}

#[test]
fn full_access_changes_nothing() {
    for full_access in [false, true] {
        let f = Facts { full_access, ..with_el("AXTextArea", "Body") };
        assert!(matches!(decide(&f, &typed("hello")), Decision::Ask { code: Code::TypedText, .. }), "typed text, {full_access}");
        let f = Facts { full_access, ..facts("com.apple.TextEdit") };
        assert!(matches!(decide(&f, &key(&["return"])), Decision::Ask { code: Code::RiskyKey, .. }), "return, {full_access}");
        let f = Facts { full_access, ..facts("com.apple.Terminal") };
        assert_eq!(code_of(&decide(&f, &look("x"))), Some(Code::AppBlocked), "blocked app, {full_access}");
    }
}

// ----- task allow -----

fn return_facts(task_allow: bool, task_allowed: bool, tainted: bool) -> Facts {
    Facts { limits: Limits { task_allow, ..Limits::default() }, task_allowed, tainted, ..facts("com.apple.TextEdit") }
}

#[test]
fn the_task_allow_is_off_by_default_and_the_default_is_a_constant() {
    const { assert!(!TASK_ALLOW_DEFAULT) };
    assert!(!Limits::default().task_allow);
    // Even with a stored allow in the facts, the default config never skips the card.
    let d = decide(&return_facts(false, true, false), &key(&["return"]));
    assert!(matches!(d, Decision::Ask { code: Code::RiskyKey, allow_task: false, .. }), "{d:?}");
}

#[test]
fn an_enabled_task_allow_covers_only_return_and_line_breaks_and_never_after_taint() {
    let d = decide(&return_facts(true, false, false), &key(&["return"]));
    assert!(matches!(d, Decision::Ask { allow_task: true, .. }), "offered: {d:?}");
    assert_eq!(decide(&return_facts(true, true, false), &key(&["return"])), Decision::Allow);
    let d = decide(&return_facts(true, true, true), &key(&["return"]));
    assert!(matches!(d, Decision::Ask { allow_task: false, .. }), "taint revokes: {d:?}");
    // Never for clicks, paste, Spotlight, quit or delete.
    let click_f = Facts { limits: Limits { task_allow: true, ..Limits::default() }, task_allowed: true, ..with_el("AXButton", "Send") };
    assert!(matches!(decide(&click_f, &click()), Decision::Ask { code: Code::RiskyLabel, allow_task: false, .. }));
    let paste = Facts { limits: Limits { task_allow: true, ..Limits::default() }, task_allowed: true, ..facts("com.apple.TextEdit") };
    assert!(matches!(decide(&paste, &key(&["cmd", "v"])), Decision::Ask { allow_task: false, .. }));
    assert_eq!(code_of(&decide(&paste, &key(&["cmd", "q"]))), Some(Code::KeySessionEnd));
    assert_eq!(code_of(&decide(&paste, &key(&["cmd", "delete"]))), Some(Code::KeyDeleteChord));
    let multi = Facts { limits: Limits { task_allow: true, ..Limits::default() }, task_allowed: true, ..with_el("AXTextArea", "Body") };
    assert_eq!(decide(&multi, &typed("a\nb")), Decision::Allow, "line breaks may be task-allowed");
    assert!(matches!(decide(&multi, &typed("plain")), Decision::Ask { allow_task: false, .. }), "plain text is not");
}

#[test]
fn task_keys_name_the_app_and_the_chord() {
    assert_eq!(task_key(&key(&["Return"]), "com.apple.Mail").as_deref(), Some("com.apple.mail|return"));
    assert_eq!(task_key(&key(&["return", "cmd"]), "com.apple.Mail").as_deref(), Some("com.apple.mail|cmd+return"));
    assert_eq!(task_key(&typed("a\nb"), "com.apple.Mail").as_deref(), Some("com.apple.mail|linebreak"));
    assert_eq!(task_key(&typed("ab"), "com.apple.Mail"), None);
    assert_eq!(task_key(&click(), "com.apple.Mail"), None);
}

// ----- action parsing -----

#[test]
fn actions_parse_and_every_bound_holds() {
    assert_eq!(Action::parse(&json!({"kind": "click", "element": 7})), Ok(Action::Click { element: 7 }));
    assert_eq!(Action::parse(&json!({"kind": "type", "text": "hi"})), Ok(Action::Type { element: None, text: "hi".into() }));
    assert_eq!(Action::parse(&json!({"kind": "key", "keys": ["cmd", "c"]})), Ok(Action::Key { keys: vec!["cmd".into(), "c".into()] }));
    assert_eq!(Action::parse(&json!({"kind": "key", "keys": [" "]})), Ok(Action::Key { keys: vec![" ".into()] }));
    assert_eq!(Action::parse(&json!("click")), Err(ParseError::NotObject));
    assert_eq!(Action::parse(&json!({"kind": "teleport"})), Err(ParseError::UnknownKind));
    assert_eq!(Action::parse(&json!({"kind": "click"})), Err(ParseError::Missing("element")));
    assert_eq!(Action::parse(&json!({"kind": "click", "element": 1, "extra": 1})), Err(ParseError::UnknownField("extra".into())));
    assert_eq!(Action::parse(&json!({"kind": "click", "element": "1"})), Err(ParseError::WrongType("element")));
    assert_eq!(Action::parse(&json!({"kind": "click", "element": 1_000_000})), Err(ParseError::OutOfRange("element")));
    assert_eq!(Action::parse(&json!({"kind": "look", "app": "a".repeat(201)})), Err(ParseError::TooLong("app")));
    assert_eq!(Action::parse(&json!({"kind": "look", "app": "a\nb"})), Err(ParseError::BadChars("app")));
    assert_eq!(Action::parse(&json!({"kind": "look", "app": "  "})), Err(ParseError::Missing("app")));
    assert_eq!(Action::parse(&json!({"kind": "type", "text": "a".repeat(1_000_001)})), Err(ParseError::TooLong("text")));
    assert!(Action::parse(&json!({"kind": "type", "text": "a".repeat(1_000_000)})).is_ok(), "the policy, not the parser, refuses 200000 to 1000000");
    assert_eq!(Action::parse(&json!({"kind": "key", "keys": ["a", "b", "c", "d", "e", "f", "g"]})), Err(ParseError::TooMany("keys")));
    assert_eq!(Action::parse(&json!({"kind": "key", "keys": []})), Err(ParseError::Missing("keys")));
    assert_eq!(Action::parse(&json!({"kind": "key", "keys": ["x".repeat(33)]})), Err(ParseError::TooLong("keys")));
    assert_eq!(Action::parse(&json!({"kind": "key", "keys": ["a\u{0}"]})), Err(ParseError::BadChars("keys")));
    assert_eq!(Action::parse(&json!({"kind": "scroll", "dy": 51})), Err(ParseError::OutOfRange("dy")));
    assert_eq!(Action::parse(&json!({"kind": "scroll", "dy": 0})), Err(ParseError::OutOfRange("dy")));
}

// ----- reachability -----

/// Codes that only the session produces (repeat guard, answers, binding, owner check, start card, unparsed action).
pub(crate) const SESSION_LEVEL: &[Code] = &[Code::SessionStart, Code::OwnerChanged, Code::PayloadChanged, Code::Declined, Code::NoAnswer, Code::BadAction, Code::RepeatStop, Code::DuplicateWrite, Code::NoWindow];

#[test]
fn every_policy_code_is_reachable_through_decide() {
    let mut seen = BTreeSet::new();
    let mut note = |d: Decision| {
        if let Some(c) = code_of(&d) {
            seen.insert(c.as_str());
        }
    };
    let nf = |f: Facts| f;
    note(decide(&nf(Facts { computer_enabled: false, ..facts("com.apple.Notes") }), &look("x")));
    note(decide(&nf(Facts { phase: Phase::Idle, ..facts("com.apple.Notes") }), &look("x")));
    note(decide(&nf(Facts { phase: Phase::Halted, ..facts("com.apple.Notes") }), &look("x")));
    note(decide(&nf(Facts { steps_used: 40, limits: capped(), ..with_el("AXButton", "Bold") }), &click()));
    note(decide(&nf(Facts { elapsed_ms: 700_000, limits: capped(), ..facts("com.apple.Notes") }), &look("x")));
    note(decide(&nf(Facts { declines: 3, ..facts("com.apple.Notes") }), &look("x")));
    note(decide(&with_el("AXTextArea", "Body"), &typed(&"a".repeat(MAX_TEXT_CHARS + 1))));
    note(decide(&nf(Facts { app: Some(AppFact { bundle_id: None, name: "x".into() }), ..Facts::default() }), &look("x")));
    note(decide(&facts("com.apple.Terminal"), &look("x")));
    note(decide(&facts("com.apple.Safari"), &look("x")));
    note(decide(&Facts { scope: vec![], ..facts("com.apple.Notes") }, &look("x")));
    note(decide(&Facts { snapshot: SnapState::None, ..with_el("AXButton", "x") }, &click()));
    note(decide(&with_el("AXSecureTextField", "x"), &typed("a")));
    note(decide(&with_el("AXButton", "Send"), &click()));
    note(decide(&with_el("AXButton", ""), &click()));
    note(decide(&with_el("AXButton", "\u{0420}ay"), &click()));
    note(decide(&with_el("AXButton", "Delete"), &click()));
    for keys in [&["cmd", "delete"][..], &["cmd", "q"], &["cmd", "space"], &["return"], &["cmd", "v"], &["cmd", "w"]] {
        note(decide(&facts("com.apple.TextEdit"), &key(keys)));
    }
    note(decide(&Facts { focused_secret: true, ..facts("com.apple.TextEdit") }, &key(&["a"])));
    note(decide(&with_el("AXTextArea", "x"), &typed("a\nb")));
    note(decide(&with_el("AXTextArea", "x"), &typed(&"a".repeat(2_001))));
    note(decide(&with_el("AXTextArea", "x"), &typed("a\u{7}")));
    note(decide(&with_el("AXTextArea", "x"), &typed("sk-abcdefghijklmnop1234")));
    note(decide(&with_el("AXTextArea", "x"), &typed("hello")));
    note(decide(&Facts { tainted: true, ..with_el("AXTextArea", "x") }, &typed("hello")));
    note(decide(&Facts { uncertain: true, ..with_el("AXButton", "x") }, &click()));
    note(decide(&Facts { snapshot: SnapState::GenerationChanged, ..with_el("AXButton", "x") }, &click()));
    note(decide(&locked(with_el("AXButton", "Count"), "org.example.orbit.screenfixture", "com.apple.TextEdit"), &click()));
    note(decide(&Facts { confirm_inputs: true, ..with_el("AXButton", "Count") }, &click()));
    note(decide(&Facts { root_dir: true, ..with_el("AXButton", "Count") }, &click()));
    note(decide(&Facts { cycle_stop: true, ..with_el("AXButton", "Count") }, &click()));
    assert_eq!(decide(&Facts { cycle_stop: true, ..facts("com.apple.Notes") }, &look("x")), Decision::Allow, "a look is never refused by the cycle guard");
    let reached: BTreeSet<&str> = seen;
    let missing: Vec<&str> = Code::ALL.iter().filter(|c| !SESSION_LEVEL.contains(c) && !reached.contains(c.as_str())).map(|c| c.as_str()).collect();
    assert!(missing.is_empty(), "codes that decide never returns: {missing:?}");
    let words: BTreeSet<&str> = Code::ALL.iter().map(|c| c.as_str()).collect();
    assert_eq!(words.len(), Code::ALL.len(), "code words are unique");
}

// ----- stage 5: fixture lock and live confirmation (ADR-053) -----

const FIXTURE: &str = "org.example.orbit.screenfixture";

/// `f` with the app set to `bundle` and the lock set to `lock`.
fn locked(f: Facts, lock: &str, bundle: &str) -> Facts {
    Facts { app: app(bundle), scope: vec![bundle.to_lowercase()], target_lock: Some(vec![lock.into()]), ..f }
}

#[test]
fn the_lock_refuses_a_non_fixture_app_before_any_ask() {
    // The app is in scope and would only ask. The lock denies first.
    for other in ["com.apple.TextEdit", "com.apple.Notes", "org.example.orbit.screenfixture2", "x"] {
        let f = locked(with_el("AXButton", "Send"), FIXTURE, other);
        assert_eq!(decide(&f, &click()), Decision::Deny { code: Code::TargetLocked }, "{other}");
        assert_eq!(decide(&locked(facts(other), FIXTURE, other), &look("x")), Decision::Deny { code: Code::TargetLocked }, "look {other}");
        assert_eq!(decide(&locked(facts(other), FIXTURE, other), &typed("hello")), Decision::Deny { code: Code::TargetLocked });
    }
}

#[test]
fn the_lock_lets_the_fixture_through_to_the_normal_rules() {
    let f = locked(with_el("AXButton", "Count"), FIXTURE, FIXTURE);
    assert_eq!(decide(&f, &click()), Decision::Allow);
    // Case does not matter for the bundle id.
    let g = locked(with_el("AXButton", "Count"), FIXTURE, "ORG.example.orbit.ScreenFixture");
    assert_eq!(decide(&g, &click()), Decision::Allow);
    // The older rules still apply on the fixture: a secure field is refused, a risky label asks.
    assert_eq!(decide(&locked(with_el("AXSecureTextField", "Password"), FIXTURE, FIXTURE), &typed("a")), Decision::Deny { code: Code::SecretField });
    assert_eq!(code_of(&decide(&locked(with_el("AXButton", "Send"), FIXTURE, FIXTURE), &click())), Some(Code::RiskyLabel));
}

#[test]
fn a_blocked_or_browser_app_keeps_its_own_code_under_the_lock() {
    assert_eq!(decide(&locked(facts("com.apple.Terminal"), FIXTURE, "com.apple.Terminal"), &look("x")), Decision::Deny { code: Code::AppBlocked });
    assert_eq!(decide(&locked(facts("com.apple.Safari"), FIXTURE, "com.apple.Safari"), &look("x")), Decision::Deny { code: Code::BrowserDenied });
}

#[test]
fn no_lock_means_no_target_locked_code() {
    assert_eq!(decide(&with_el("AXButton", "Count"), &click()), Decision::Allow);
}

#[test]
fn live_confirmation_asks_for_every_input_but_not_for_a_look() {
    let f = Facts { confirm_inputs: true, ..with_el("AXButton", "Count") };
    assert!(matches!(decide(&f, &click()), Decision::Ask { code: Code::LiveInput, allow_task: false, .. }));
    assert!(matches!(decide(&Facts { confirm_inputs: true, ..facts("com.apple.TextEdit") }, &key(&["a"])), Decision::Ask { code: Code::LiveInput, .. }));
    assert_eq!(decide(&Facts { confirm_inputs: true, ..facts("com.apple.TextEdit") }, &look("x")), Decision::Allow);
    // A per-task allow never covers it, even when the config allows task allows.
    let limits = Limits { task_allow: true, ..Limits::default() };
    let g = Facts { confirm_inputs: true, limits, task_allowed: true, ..facts("com.apple.TextEdit") };
    assert!(matches!(decide(&g, &key(&["return"])), Decision::Ask { code: Code::RiskyKey, allow_task: false, .. }), "a task allow no longer covers it");
    assert!(matches!(decide(&Facts { limits, task_allowed: true, confirm_inputs: true, ..with_el("AXButton", "Count") }, &click()), Decision::Ask { code: Code::LiveInput, allow_task: false, .. }));
    // Without the flag, the old rules hold.
    assert_eq!(decide(&with_el("AXButton", "Count"), &click()), Decision::Allow);
}

// ----- stage 6: an approved chat (ADR-055) -----

fn approved(f: Facts) -> Facts {
    Facts { chat_approved: true, ..f }
}

#[test]
fn an_approved_chat_requires_fresh_consent_for_consequential_inputs() {
    for label in ["Send", "Pay now", "Delete", "Move to Trash", "Erase disk", "Empty Trash"] {
        assert!(matches!(decide(&approved(with_el("AXButton", label)), &click()),
            Decision::Ask { code: Code::RiskyLabel, allow_task: false, .. }), "{label}");
    }
    assert_eq!(decide(&approved(with_el("AXTextArea", "Body")), &typed("hello")), Decision::Allow);
    assert!(matches!(decide(&approved(with_el("AXTextArea", "Body")), &typed("hello\nworld")),
        Decision::Ask { code: Code::MultilineText, allow_task: false, .. }));
    let out_of_scope = Facts { scope: vec!["other".into()], confirm_inputs: true, ..approved(with_el("AXButton", "Send")) };
    assert!(matches!(decide(&out_of_scope, &click()), Decision::Ask { code: Code::RiskyLabel, allow_task: false, .. }));
    assert!(matches!(decide(&approved(Facts { tainted: true, ..with_el("AXTextArea", "x") }), &typed("hi")),
        Decision::Ask { code: Code::TaintedInput, allow_task: false, .. }));
    // Not approved: the old asks and refusals hold.
    assert!(matches!(decide(&with_el("AXButton", "Send"), &click()), Decision::Ask { code: Code::RiskyLabel, .. }));
    assert_eq!(decide(&with_el("AXButton", "Delete"), &click()), Decision::Deny { code: Code::DeleteRefused });
}

#[test]
fn an_approved_chat_still_refuses_secure_fields_secrets_blocked_apps_and_session_keys() {
    assert_eq!(decide(&approved(with_el("AXSecureTextField", "x")), &typed("a")), Decision::Deny { code: Code::SecretField });
    assert_eq!(decide(&approved(with_el("AXTextField", "Password")), &typed("a")), Decision::Deny { code: Code::SecretField });
    assert_eq!(decide(&approved(with_el("AXTextArea", "x")), &typed("sk-abcdefghijklmnop1234")), Decision::Deny { code: Code::TextLooksSecret });
    for b in ["com.apple.keychainaccess", "com.1password.1password", "com.apple.SecurityAgent", "com.apple.systempreferences", "dev.orbit.app"] {
        assert_eq!(decide(&approved(facts(b)), &look("x")), Decision::Deny { code: Code::AppBlocked }, "{b}");
    }
    assert_eq!(decide(&approved(facts("com.apple.TextEdit")), &key(&["cmd", "q"])), Decision::Deny { code: Code::KeySessionEnd });
    assert_eq!(decide(&approved(Facts { steps_used: 40, limits: capped(), ..with_el("AXButton", "Bold") }), &click()), Decision::Deny { code: Code::StepCap });
}

#[test]
fn an_approved_chat_may_use_a_terminal_and_a_browser_but_only_then() {
    for b in ["com.apple.Terminal", "com.googlecode.iterm2", "com.apple.dt.Xcode", "com.apple.Safari", "com.google.Chrome"] {
        assert_eq!(decide(&approved(facts(b)), &look("x")), Decision::Allow, "{b}");
        assert!(matches!(decide(&facts(b), &look("x")), Decision::Deny { .. }), "{b} without approval");
    }
}

// ----- open (ADR-059) -----

fn open(app: &str) -> Action {
    Action::Open { app: app.into() }
}

#[test]
fn open_of_an_app_that_is_not_running_needs_an_approved_chat_and_a_name_that_is_not_blocked() {
    let base = Facts { phase: Phase::Active, ..Facts::default() };
    let approved = Facts { chat_approved: true, ..base.clone() };
    // Not approved (dry run, read-only): no identity, no launch.
    assert_eq!(code_of(&decide(&base, &open("Brave Browser"))), Some(Code::AppNoIdentity));
    // Approved: any name that is not hard-blocked runs with no ask. A browser or a terminal is allowed.
    for ok in ["Brave Browser", "com.brave.Browser", "Finder", "Terminal"] {
        assert_eq!(code_of(&decide(&approved, &open(ok))), None, "{ok}");
    }
    // Hard-blocked names and ids stay refused for an approved chat.
    for blocked in ["System Settings", "Keychain Access", "com.apple.systempreferences", "dev.orbit.app", "1Password"] {
        assert_eq!(code_of(&decide(&approved, &open(blocked))), Some(Code::AppBlocked), "{blocked}");
    }
    // A look at an app with no identity stays refused.
    assert_eq!(code_of(&decide(&approved, &look("Brave Browser"))), Some(Code::AppNoIdentity));
}

#[test]
fn the_open_action_refuses_a_path_a_flag_and_a_symbol_at_parse_time() {
    for bad in ["/Applications/Safari.app", "-n", "a;b", "~/x"] {
        assert_eq!(Action::parse(&json!({"kind":"open","app":bad})), Err(ParseError::BadApp), "{bad}");
    }
    assert_eq!(Action::parse(&json!({"kind":"open","app":" Brave Browser "})), Ok(Action::Open { app: "Brave Browser".into() }));
    assert!(Action::parse(&json!({"kind":"look","app":"/x"})).is_ok(), "look is unchanged");
}

#[test]
fn unknown_chords_and_return_still_require_individual_consent() {
    let f = Facts { chat_approved: true, ..facts("com.apple.finder") };
    for keys in [&["cmd", "shift", "l"][..], &["cmd", "l"], &["return"]] {
        let d = decide(&f, &key(keys));
        assert!(matches!(d, Decision::Ask { code: Code::KeyUnknownChord | Code::RiskyKey, allow_task: false, .. }), "{keys:?}: {d:?}");
    }
}
