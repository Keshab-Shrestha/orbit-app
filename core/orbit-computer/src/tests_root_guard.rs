//! Root guard tests (ADR-055): table driven, with look-alikes that must not match.
use crate::action::Action;
use crate::driver::{FakeApp, FakeDriver, FakeElement, FakeSpec, FakeWindow};
use crate::policy::{Code, Decision, Facts, decide};
use crate::root_guard::*;
use crate::session::{Answer, Config, ManualClock, Session, Verdict};

#[test]
fn root_targets_are_refused() {
    let hits: &[(&str, Option<&str>)] = &[
        ("", Some("/")),
        ("x", Some("/System")),
        ("x", Some("/System/Library/CoreServices")),
        ("x", Some("/Library")),
        ("x", Some("/library/Preferences")),
        ("x", Some("/usr/local/bin")),
        ("x", Some("/bin")),
        ("x", Some("/sbin/")),
        ("x", Some("/private/var/db")),
        ("x", Some("/etc/hosts")),
        ("x", Some("/var/log")),
        ("x", Some("/opt/homebrew")),
        ("x", Some("/cores")),
        ("x", Some("/dev/null")),
        ("x", Some("file:///System/Library/")),
        ("x", Some("file://localhost/usr/bin")),
        ("x", Some("/Users/x/../../System")),
        ("x", Some("/usr//bin/./x")),
        ("x", Some("/%53ystem/Library")),
        ("x", Some("/Volumes/Macintosh HD")),
        ("x", Some("/Volumes/Macintosh HD/System/Library")),
        ("x", Some("/System/Volumes/Data/Library/Caches")),
        ("Macintosh HD", None),
        ("System", None),
        ("library", None),
        ("usr", None),
        ("bin", None),
        ("sbin", None),
        ("Private", None),
        ("etc", None),
        ("var", None),
        ("  System  ", None),
        ("/System/Library", None),
        ("Library", Some("")),
        ("/usr/bin", Some("/Users/x/Documents")),
    ];
    for (title, path) in hits {
        assert!(is_root_dir_target(title, *path), "{title:?} {path:?}");
    }
}

#[test]
fn look_alikes_are_allowed() {
    let ok: &[(&str, Option<&str>)] = &[
        ("Library", Some("/Users/x/Library")),
        ("Library", Some("file:///Users/x/Library/Fonts")),
        ("System design.pdf", None),
        ("System design.pdf", Some("/Users/x/Documents/System design.pdf")),
        ("System Settings", None),
        ("Systems", None),
        ("Library Notes", None),
        ("usr-notes", None),
        ("Documents", None),
        ("", None),
        ("x", Some("/Volumes")),
        ("x", Some("/Volumes/USB Stick/System")),
        ("x", Some("/Users/x/usr/bin")),
        ("x", Some("/libraryfoo")),
        ("x", Some("/variable/x")),
        ("x", Some("/System/Volumes/Data/Users/x")),
        ("x", Some("/Applications")),
        ("x", Some("https://example.com/System")),
        ("x", Some("relative/System")),
    ];
    for (title, path) in ok {
        assert!(!is_root_dir_target(title, *path), "{title:?} {path:?}");
    }
}

#[test]
fn a_snapshot_with_any_root_path_is_a_root_target() {
    assert!(snapshot_is_root("Docs", &["/Users/x".into(), "/etc".into()]));
    assert!(!snapshot_is_root("Library", &["/Users/x/Library".into()]));
    assert!(snapshot_is_root("Library", &[]));
}

#[test]
fn typed_roots_and_dangerous_commands_are_refused() {
    for t in [
        "/System/Library", "/Library", "/usr/bin/env", "/bin/sh", "/sbin/reboot", "/private/etc", "/etc/hosts", "/var/log", "/USR/bin",
        "sudo ls", "sudo rm x", "  sudo whoami", "sudo", "rm -rf /", "rm -rf /*", "rm -rf /usr", "rm -fr /System/Library", "rm -r -f /etc",
        "ls\n/etc/passwd", "\"/usr/bin\"", "rm -rf / --no-preserve-root",
    ] {
        assert!(typed_text_is_root_command(t), "{t:?}");
    }
    for t in [
        "hello", "/", "/ search", "/Users/x/Library", "/Users/x/usr", "~/Library", "pseudo code", "sudoku", "rm -rf /Users/x/tmp",
        "rm file.txt", "/libraryfoo", "the /usr directory", "cd Library", "a/System",
    ] {
        assert!(!typed_text_is_root_command(t), "{t:?}");
    }
}

fn typed(text: &str) -> Action {
    Action::Type { element: Some(1), text: text.into() }
}

#[test]
fn typing_a_root_command_is_a_hard_denial_even_for_an_approved_chat() {
    let f = Facts { chat_approved: true, ..Facts::default() };
    for f in [Facts::default(), f] {
        assert_eq!(decide(&f, &typed("sudo rm x")), Decision::Deny { code: Code::RootDir });
    }
}

#[test]
fn a_root_window_denies_every_input() {
    let f = Facts { root_dir: true, chat_approved: true, ..Facts::default() };
    assert_eq!(decide(&f, &Action::Click { element: 1 }), Decision::Deny { code: Code::RootDir });
    assert_eq!(decide(&f, &Action::Key { keys: vec!["a".into()] }), Decision::Deny { code: Code::RootDir });
}

fn finder_spec(title: &str, path: Option<&str>) -> FakeSpec {
    FakeSpec {
        apps: vec![FakeApp { bundle_id: Some("com.apple.finder".into()), name: "Finder".into(), pid: 5 }],
        windows: vec![FakeWindow {
            app: "com.apple.finder".into(),
            window_id: 7,
            owner: None,
            elements: vec![FakeElement { id: 1, role: "AXButton".into(), label: "Open".into(), frame: None }],
            focused: None,
            title: title.into(),
            path: path.map(str::to_owned),
            texts: vec![],
        }],
        script: vec![],
    }
}

fn started() -> Session {
    let mut s = Session::new(Config::default(), Box::new(ManualClock::default()));
    s.request_start("s1", "g", &["com.apple.finder".to_owned()]).unwrap();
    s.answer_start(Answer::Allow);
    s
}

#[test]
fn a_look_at_a_root_window_is_refused_and_leaves_no_snapshot() {
    for (title, path) in [("Macintosh HD", None), ("Docs", Some("/usr/lib"))] {
        let mut d = FakeDriver::plain(finder_spec(title, path));
        let mut s = started();
        let r = s.step(&Action::Look { app: "Finder".into(), window_id: None }, &mut d, &mut |_| Answer::NoAnswer);
        assert_eq!((r.verdict, r.code), (Verdict::Denied, "ROOT_DIR"), "{title}");
        assert!(r.elements.is_empty());
        let c = s.step(&Action::Click { element: 1 }, &mut d, &mut |_| Answer::Allow);
        assert_eq!(c.verdict, Verdict::Denied);
        assert_eq!(d.input_calls(), 0, "nothing reached the driver");
    }
}

#[test]
fn a_user_folder_named_library_is_looked_at_when_the_path_is_known() {
    let mut d = FakeDriver::plain(finder_spec("Library", Some("/Users/x/Library")));
    let mut s = started();
    let r = s.step(&Action::Look { app: "Finder".into(), window_id: None }, &mut d, &mut |_| Answer::NoAnswer);
    assert_eq!(r.verdict, Verdict::Allowed);
}
