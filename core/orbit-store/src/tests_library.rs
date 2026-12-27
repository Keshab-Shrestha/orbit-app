//! Schema 5 (ADR-027): migration from a schema 4 file, project notes, plugin definitions, and the read-only readers.
//! Every folder is a temp folder. Nothing here touches the owner's skills or projects.
use super::*;
use serde_json::json;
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

fn agent(s: &Store, name: &str) -> Agent {
    s.create_agent(serde_json::from_value(json!({"name": name, "role": "Tester"})).unwrap()).unwrap()
}

fn new_plugin(name: &str, source: &str) -> NewPlugin {
    serde_json::from_value(json!({"kind": "mcp", "name": name, "source": source})).unwrap()
}

fn invalid_field(err: Error) -> &'static str {
    match err {
        Error::Invalid { field, .. } => field,
        other => panic!("expected Invalid, got {other:?}"),
    }
}

#[test]
fn a_schema_4_file_moves_to_schema_5_with_a_backup_and_keeps_its_data() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    let a = {
        let v4 = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..4]).unwrap();
        assert_eq!(v4.schema_version().unwrap(), 4);
        super::tests_tier::old_agent(&v4, "Pip")
    };
    let s = Store::open(dir.path(), noop.clone()).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    assert_eq!(s.get_agent(&a.id).unwrap(), a);
    assert!(s.list_plugins().unwrap().is_empty());
    assert!(s.project_meta().unwrap().is_empty());
    let backup = dir.path().join(format!("{DB_FILE}.pre-v4"));
    assert_eq!(std::fs::metadata(&backup).unwrap().permissions().mode() & 0o777, 0o600);
    let b = rusqlite::Connection::open(&backup).unwrap();
    let has = |name: &str| b.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = ?1", [name], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!((has("plugins"), has("project_meta"), has("agents")), (0, 0, 1), "the backup is a schema 4 file");
    drop(s);
    assert!(matches!(Store::open_with(dir.path(), noop, &MIGRATIONS[..4]), Err(Error::SchemaTooNew { found: LATEST_SCHEMA_VERSION, known: 4 })));
}

#[test]
fn project_notes_hold_sources_and_a_remote_address_and_nothing_else() {
    let (_dir, s, log) = open();
    let meta = s.set_project_sources("proj-1", &["~/Documents/notes".into(), "/Users/x/docs".into()]).unwrap();
    assert_eq!(meta.sources, ["~/Documents/notes", "/Users/x/docs"]);
    assert_eq!(meta.remote_url, None);
    let meta = s.set_project_remote_url("proj-1", Some("https://example.com/me/site.git")).unwrap();
    assert_eq!(meta.remote_url.as_deref(), Some("https://example.com/me/site.git"));
    assert_eq!(meta.sources.len(), 2, "a new remote keeps the sources");
    assert_eq!(s.set_project_remote_url("proj-1", None).unwrap().remote_url, None);
    assert_eq!(s.project_meta().unwrap()["proj-1"].sources.len(), 2);
    // Order is kept and a replace drops the old rows.
    assert_eq!(s.set_project_sources("proj-1", &["/b".into(), "/a".into()]).unwrap().sources, ["/b", "/a"]);
    assert_eq!(s.set_project_sources("proj-1", &[]).unwrap().sources, Vec::<String>::new());
    assert!(log.lock().unwrap().iter().all(|c| c.collection == Collection::Projects && c.id.as_deref() == Some("proj-1")));
    s.forget_project("proj-1").unwrap();
    assert!(s.project_meta().unwrap().is_empty());
    s.forget_project("proj-1").unwrap(); // forgetting twice is fine
}

#[test]
fn project_notes_refuse_bad_input() {
    let (_dir, s, _) = open();
    for bad in ["relative/path", "", "/a/../b", "~/x/..", "/a\u{0}b"] {
        assert_eq!(invalid_field(s.set_project_sources("p", &[bad.into()]).unwrap_err()), "sources", "{bad:?}");
    }
    assert_eq!(invalid_field(s.set_project_sources("p", &["/a".into(), "/a".into()]).unwrap_err()), "sources");
    let many: Vec<String> = (0..21).map(|i| format!("/f{i}")).collect();
    assert_eq!(invalid_field(s.set_project_sources("p", &many).unwrap_err()), "sources");
    for bad in ["p/q", "p q", ""] {
        assert_eq!(invalid_field(s.set_project_sources(bad, &[]).unwrap_err()), "id");
    }
    for bad in ["ftp://x/y", "not a url", "https://me:secret@example.com/x.git", "https://example-token@example.com/x.git", "ssh://user%3Apass@example.com/x.git", "https://example.com/a b"] {
        assert_eq!(invalid_field(s.set_project_remote_url("p", Some(bad)).unwrap_err()), "remoteUrl", "{bad}");
    }
    for ok in ["git@github.com:me/site.git", "ssh://git@example.com/me/site.git", "http://localhost:3000/x"] {
        s.set_project_remote_url("p", Some(ok)).unwrap();
    }
    assert!(s.project_meta().unwrap().get("p").is_some_and(|m| m.sources.is_empty()), "a refused call changed nothing");
}

#[test]
fn a_plugin_has_the_documented_defaults_and_an_honest_status() {
    let (_dir, s, log) = open();
    let p = s.create_plugin(new_plugin("files", "npx -y some-server --read-only")).unwrap();
    assert_eq!((p.enabled, p.trusted, p.status), (false, false, PluginStatus::Off));
    assert_eq!((p.detail, p.tools.len(), p.agent_ids.len()), (None, 0, 0));
    let on = s.update_plugin(&p.id, serde_json::from_value(json!({"enabled": true})).unwrap()).unwrap();
    assert_eq!(on.status, PluginStatus::Untested, "no test ran, so never ready");
    assert!(on.detail.as_deref().is_some_and(|d| d.contains("Not tested yet")));
    let trusted = s.update_plugin(&p.id, serde_json::from_value(json!({"trusted": true})).unwrap()).unwrap();
    assert!(trusted.enabled && trusted.trusted, "a missing field stays");
    assert_eq!(s.get_plugin(&p.id).unwrap(), trusted);
    assert_eq!(s.list_plugins().unwrap(), vec![trusted]);
    s.delete_plugin(&p.id).unwrap();
    assert!(matches!(s.delete_plugin(&p.id), Err(Error::NotFound { .. })));
    assert!(matches!(s.get_plugin(&p.id), Err(Error::NotFound { .. })));
    let kinds: Vec<_> = log.lock().unwrap().iter().map(|c| (c.collection, c.kind)).collect();
    assert_eq!(kinds, vec![(Collection::Plugins, ChangeKind::Created), (Collection::Plugins, ChangeKind::Updated), (Collection::Plugins, ChangeKind::Updated), (Collection::Plugins, ChangeKind::Deleted)]);
}

#[test]
fn a_plugin_refuses_a_secret_a_duplicate_a_skill_pack_and_unknown_fields() {
    let (_dir, s, _) = open();
    for bad in ["API_KEY=abc123 npx server", "_X=1 cmd", "https://user:pw@example.com/mcp", "https://example.com/mcp?token=abc", "https://example.com/mcp#frag", "https://"] {
        assert_eq!(invalid_field(s.create_plugin(new_plugin("a", bad)).unwrap_err()), "source", "{bad}");
    }
    // These look like env values but are plain arguments or a normal address.
    for ok in ["npx -y server --port=8080", "node ./server.js", "https://example.com/mcp", "http://127.0.0.1:9000/sse"] {
        s.create_plugin(new_plugin(&format!("srv {ok}").chars().take(60).collect::<String>(), ok)).unwrap();
    }
    assert!(matches!(s.create_plugin(new_plugin("SRV npx -y server --port=8080", "x")), Err(Error::Conflict { code: "plugin_exists", .. })), "names are unique, ignoring case");
    assert_eq!(invalid_field(s.create_plugin(serde_json::from_value(json!({"kind": "skill-pack", "name": "p", "source": "/x"})).unwrap()).unwrap_err()), "kind");
    assert_eq!(invalid_field(s.create_plugin(new_plugin(" ", "cmd")).unwrap_err()), "name");
    assert_eq!(invalid_field(s.create_plugin(new_plugin(&"n".repeat(61), "cmd")).unwrap_err()), "name");
    assert!(serde_json::from_value::<PluginPatch>(json!({"env": {"K": "v"}})).is_err(), "no env field exists");
    assert!(serde_json::from_value::<NewPlugin>(json!({"kind": "mcp", "name": "a", "source": "b", "env": {}})).is_err());
}

#[test]
fn a_plugin_names_its_agents_and_loses_them_with_the_agent() {
    let (_dir, s, log) = open();
    let (a, b) = (agent(&s, "A"), agent(&s, "B"));
    let p = s.create_plugin(new_plugin("srv", "cmd")).unwrap();
    let set = |ids: Vec<&str>| s.update_plugin(&p.id, serde_json::from_value(json!({"agentIds": ids})).unwrap());
    let mut want = vec![a.id.clone(), b.id.clone()];
    want.sort();
    assert_eq!(set(vec![&a.id, &b.id]).unwrap().agent_ids, want);
    assert_eq!(invalid_field(set(vec![&a.id, &a.id]).unwrap_err()), "agentIds");
    assert_eq!(invalid_field(set(vec!["00000000-0000-4000-8000-000000000000"]).unwrap_err()), "agentIds");
    assert_eq!(invalid_field(set(vec!["nope"]).unwrap_err()), "agentIds");
    assert_eq!(s.get_plugin(&p.id).unwrap().agent_ids, want, "a refused call changed nothing");
    log.lock().unwrap().clear();
    s.delete_agent(&a.id).unwrap();
    assert_eq!(s.get_plugin(&p.id).unwrap().agent_ids, vec![b.id.clone()]);
    assert!(log.lock().unwrap().iter().any(|c| c.collection == Collection::Plugins && c.id.is_none()), "the plugin list changed");
    assert_eq!(set(vec![]).unwrap().agent_ids.len(), 0);
}

#[test]
fn the_plugin_limit_holds() {
    let (_dir, s, _) = open();
    for i in 0..100 {
        s.create_plugin(new_plugin(&format!("p{i}"), "cmd")).unwrap();
    }
    assert!(matches!(s.create_plugin(new_plugin("one more", "cmd")), Err(Error::Conflict { code: "limit_reached", .. })));
}

#[test]
fn changing_the_skills_of_an_agent_tells_the_skill_list() {
    let (_dir, s, log) = open();
    let a = agent(&s, "A");
    log.lock().unwrap().clear();
    s.update_agent(&a.id, AgentPatch { skill_ids: Some(vec!["user:x".into()]), ..AgentPatch::default() }).unwrap();
    assert!(log.lock().unwrap().iter().any(|c| c.collection == Collection::Skills && c.id.is_none()));
    log.lock().unwrap().clear();
    s.update_agent(&a.id, AgentPatch { role: Some("r".into()), ..AgentPatch::default() }).unwrap();
    assert!(log.lock().unwrap().iter().all(|c| c.collection != Collection::Skills));
}

// ---- readers ----

fn write(path: &std::path::Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn root(dir: &std::path::Path, project: Option<&str>) -> SkillRoot {
    SkillRoot { project_id: project.map(str::to_owned), dir: dir.to_path_buf() }
}

#[test]
fn the_skill_reader_reads_name_description_and_body_and_sorts_by_folder() {
    let tmp = tempfile::tempdir().unwrap();
    let skills = tmp.path().join("skills");
    write(&skills.join("zeta/SKILL.md"), "---\nname: Zeta skill\ndescription: \"Does z\"\n---\n# Z\nbody");
    write(&skills.join("alpha/SKILL.md"), "no front matter\n");
    write(&skills.join("beta/SKILL.md"), "---\nname: B\ndescription: >\n  folded text\n---\nx");
    write(&skills.join("README.md"), "a file, not a skill folder");
    let scan = scan_skills(&[root(&skills, None)]);
    let got: Vec<_> = scan.skills.iter().map(|s| (s.id.as_str(), s.name.as_str(), s.description.as_str())).collect();
    assert_eq!(got, vec![("user:alpha", "alpha", ""), ("user:beta", "B", ""), ("user:zeta", "Zeta skill", "Does z")]);
    assert_eq!(scan.skills[2].body, "---\nname: Zeta skill\ndescription: \"Does z\"\n---\n# Z\nbody");
    assert_eq!(scan.skipped, 0);
    let project = scan_skills(&[root(&skills, Some("p-1"))]);
    assert_eq!(project.skills[0].id, "project:p-1:alpha");
}

#[test]
fn the_skill_reader_follows_no_link_and_skips_what_breaks_a_rule() {
    let tmp = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    write(&outside.path().join("secret/SKILL.md"), "outside the root");
    let skills = tmp.path().join("skills");
    write(&skills.join("good/SKILL.md"), "ok");
    std::os::unix::fs::symlink(outside.path().join("secret"), skills.join("linked")).unwrap();
    std::fs::create_dir_all(skills.join("filelink")).unwrap();
    std::os::unix::fs::symlink(outside.path().join("secret/SKILL.md"), skills.join("filelink/SKILL.md")).unwrap();
    write(&skills.join("big/SKILL.md"), &"x".repeat(64 * 1024 + 1));
    std::fs::create_dir_all(skills.join("binary")).unwrap();
    std::fs::write(skills.join("binary/SKILL.md"), [0xff, 0xfe, 0x00]).unwrap();
    write(&skills.join("bad name/SKILL.md"), "space in the folder name");
    write(&skills.join(".hidden/SKILL.md"), "hidden folder");
    std::fs::create_dir_all(skills.join("empty")).unwrap();
    let scan = scan_skills(&[root(&skills, None)]);
    assert_eq!(scan.skills.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["user:good"]);
    assert_eq!(scan.skipped, 7, "link, file link, too large, not text, bad name, hidden, no SKILL.md");
    assert!(!scan.skills.iter().any(|s| s.body.contains("outside")));
    assert!(scan_skills(&[root(&tmp.path().join("missing"), None)]).skills.is_empty());
}

#[test]
fn a_skill_id_that_is_too_long_is_skipped() {
    let tmp = tempfile::tempdir().unwrap();
    let skills = tmp.path().join("skills");
    write(&skills.join("a/SKILL.md"), "ok");
    let long = "p".repeat(120);
    assert!(scan_skills(&[root(&skills, Some(&long))]).skills.is_empty());
}

#[test]
fn the_project_skill_root_needs_real_folders() {
    let tmp = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let ws = tmp.path().to_str().unwrap();
    assert!(project_skill_root("p", ws).is_none(), "no .claude folder");
    std::fs::create_dir_all(tmp.path().join(".claude/skills")).unwrap();
    assert_eq!(project_skill_root("p", ws).unwrap().dir, tmp.path().join(".claude/skills"));
    assert!(project_skill_root("p", "relative/dir").is_none());
    let linked = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(outside.path(), linked.path().join(".claude")).unwrap();
    assert!(project_skill_root("p", linked.path().to_str().unwrap()).is_none(), ".claude as a link is refused");
}

#[test]
fn the_home_skill_root_may_be_a_link_but_must_be_a_folder() {
    let home = tempfile::tempdir().unwrap();
    assert!(user_skill_root(home.path()).is_none(), "no skill folder");
    let dotfiles = tempfile::tempdir().unwrap();
    write(&dotfiles.path().join("skills/a/SKILL.md"), "ok");
    std::os::unix::fs::symlink(dotfiles.path(), home.path().join(".claude")).unwrap();
    let found = user_skill_root(home.path()).unwrap();
    assert_eq!(found.project_id, None);
    assert_eq!(scan_skills(&[found]).skills.len(), 1);
    let file_home = tempfile::tempdir().unwrap();
    write(&file_home.path().join(".claude/skills"), "a file");
    assert!(user_skill_root(file_home.path()).is_none());
}

#[test]
fn the_git_branch_comes_from_head_only() {
    let tmp = tempfile::tempdir().unwrap();
    let ws = tmp.path().to_str().unwrap();
    assert_eq!(git_branch(ws), None, "no git");
    write(&tmp.path().join(".git/HEAD"), "ref: refs/heads/feature/x\n");
    assert_eq!(git_branch(ws).as_deref(), Some("feature/x"));
    write(&tmp.path().join(".git/HEAD"), "0123456789abcdef0123456789abcdef01234567\n");
    assert_eq!(git_branch(ws).as_deref(), Some("0123456"));
    write(&tmp.path().join(".git/HEAD"), "garbage");
    assert_eq!(git_branch(ws), None);
    let wt = tempfile::tempdir().unwrap();
    write(&wt.path().join(".git"), "gitdir: /elsewhere/.git/worktrees/x");
    assert_eq!(git_branch(wt.path().to_str().unwrap()), None, "a worktree link file is not followed");
    assert_eq!(git_branch("relative"), None);
}

#[test]
fn a_recorded_test_sets_the_status_the_detail_and_the_tools_until_the_plugin_is_off() {
    let (_dir, s, _log) = open();
    let p = s.create_plugin(new_plugin("files", "/bin/server")).unwrap();
    s.update_plugin(&p.id, serde_json::from_value(json!({"enabled": true, "trusted": true})).unwrap()).unwrap();
    let ready = s.record_plugin_test(&p.id, true, "Ready. 2 tools.", &["alpha".to_owned(), "be\u{7}ta".to_owned()]).unwrap();
    assert_eq!((ready.status, ready.detail.as_deref(), ready.tools.clone()), (PluginStatus::Ready, Some("Ready. 2 tools."), vec!["alpha".to_owned(), "beta".to_owned()]));
    assert_eq!(s.get_plugin(&p.id).unwrap(), ready);
    let failed = s.record_plugin_test(&p.id, false, "The server did not start.", &[]).unwrap();
    assert_eq!((failed.status, failed.tools.len()), (PluginStatus::Failed, 0));
    let off = s.update_plugin(&p.id, serde_json::from_value(json!({"enabled": false})).unwrap()).unwrap();
    assert_eq!((off.status, off.detail), (PluginStatus::Off, None));
    assert!(matches!(s.record_plugin_test(&crate::new_id(), true, "x", &[]), Err(Error::NotFound { .. })));
    let many: Vec<String> = (0..300).map(|n| format!("t{n}")).collect();
    assert_eq!(s.record_plugin_test(&p.id, true, "many", &many).unwrap().tools.len(), 200);
}

#[cfg(target_os="macos")]
#[test]
fn plugin_supabase_only_accepts_scoped_read_only_catalog_query() {
    let safe="https://mcp.supabase.com/mcp?project_ref=abcdefghijklmnopqrst&read_only=true&features=database";
    assert!(validate::mcp_source("source",safe).is_ok());
    for invalid in [safe.replace("true","false"),safe.replace("mcp.supabase.com","example.org"),format!("{safe}&token=secret"),safe.replace("abc","ABC")]{
        assert!(validate::mcp_source("source",&invalid).is_err());
    }
}
