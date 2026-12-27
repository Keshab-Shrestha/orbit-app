//! Schema 15 (ADR-076): apps and their notes. Every folder is a temp folder.
use super::*;
use std::sync::Mutex as StdMutex;
use tempfile::TempDir;

type Log = Arc<StdMutex<Vec<Change>>>;

fn open() -> (TempDir, Store, Log) {
    let dir = tempfile::tempdir().unwrap();
    let log: Log = Arc::default();
    let sink = log.clone();
    let store = Store::open(dir.path(), Arc::new(move |c| sink.lock().unwrap().push(c))).unwrap();
    (dir, store, log)
}

const PAGE: &str = "<!doctype html><title>t</title><button id=b>Go</button><script>document.getElementById('b').onclick=()=>orbit.storage.set('k','v')</script>";

fn new_app(name: &str) -> NewApp {
    NewApp { name: name.to_owned(), description: "A small app.".to_owned(), html: PAGE.to_owned(), kind: AppKind::Html, can_ask: false }
}

const SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#369"/><text x="1" y="6" font-size="3">button=ok</text></svg>"##;

fn typed(name: &str, kind: AppKind, text: &str) -> NewApp {
    NewApp { name: name.to_owned(), description: "A shown artifact.".to_owned(), html: text.to_owned(), kind, can_ask: false }
}

fn code(err: Error) -> &'static str {
    match err {
        Error::Rejected { code, .. } | Error::Conflict { code, .. } => code,
        Error::Invalid { field, .. } => field,
        Error::NotFound { what } => what,
        other => panic!("unexpected error {other:?}"),
    }
}

#[test]
fn a_page_that_reaches_outside_is_refused_and_a_plain_page_is_not() {
    assert!(check_page(PAGE).is_ok());
    assert!(check_page("<p>See https://example.com in the text</p>").is_ok(), "an address in plain text is fine");
    for bad in [
        r#"<script src="https://cdn.example/x.js"></script>"#,
        r#"<img src='//cdn.example/x.png'>"#,
        r#"<link rel=stylesheet href = "http://x/y.css">"#,
        "<style>@import url(https://x/y.css);</style>",
        "<script>FETCH ('/x')</script>",
        "<script>new XMLHttpRequest()</script>",
        "<script>new WebSocket('ws://x')</script>",
        "<script>navigator.sendBeacon('/x')</script>",
        r#"<form action="/post"></form>"#,
        r#"<meta http-equiv="refresh" content="0;url=/x">"#,
    ] {
        assert_eq!(code(check_page(bad).unwrap_err()), "app_reaches_outside", "{bad}");
    }
    assert_eq!(code(check_page("   ").unwrap_err()), "html");
    assert_eq!(code(check_page(&"a".repeat(APP_HTML_MAX_BYTES + 1)).unwrap_err()), "html");
}

#[test]
fn an_app_is_made_listed_read_changed_and_removed_with_notices() {
    let (_dir, s, log) = open();
    let a = s.create_app(new_app("Habit Tracker!")).unwrap();
    assert_eq!(a.id, "habit-tracker");
    assert_eq!((a.version, a.can_ask), (1, false));
    let b = s.create_app(new_app("Habit Tracker!")).unwrap();
    assert_eq!(b.id, "habit-tracker-2");
    assert_eq!(s.list_apps().unwrap().len(), 2);
    assert_eq!(s.get_app_page(&a.id).unwrap().html, PAGE);

    let updated = s
        .update_app(&a.id, AppUpdate { name: "Habits".into(), description: "New.".into(), html: format!("{PAGE}<!-- v2 -->"), can_ask: true })
        .unwrap();
    assert_eq!((updated.version, updated.can_ask, updated.name.as_str()), (2, true, "Habits"));
    assert_eq!(updated.id, a.id, "an update keeps the id");

    s.delete_app(&a.id).unwrap();
    assert_eq!(code(s.get_app(&a.id).unwrap_err()), "app");
    assert_eq!(code(s.delete_app(&a.id).unwrap_err()), "app");
    let kinds: Vec<_> = log.lock().unwrap().iter().filter(|c| c.collection == Collection::Apps).map(|c| c.kind).collect();
    assert_eq!(kinds, [ChangeKind::Created, ChangeKind::Created, ChangeKind::Updated, ChangeKind::Deleted]);
}

#[test]
fn bad_input_is_refused_and_no_app_is_made() {
    let (_dir, s, _log) = open();
    assert_eq!(code(s.create_app(new_app("")).unwrap_err()), "name");
    assert_eq!(code(s.create_app(new_app(&"n".repeat(APP_NAME_MAX + 1))).unwrap_err()), "name");
    let mut bad = new_app("X");
    bad.description = String::new();
    assert_eq!(code(s.create_app(bad).unwrap_err()), "description");
    let mut bad = new_app("X");
    bad.html = "<script>fetch('/x')</script>".into();
    assert_eq!(code(s.create_app(bad).unwrap_err()), "app_reaches_outside");
    assert_eq!(code(s.get_app("../etc").unwrap_err()), "id");
    assert_eq!(code(s.get_app("Upper").unwrap_err()), "id");
    assert!(s.list_apps().unwrap().is_empty());
}

#[test]
fn the_app_limit_holds() {
    let (_dir, s, _log) = open();
    for n in 0..MAX_APPS {
        s.create_app(new_app(&format!("App {n}"))).unwrap();
    }
    assert_eq!(code(s.create_app(new_app("One more")).unwrap_err()), "too_many_apps");
}

#[test]
fn notes_are_kept_per_app_limited_and_deleted_with_the_app() {
    let (_dir, s, _log) = open();
    let a = s.create_app(new_app("A")).unwrap();
    let b = s.create_app(new_app("B")).unwrap();
    assert_eq!(s.app_note_get(&a.id, "k").unwrap(), None);
    s.app_note_set(&a.id, "k", "one").unwrap();
    s.app_note_set(&a.id, "k", "two").unwrap();
    s.app_note_set(&a.id, "j", "x").unwrap();
    assert_eq!(s.app_note_get(&a.id, "k").unwrap().as_deref(), Some("two"));
    assert_eq!(s.app_note_get(&b.id, "k").unwrap(), None, "no other app's data");
    assert_eq!(s.app_note_keys(&a.id).unwrap(), ["j", "k"]);
    s.app_note_remove(&a.id, "j").unwrap();
    s.app_note_remove(&a.id, "missing").unwrap();
    assert_eq!(s.app_note_keys(&a.id).unwrap(), ["k"]);

    assert_eq!(code(s.app_note_set(&a.id, "", "v").unwrap_err()), "key");
    assert_eq!(code(s.app_note_set(&a.id, &"k".repeat(APP_NOTE_KEY_MAX + 1), "v").unwrap_err()), "key");
    assert_eq!(code(s.app_note_set(&a.id, "big", &"v".repeat(APP_NOTE_VALUE_MAX_BYTES + 1)).unwrap_err()), "value");
    assert_eq!(code(s.app_note_set("gone", "k", "v").unwrap_err()), "app");

    // 64 notes is the most; a 65th key is refused but an existing key may change.
    let c = s.create_app(new_app("C")).unwrap();
    for n in 0..APP_NOTES_MAX {
        s.app_note_set(&c.id, &format!("k{n}"), "v").unwrap();
    }
    assert_eq!(code(s.app_note_set(&c.id, "extra", "v").unwrap_err()), "too_many_notes");
    s.app_note_set(&c.id, "k0", "changed").unwrap();

    // The total size is limited too: 15 values of 16 KB fit; a 16th (with its key) goes over 256 KB.
    let d = s.create_app(new_app("D")).unwrap();
    let big = "v".repeat(APP_NOTE_VALUE_MAX_BYTES);
    for n in 0..15 {
        s.app_note_set(&d.id, &format!("b{n:02}"), &big).unwrap();
    }
    assert_eq!(code(s.app_note_set(&d.id, "b15", &big).unwrap_err()), "notes_too_big");

    s.delete_app(&a.id).unwrap();
    let left: i64 = s.lock().query_row("SELECT COUNT(*) FROM app_notes WHERE app_id = ?1", [&a.id], |r| r.get(0)).unwrap();
    assert_eq!(left, 0, "the notes go with the app");
}

fn upd(n: u32) -> AppUpdate {
    AppUpdate { name: "T".into(), description: "d".into(), html: format!("{PAGE}<!-- v{n} -->"), can_ask: false }
}

#[test]
fn every_create_and_update_keeps_a_version_and_only_the_last_20_stay() {
    let (_dir, s, _log) = open();
    let a = s.create_app_from(new_app("T"), AppSource::Agent).unwrap();
    let v = s.list_app_versions(&a.id).unwrap();
    assert_eq!((v.len(), v[0].version, v[0].source, v[0].current), (1, 1, AppSource::Agent, true));
    for n in 2..=21 {
        s.update_app_from(&a.id, upd(n), AppSource::Agent).unwrap();
    }
    let v = s.list_app_versions(&a.id).unwrap();
    assert_eq!(v.len() as i64, APP_VERSIONS_KEPT);
    assert_eq!((v[0].version, v[0].current, v[19].version, v[19].current), (21, true, 2, false), "newest first; version 1 is pruned");
    assert_eq!(code(s.get_app_version(&a.id, 1).unwrap_err()), "version");
    assert!(s.get_app_version(&a.id, 2).unwrap().html.ends_with("<!-- v2 -->"));
    assert_eq!(s.get_app(&a.id).unwrap().version, 21);
}

#[test]
fn a_restore_makes_a_new_version_with_the_old_page_and_checks_the_page() {
    let (_dir, s, _log) = open();
    let a = s.create_app(new_app("T")).unwrap();
    s.update_app_from(&a.id, upd(2), AppSource::Agent).unwrap();
    let back = s.restore_app(&a.id, 1).unwrap();
    assert_eq!(back.version, 3, "a restore is a new version");
    assert_eq!(s.get_app_page(&a.id).unwrap().html, PAGE);
    let v = s.list_app_versions(&a.id).unwrap();
    assert_eq!((v[0].version, v[0].source, v[0].current), (3, AppSource::Restore, true));
    assert_eq!(v[2].source, AppSource::Owner);
    assert_eq!(code(s.restore_app(&a.id, 9).unwrap_err()), "version");
    assert_eq!(code(s.restore_app("gone", 1).unwrap_err()), "app");
    // A kept page that fails the check today is refused on restore, and nothing changes.
    s.lock().execute("UPDATE app_versions SET html = '<script>fetch(1)</script>' WHERE app_id = ?1 AND version = 2", [&a.id]).unwrap();
    assert_eq!(code(s.restore_app(&a.id, 2).unwrap_err()), "app_reaches_outside");
    assert_eq!(s.get_app(&a.id).unwrap().version, 3);
    assert_eq!(s.list_app_versions(&a.id).unwrap().len(), 3);
}

#[test]
fn a_refused_update_keeps_no_version_and_a_schema_30_file_gets_one_version_per_app() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    {
        let old = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..30]).unwrap();
        for (id, v) in [("a", 3), ("b", 1)] {
            old.lock()
                .execute("INSERT INTO apps (id, name, description, html, can_ask, version, created_at, updated_at) VALUES (?1, 'N', 'd', '<p>x</p>', 1, ?2, 1, 5)", rusqlite::params![id, v])
                .unwrap();
        }
    }
    let s = Store::open(dir.path(), noop).unwrap();
    assert!(dir.path().join(format!("{DB_FILE}.pre-v30")).exists());
    let a = s.list_app_versions("a").unwrap();
    assert_eq!((a.len(), a[0].version, a[0].source, a[0].can_ask, a[0].saved_at, a[0].current), (1, 3, AppSource::Agent, true, 5, true));
    assert_eq!(s.list_app_versions("b").unwrap().len(), 1);
    let mut bad = upd(2);
    bad.html = "<script>fetch('/x')</script>".into();
    assert_eq!(code(s.update_app_from("a", bad, AppSource::Agent).unwrap_err()), "app_reaches_outside");
    assert_eq!((s.get_app("a").unwrap().version, s.list_app_versions("a").unwrap().len()), (3, 1));
    s.delete_app("a").unwrap();
    let left: i64 = s.lock().query_row("SELECT COUNT(*) FROM app_versions WHERE app_id = 'a'", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0, "the versions go with the app");
}

// ADR-177. Artifacts of the kinds `markdown` and `svg` are shown and never run.

#[test]
fn an_svg_that_runs_code_or_reaches_outside_is_refused_and_a_plain_one_is_not() {
    assert!(check_content(AppKind::Svg, SVG).is_ok(), "text like button=ok is not an event attribute");
    for bad in [
        r#"<svg><script>alert(1)</script></svg>"#,
        r#"<svg onload="x()"></svg>"#,
        "<svg>\n<rect\n  onclick = 'x()'/></svg>",
        r#"<svg><foreignObject><div/></foreignObject></svg>"#,
        r#"<svg><image href="https://x/y.png"/></svg>"#,
        r#"<svg><image xlink:href='//x/y.png'/></svg>"#,
        r#"<svg><a href="javascript:x()"><rect/></a></svg>"#,
        r#"<svg><style>.a{fill:url(https://x/y)}</style></svg>"#,
        r#"<svg><style>@import "x";</style></svg>"#,
        r#"<svg><iframe src="data:text/html,x"/></svg>"#,
    ] {
        assert_eq!(code(check_content(AppKind::Svg, bad).unwrap_err()), "app_reaches_outside", "{bad}");
    }
    assert_eq!(code(check_content(AppKind::Svg, "   ").unwrap_err()), "html");
    assert_eq!(code(check_content(AppKind::Svg, "<p>not an image</p>").unwrap_err()), "html");
    assert_eq!(code(check_content(AppKind::Svg, &format!("<svg>{}</svg>", "a".repeat(APP_HTML_MAX_BYTES))).unwrap_err()), "html");
}

#[test]
fn markdown_needs_text_and_a_size_limit_only() {
    assert!(check_content(AppKind::Markdown, "# Notes\n\n- one\n- <script>shown as text</script>\n").is_ok());
    assert_eq!(code(check_content(AppKind::Markdown, "  \n").unwrap_err()), "html");
    assert_eq!(code(check_content(AppKind::Markdown, &"a".repeat(APP_HTML_MAX_BYTES + 1)).unwrap_err()), "html");
}

#[test]
fn an_artifact_keeps_its_kind_through_update_versions_and_restore() {
    let (_dir, s, _log) = open();
    let note = s.create_app_from(typed("Meeting notes", AppKind::Markdown, "# Monday\n\n- plan"), AppSource::Agent).unwrap();
    assert_eq!(note.kind, AppKind::Markdown);
    let pic = s.create_app_from(typed("Logo", AppKind::Svg, SVG), AppSource::Agent).unwrap();
    assert_eq!((pic.kind, pic.id.as_str()), (AppKind::Svg, "logo"));

    // An update is checked as the kind of the artifact: an SVG update with a script is refused, Markdown text is not checked as HTML.
    let update = |html: &str| AppUpdate { name: "Meeting notes".into(), description: "Updated.".into(), html: html.into(), can_ask: false };
    let v2 = s.update_app(&note.id, update("# Tuesday\n\nSee https://example.com and <script>x</script>")).unwrap();
    assert_eq!((v2.kind, v2.version), (AppKind::Markdown, 2));
    let bad = AppUpdate { name: "Logo".into(), description: "x".into(), html: "<svg><script/></svg>".into(), can_ask: false };
    assert_eq!(code(s.update_app(&pic.id, bad).unwrap_err()), "app_reaches_outside");

    // Versions and restore carry the kind.
    let versions = s.list_app_versions(&note.id).unwrap();
    assert!(versions.iter().all(|v| v.kind == AppKind::Markdown));
    assert_eq!(s.get_app_version(&note.id, 1).unwrap().kind, AppKind::Markdown);
    let restored = s.restore_app(&note.id, 1).unwrap();
    assert_eq!((restored.kind, restored.version), (AppKind::Markdown, 3));
    assert!(s.get_app_page(&note.id).unwrap().html.contains("# Monday"));

    // The list says the kind. An artifact that was made with no kind is html.
    let kinds: Vec<_> = s.list_apps().unwrap().into_iter().map(|a| (a.id, a.kind)).collect();
    assert!(kinds.contains(&("logo".to_owned(), AppKind::Svg)));
    assert_eq!(s.create_app(new_app("Plain")).unwrap().kind, AppKind::Html);
}

#[test]
fn a_new_app_without_a_kind_is_html_in_json() {
    let new: NewApp = serde_json::from_str(r#"{"name":"Old","description":"d","html":"<p>x</p>"}"#).unwrap();
    assert_eq!(new.kind, AppKind::Html);
    let typed: NewApp = serde_json::from_str(r##"{"name":"N","description":"d","html":"# x","kind":"markdown"}"##).unwrap();
    assert_eq!(typed.kind, AppKind::Markdown);
    assert!(serde_json::from_str::<NewApp>(r#"{"name":"N","description":"d","html":"x","kind":"pdf"}"#).is_err());
}
