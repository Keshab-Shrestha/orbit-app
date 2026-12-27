//! `/orbit/api` projects, skills, hub and plugins (ADR-027). A real store and a fake sidecar (sign-in and the two project routes).
//! Every folder is a temp folder. The skill reader gets a temp home through `ApiState::with_home`: nothing here reads the
//! owner's skills, projects or MCP config.
#[path = "common/api_kit.rs"]
mod api_kit;
mod common;

use api_kit::COOKIE;
use common::http;
use orbit_proxy::api::ApiState;
use serde_json::{Value, json};
use std::{net::SocketAddr, path::Path};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

struct Rig {
    addr: SocketAddr,
    /// The data folder and the fake home. Dropped with the rig.
    _dir: TempDir,
    home: TempDir,
}

async fn rig() -> Rig {
    let (dir, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let api = ApiState::open(dir.path()).with_home(home.path().to_path_buf());
    Rig { addr: api_kit::start_with(api).await, _dir: dir, home }
}

async fn call(addr: SocketAddr, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
    let origin = format!("http://{addr}");
    let mut headers = vec![("cookie", COOKIE), ("origin", origin.as_str())];
    let raw = body.map(|b| b.to_string().into_bytes());
    if raw.is_some() {
        headers.push(("content-type", "application/json"));
    }
    let resp = http(addr, method, &format!("/orbit/api{path}"), &headers, raw.unwrap_or_default()).await;
    (resp.status.as_u16(), serde_json::from_slice(&resp.body).unwrap_or(Value::Null))
}

fn code(v: &Value) -> &str {
    v["error"]["code"].as_str().unwrap_or("")
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// A temp folder that is a real path (macOS temp dirs are links), made as a project folder.
fn project_folder() -> (TempDir, String) {
    let dir = tempfile::tempdir().unwrap();
    let real = std::fs::canonicalize(dir.path()).unwrap().to_string_lossy().into_owned();
    (dir, real)
}

async fn add_project(addr: SocketAddr, name: &str, path: &str) -> Value {
    let (status, project) = call(addr, "POST", "/projects", Some(json!({"name": name, "path": path}))).await;
    assert_eq!(status, 201, "{project}");
    project
}

// ---- projects ----

#[tokio::test]
async fn a_project_comes_from_the_sidecar_with_orbit_notes_and_unknown_fields_stay_null() {
    let r = rig().await;
    assert_eq!(call(r.addr, "GET", "/projects", None).await, (200, json!({"items": []})));
    let (_f, path) = project_folder();
    write(&Path::new(&path).join(".git/HEAD"), "ref: refs/heads/main\n");
    let p = add_project(r.addr, "  cedar-site ", &path).await;
    assert_eq!(
        p,
        json!({"id": p["id"], "name": "cedar-site", "path": path, "branch": "main", "threadCount": null, "model": null,
               "lastOpenedAt": null, "archived": false, "sources": [], "remoteUrl": null})
    );
    let id = p["id"].as_str().unwrap();
    assert_eq!(call(r.addr, "GET", &format!("/projects/{id}"), None).await, (200, p.clone()));
    assert_eq!(call(r.addr, "GET", "/projects", None).await.1["items"].as_array().unwrap().len(), 1);
    // Rename and archive go to the sidecar. Sources and the remote address are Orbit's own notes.
    let (status, p) = call(r.addr, "PATCH", &format!("/projects/{id}"), Some(json!({"name": "cedar", "archived": true}))).await;
    assert_eq!((status, p["name"].as_str(), p["archived"].as_bool()), (200, Some("cedar"), Some(true)));
    let patch = json!({"sources": ["~/Documents/notes"], "remoteUrl": "https://example.com/me/cedar.git"});
    let (status, p) = call(r.addr, "PATCH", &format!("/projects/{id}"), Some(patch)).await;
    assert_eq!((status, p["sources"].clone(), p["remoteUrl"].as_str(), p["archived"].as_bool()), (200, json!(["~/Documents/notes"]), Some("https://example.com/me/cedar.git"), Some(true)));
    let (_, p) = call(r.addr, "PATCH", &format!("/projects/{id}"), Some(json!({"remoteUrl": null, "archived": false}))).await;
    assert_eq!((p["remoteUrl"].clone(), p["archived"].as_bool(), p["sources"].as_array().unwrap().len()), (Value::Null, Some(false), 1));
    assert_eq!(call(r.addr, "DELETE", &format!("/projects/{id}"), None).await.0, 204);
    assert_eq!(call(r.addr, "GET", &format!("/projects/{id}"), None).await.0, 404);
    assert_eq!(call(r.addr, "GET", "/projects", None).await.1, json!({"items": []}));
}

#[tokio::test]
async fn project_input_is_checked_before_the_sidecar_hears_of_it() {
    let r = rig().await;
    let (_f, path) = project_folder();
    for (body, want) in [
        (json!({"name": "x", "path": "relative/dir"}), "path_not_absolute"),
        (json!({"name": "x", "path": "/definitely/not/here/orbit"}), "path_not_found"),
        (json!({"name": "x", "path": "/"}), "path_too_broad"),
        (json!({"name": " ", "path": path}), "invalid_input"),
        (json!({"name": "a\nb", "path": path}), "invalid_input"),
        (json!({"name": "x", "path": path, "extra": 1}), "invalid_body"),
    ] {
        let (status, v) = call(r.addr, "POST", "/projects", Some(body.clone())).await;
        assert_eq!((status, code(&v)), (400, want), "{body}");
    }
    assert_eq!(call(r.addr, "GET", "/projects", None).await.1, json!({"items": []}), "nothing was made");
    let p = add_project(r.addr, "one", &path).await;
    let (status, v) = call(r.addr, "POST", "/projects", Some(json!({"name": "two", "path": path}))).await;
    assert_eq!((status, code(&v)), (409, "project_exists"));
    let id = p["id"].as_str().unwrap();
    for (body, want) in [
        (json!({"sources": ["relative"]}), "invalid_input"),
        (json!({"remoteUrl": "https://me:pw@example.com/x.git"}), "invalid_input"),
        (json!({"name": ""}), "invalid_input"),
        (json!({"model": "x"}), "invalid_body"),
    ] {
        let (status, v) = call(r.addr, "PATCH", &format!("/projects/{id}"), Some(body.clone())).await;
        assert_eq!((status, code(&v)), (400, want), "{body}");
    }
    let unknown = "no-such-project";
    assert_eq!(call(r.addr, "PATCH", &format!("/projects/{unknown}"), Some(json!({"name": "x"}))).await.0, 404);
    assert_eq!(call(r.addr, "DELETE", &format!("/projects/{unknown}"), None).await.0, 404);
    assert_eq!(call(r.addr, "GET", "/projects/bad%20id", None).await.0, 400);
}

#[tokio::test]
async fn a_project_that_the_sidecar_will_not_delete_keeps_its_notes() {
    let r = rig().await;
    let (_f, path) = project_folder();
    let p = add_project(r.addr, "busy-project", &path).await;
    let id = p["id"].as_str().unwrap();
    call(r.addr, "PATCH", &format!("/projects/{id}"), Some(json!({"sources": ["/notes"]}))).await;
    let (status, v) = call(r.addr, "DELETE", &format!("/projects/{id}"), None).await;
    assert_eq!((status, code(&v)), (409, "project_refused"));
    let (_, again) = call(r.addr, "GET", &format!("/projects/{id}"), None).await;
    assert_eq!(again["sources"], json!(["/notes"]), "the project and its notes stay");
}

#[tokio::test]
async fn project_routes_need_the_sign_in_and_the_origin() {
    let r = rig().await;
    let origin = format!("http://{}", r.addr);
    let body = br#"{"name":"x","path":"/tmp"}"#.to_vec();
    assert_eq!(http(r.addr, "GET", "/orbit/api/projects", &[], vec![]).await.status, 401);
    let foreign = [("cookie", COOKIE), ("origin", "http://evil.test"), ("content-type", "application/json")];
    assert_eq!(http(r.addr, "POST", "/orbit/api/projects", &foreign, body.clone()).await.status, 403);
    assert_eq!(http(r.addr, "POST", "/orbit/api/projects", &[("origin", origin.as_str()), ("content-type", "application/json")], body).await.status, 401);
}

// ---- skills ----

#[tokio::test]
async fn skills_come_from_the_known_roots_and_name_their_agents() {
    let r = rig().await;
    let home = r.home.path();
    write(&home.join(".claude/skills/review/SKILL.md"), "---\nname: Review\ndescription: Reads a diff\n---\n# Review\n");
    write(&home.join(".claude/skills/plain/SKILL.md"), "no front matter");
    let (_f, path) = project_folder();
    write(&Path::new(&path).join(".claude/skills/deploy/SKILL.md"), "---\nname: Deploy\n---\nsteps");
    let project = add_project(r.addr, "site", &path).await;
    let (_, agent) = call(r.addr, "POST", "/agents", Some(json!({"name": "Pip", "role": "r"}))).await;
    let project_skill = format!("project:{}:deploy", project["id"].as_str().unwrap());
    call(r.addr, "PATCH", &format!("/agents/{}", agent["id"].as_str().unwrap()), Some(json!({"skillIds": ["user:review", project_skill]}))).await;

    let (status, list) = call(r.addr, "GET", "/skills", None).await;
    assert_eq!(status, 200);
    let ids: Vec<&str> = list["items"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["user:plain", "user:review", project_skill.as_str()]);
    let review = &list["items"][1];
    assert_eq!(
        review,
        &json!({"id": "user:review", "name": "Review", "description": "Reads a diff", "body": "---\nname: Review\ndescription: Reads a diff\n---\n# Review\n",
                "agentIds": [agent["id"]], "source": "own", "backup": null, "readOnly": true})
    );
    assert_eq!(list["items"][0]["agentIds"], json!([]));
    assert_eq!(call(r.addr, "GET", "/skills/user:review", None).await, (200, review.clone()));
    assert_eq!(call(r.addr, "GET", &format!("/skills/{project_skill}"), None).await.1["name"], "Deploy");
    assert_eq!(call(r.addr, "GET", "/skills/user:missing", None).await.0, 404);
}

#[tokio::test]
async fn agent_runs_read_the_same_personal_library_as_the_api() {
    let dir = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let file = home.path().join(".claude/skills/rubric/SKILL.md");
    write(&file, "---\nname: Review\n---\nOriginal");
    let hub = orbit_proxy::computer::ComputerHub::new();
    let api = ApiState::open(dir.path()).with_home(home.path().to_owned());
    let addr = api_kit::start_with_hub(api, hub.clone()).await;
    let (_, agent) = call(addr, "POST", "/agents", Some(json!({"name": "Pip", "role": "Reviewer"}))).await;
    let id = agent["id"].as_str().unwrap();
    let (_, list) = call(addr, "GET", "/skills", None).await;
    let skill = &list["items"][0];
    assert_eq!(skill["id"], "user:rubric");
    assert_eq!(hub.agent_run_skills(id.into()).await.unwrap()["skills"], json!([]));
    let patch = json!({"skillIds": [skill["id"]]});
    assert_eq!(call(addr, "PATCH", &format!("/agents/{id}"), Some(patch)).await.0, 200);
    for body in ["Original", "Revised"] {
        write(&file, &format!("---\nname: Review\n---\n{body}"));
        let run = hub.agent_run_skills(id.into()).await.unwrap();
        assert_eq!(run["skills"], json!([{"id": "user:rubric", "name": "Review", "body": body}]));
    }
}

#[tokio::test]
async fn skills_follow_no_link_out_of_a_root_and_an_empty_home_gives_an_empty_list() {
    let r = rig().await;
    assert_eq!(call(r.addr, "GET", "/skills", None).await, (200, json!({"items": []})), "no skill folder");
    let outside = tempfile::tempdir().unwrap();
    write(&outside.path().join("secret/SKILL.md"), "SECRET outside text");
    let skills = r.home.path().join(".claude/skills");
    write(&skills.join("ok/SKILL.md"), "fine");
    std::os::unix::fs::symlink(outside.path().join("secret"), skills.join("escape")).unwrap();
    let (_, list) = call(r.addr, "GET", "/skills", None).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 1);
    assert!(!list.to_string().contains("SECRET"));
}

#[tokio::test]
async fn files_outside_orbit_are_never_written_and_the_status_says_what_can_be() {
    let r = rig().await;
    write(&r.home.path().join(".claude/skills/a/SKILL.md"), "original");
    for (method, path, body) in [
        ("PATCH", "/skills/user:a", Some(json!({"body": "changed"}))),
        ("DELETE", "/skills/user:a", None),
        ("PATCH", "/skills/project:p:a", Some(json!({"body": "changed"}))),
    ] {
        let (status, v) = call(r.addr, method, path, body).await;
        assert_eq!((status, code(&v)), (501, "not_available"), "{method} {path}");
    }
    assert_eq!(std::fs::read_to_string(r.home.path().join(".claude/skills/a/SKILL.md")).unwrap(), "original");
    // The home folder gets no new skill either: a create goes to Orbit's own folder.
    call(r.addr, "POST", "/skills", Some(json!({"name": "mine", "description": "", "body": "b"}))).await;
    assert_eq!(std::fs::read_dir(r.home.path().join(".claude/skills")).unwrap().count(), 1);
    assert_eq!(call(r.addr, "GET", "/skills/status", None).await, (200, json!({"available": true})));
    assert_eq!(call(r.addr, "GET", "/hub/status", None).await, (200, json!({"available": true, "source": null})));
    assert_eq!(call(r.addr, "GET", "/plugins/status", None).await, (200, json!({"available": true})));
}

#[tokio::test]
async fn own_skills_are_made_changed_and_removed_in_the_data_folder() {
    let r = rig().await;
    let (status, made) = call(r.addr, "POST", "/skills", Some(json!({"name": "Code Review", "description": "Reads a diff", "body": "# Steps\n1. read"}))).await;
    assert_eq!(status, 201, "{made}");
    assert_eq!((made["id"].as_str(), made["name"].as_str(), made["body"].as_str(), &made["backup"]), (Some("own:code-review"), Some("Code Review"), Some("# Steps\n1. read"), &Value::Null));
    assert!(r._dir.path().join("skills/code-review/SKILL.md").exists());

    let (status, again) = call(r.addr, "POST", "/skills", Some(json!({"name": "code review", "description": "", "body": "x"}))).await;
    assert_eq!((status, code(&again)), (409, "skill_exists"));

    let (status, changed) = call(r.addr, "PATCH", "/skills/own:code-review", Some(json!({"body": "second"}))).await;
    assert_eq!(status, 200, "{changed}");
    assert_eq!((changed["body"].as_str(), changed["backup"].as_str()), (Some("second"), Some("# Steps\n1. read")));
    let (_, listed) = call(r.addr, "GET", "/skills", None).await;
    assert_eq!(listed["items"][0]["id"], "own:code-review");

    // An agent that names the skill loses the name when the skill goes.
    let (_, agent) = call(r.addr, "POST", "/agents", Some(json!({"name": "Mira", "role": "r"}))).await;
    let agent_id = agent["id"].as_str().unwrap().to_owned();
    call(r.addr, "PATCH", &format!("/agents/{agent_id}"), Some(json!({"skillIds": ["own:code-review"]}))).await;
    assert_eq!(call(r.addr, "GET", "/skills/own:code-review", None).await.1["agentIds"], json!([agent_id]));
    assert_eq!(call(r.addr, "DELETE", "/skills/own:code-review", None).await.0, 204);
    assert_eq!(call(r.addr, "GET", "/skills/own:code-review", None).await.0, 404);
    assert_eq!(call(r.addr, "GET", &format!("/agents/{agent_id}"), None).await.1["skillIds"], json!([]));
    assert_eq!(call(r.addr, "DELETE", "/skills/own:code-review", None).await.0, 404);
}

#[tokio::test]
async fn an_own_skill_id_cannot_leave_the_skill_folder() {
    let r = rig().await;
    write(&r._dir.path().join("secret/SKILL.md"), "keep");
    for id in ["own:..", "own:..%2Fsecret", "own:a%2Fb"] {
        assert_eq!(call(r.addr, "DELETE", &format!("/skills/{id}"), None).await.0, 404, "{id}");
    }
    assert!(r._dir.path().join("secret/SKILL.md").exists());
    let (status, bad) = call(r.addr, "POST", "/skills", Some(json!({"name": "", "description": "", "body": "b"}))).await;
    assert_eq!((status, code(&bad)), (400, "invalid_input"));
}

// ---- plugins ----

#[tokio::test]
async fn a_plugin_is_saved_off_and_never_claims_to_run() {
    let r = rig().await;
    let (status, p) = call(r.addr, "POST", "/plugins", Some(json!({"kind": "mcp", "name": "files", "source": "npx -y some-server --read-only"}))).await;
    assert_eq!(status, 201, "{p}");
    assert_eq!(
        p,
        json!({"id": p["id"], "kind": "mcp", "name": "files", "source": "npx -y some-server --read-only", "enabled": false, "trusted": false,
               "status": "off", "detail": null, "tools": [], "agentIds": []})
    );
    let id = p["id"].as_str().unwrap();
    let (_, on) = call(r.addr, "PATCH", &format!("/plugins/{id}"), Some(json!({"enabled": true}))).await;
    assert_eq!((on["status"].as_str(), on["tools"].clone()), (Some("untested"), json!([])));
    assert!(on["detail"].as_str().unwrap().contains("Not tested yet"));
    let (_, agent) = call(r.addr, "POST", "/agents", Some(json!({"name": "Pip", "role": "r"}))).await;
    let (_, with) = call(r.addr, "PATCH", &format!("/plugins/{id}"), Some(json!({"agentIds": [agent["id"]], "trusted": true}))).await;
    assert_eq!((with["agentIds"].clone(), with["trusted"].as_bool(), with["enabled"].as_bool()), (json!([agent["id"]]), Some(true), Some(true)));
    assert_eq!(call(r.addr, "GET", &format!("/plugins/{id}"), None).await, (200, with.clone()));
    assert_eq!(call(r.addr, "GET", "/plugins", None).await.1, json!({"items": [with]}));
    assert_eq!(call(r.addr, "POST", "/plugins/00000000-0000-4000-8000-000000000000/test", None).await.0, 404);
    assert_eq!(call(r.addr, "DELETE", &format!("/plugins/{id}"), None).await.0, 204);
    assert_eq!(call(r.addr, "DELETE", &format!("/plugins/{id}"), None).await.0, 404);
    // The agent stays when the plugin goes, and the plugin loses an agent that is deleted.
    assert_eq!(call(r.addr, "GET", &format!("/agents/{}", agent["id"].as_str().unwrap()), None).await.0, 200);
}

#[tokio::test]
async fn a_plugin_refuses_secrets_duplicates_and_what_the_api_does_not_have() {
    let r = rig().await;
    for source in ["API_KEY=abc npx server", "https://u:p@example.com/mcp", "https://example.com/mcp?token=abc"] {
        let (status, v) = call(r.addr, "POST", "/plugins", Some(json!({"kind": "mcp", "name": "a", "source": source}))).await;
        assert_eq!((status, code(&v)), (400, "invalid_input"), "{source}");
        assert!(!v.to_string().contains("abc") && !v.to_string().contains("u:p"), "the answer repeats no secret: {v}");
    }
    let make = json!({"kind": "mcp", "name": "srv", "source": "cmd"});
    assert_eq!(call(r.addr, "POST", "/plugins", Some(make.clone())).await.0, 201);
    assert_eq!(code(&call(r.addr, "POST", "/plugins", Some(json!({"kind": "mcp", "name": "SRV", "source": "cmd"}))).await.1), "plugin_exists");
    let (status, v) = call(r.addr, "POST", "/plugins", Some(json!({"kind": "skill-pack", "name": "pack", "source": "/x"}))).await;
    assert_eq!((status, code(&v)), (400, "invalid_input"));
    // There is no env field. A body with one is refused whole, and the value is not repeated.
    let (status, v) = call(r.addr, "POST", "/plugins", Some(json!({"kind": "mcp", "name": "e", "source": "cmd", "env": {"TOKEN": "hunter2"}}))).await;
    assert_eq!((status, code(&v)), (400, "invalid_body"));
    assert!(!v.to_string().contains("hunter2"));
    assert_eq!(call(r.addr, "PATCH", "/plugins/00000000-0000-4000-8000-000000000000", Some(json!({"enabled": true}))).await.0, 404);
    assert_eq!(call(r.addr, "PATCH", "/plugins/not-an-id", Some(json!({"enabled": true}))).await.0, 400);
    assert_eq!(call(r.addr, "GET", "/plugins", None).await.1["items"].as_array().unwrap().len(), 1);
}

// ---- events ----

async fn read_until(stream: &mut tokio::net::TcpStream, seen: &mut String, needle: &str) {
    let mut buf = [0u8; 4096];
    while !seen.contains(needle) {
        let n = tokio::time::timeout(std::time::Duration::from_secs(5), stream.read(&mut buf)).await.expect("timeout").unwrap();
        assert!(n > 0, "stream closed; got: {seen}");
        seen.push_str(&String::from_utf8_lossy(&buf[..n]));
    }
}

#[tokio::test]
async fn projects_and_plugins_send_change_notices() {
    let r = rig().await;
    let mut stream = tokio::net::TcpStream::connect(r.addr).await.unwrap();
    stream.write_all(format!("GET /orbit/api/events HTTP/1.1\r\nHost: {}\r\nCookie: {COOKIE}\r\n\r\n", r.addr).as_bytes()).await.unwrap();
    let mut seen = String::new();
    read_until(&mut stream, &mut seen, "event: ready").await;
    let (_f, path) = project_folder();
    let p = add_project(r.addr, "site", &path).await;
    let (_, plugin) = call(r.addr, "POST", "/plugins", Some(json!({"kind": "mcp", "name": "srv", "source": "cmd"}))).await;
    call(r.addr, "PATCH", &format!("/projects/{}", p["id"].as_str().unwrap()), Some(json!({"sources": ["/a"]}))).await;
    call(r.addr, "DELETE", &format!("/projects/{}", p["id"].as_str().unwrap()), None).await;
    let last = format!(r#"data: {{"collection":"projects","id":"{}","kind":"deleted"}}"#, p["id"].as_str().unwrap());
    read_until(&mut stream, &mut seen, &last).await;
    let kinds: Vec<String> = seen
        .lines()
        .filter_map(|l| l.strip_prefix("data: "))
        .filter_map(|d| serde_json::from_str::<Value>(d).ok())
        .filter(|c| c.get("collection").is_some())
        .map(|c| format!("{}/{}", c["collection"].as_str().unwrap(), c["kind"].as_str().unwrap()))
        .collect();
    assert_eq!(kinds[0], "projects/created");
    assert!(kinds.contains(&"plugins/created".to_owned()) && kinds.contains(&"projects/updated".to_owned()), "{kinds:?}");
    assert_eq!(kinds.last().map(String::as_str), Some("projects/deleted"));
    assert!(plugin["id"].is_string());
}

/// A fake MCP server: a shell script that answers `initialize` and `tools/list` the way a real server does.
fn fake_server(dir: &Path, body: &str) -> String {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.join("server.sh");
    std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
    path.to_string_lossy().into_owned()
}

const GOOD_SERVER: &str = r#"read a; printf '{"jsonrpc":"2.0","id":1,"result":{"capabilities":{}}}\n'; read b; read c; printf '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"alpha"},{"name":"beta"}]}}\n'"#;

async fn add_plugin(addr: SocketAddr, source: &str) -> String {
    let (status, p) = call(addr, "POST", "/plugins", Some(json!({"kind": "mcp", "name": "fake", "source": source}))).await;
    assert_eq!(status, 201, "{p}");
    p["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn a_test_needs_a_plugin_that_is_on_and_trusted_and_a_command() {
    let r = rig().await;
    let marker = r._dir.path().join("started");
    let id = add_plugin(r.addr, &fake_server(r._dir.path(), &format!("touch {}; {GOOD_SERVER}", marker.display()))).await;
    let test = |id: String| async move { call(r.addr, "POST", &format!("/plugins/{id}/test"), None).await };
    let (status, v) = test(id.clone()).await;
    assert_eq!((status, code(&v)), (409, "plugin_off"));
    call(r.addr, "PATCH", &format!("/plugins/{id}"), Some(json!({"enabled": true}))).await;
    let (status, v) = test(id.clone()).await;
    assert_eq!((status, code(&v)), (409, "plugin_untrusted"));
    assert!(!marker.exists(), "the command did not start without trust");
    let web = add_plugin_named(r.addr, "web", "http://127.0.0.1:9/mcp").await;
    call(r.addr, "PATCH", &format!("/plugins/{web}"), Some(json!({"enabled": true, "trusted": true}))).await;
    let (status, v) = test(web).await;
    assert_eq!((status, v["status"].as_str()), (200, Some("failed")));
}

async fn add_plugin_named(addr: SocketAddr, name: &str, source: &str) -> String {
    let (_, p) = call(addr, "POST", "/plugins", Some(json!({"kind": "mcp", "name": name, "source": source}))).await;
    p["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn a_test_lists_the_tools_keeps_the_result_and_tells_the_page() {
    let r = rig().await;
    let id = add_plugin(r.addr, &fake_server(r._dir.path(), GOOD_SERVER)).await;
    call(r.addr, "PATCH", &format!("/plugins/{id}"), Some(json!({"enabled": true, "trusted": true}))).await;
    let (status, tested) = call(r.addr, "POST", &format!("/plugins/{id}/test"), None).await;
    assert_eq!(status, 200, "{tested}");
    assert_eq!((tested["status"].as_str(), tested["tools"].clone(), tested["detail"].as_str()), (Some("ready"), json!(["alpha", "beta"]), Some("Ready. The server has 2 tools.")));
    assert_eq!(call(r.addr, "GET", &format!("/plugins/{id}"), None).await.1, tested, "the result is kept");
}

#[tokio::test]
async fn a_server_that_fails_is_a_normal_answer_with_the_status_failed() {
    let r = rig().await;
    let id = add_plugin(r.addr, "/no/such/server --flag").await;
    call(r.addr, "PATCH", &format!("/plugins/{id}"), Some(json!({"enabled": true, "trusted": true}))).await;
    let (status, tested) = call(r.addr, "POST", &format!("/plugins/{id}/test"), None).await;
    assert_eq!(status, 200, "{tested}");
    assert_eq!((tested["status"].as_str(), tested["tools"].clone()), (Some("failed"), json!([])));
    assert!(tested["detail"].as_str().unwrap().contains("could not start"));
}

/// Run git in `dir` with a fixed author, so a test never reads the owner's git settings.
fn git_in(dir: &str, args: &[&str]) {
    let status = std::process::Command::new("git")
        .args(["-c", "user.name=Ada", "-c", "user.email=ada@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"])
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .status()
        .expect("git runs");
    assert!(status.success(), "git {args:?}");
}

#[tokio::test]
async fn home_git_activity_counts_commits_and_lists_new_branches_of_the_projects() {
    let r = rig().await;
    let (_keep, path) = project_folder();
    git_in(&path, &["init", "-q"]);
    git_in(&path, &["commit", "-q", "--allow-empty", "-m", "First commit"]);
    git_in(&path, &["checkout", "-q", "-b", "agent-work"]);
    git_in(&path, &["commit", "-q", "--allow-empty", "-m", "Second commit"]);
    add_project(r.addr, "Shop", &path).await;
    // A folder that is not a git folder is skipped.
    let (_plain, plain_path) = project_folder();
    add_project(r.addr, "Plain", &plain_path).await;

    let (status, git) = call(r.addr, "GET", "/dashboard/git?tz_offset_min=0", None).await;
    assert_eq!(status, 200, "{git}");
    let counts: Vec<u64> = git["commits14"].as_array().unwrap().iter().map(|n| n.as_u64().unwrap()).collect();
    assert_eq!((counts.len(), counts[13], counts.iter().sum::<u64>()), (14, 2, 2), "two commits today, none else");
    let calendar = git["commits84"].as_array().unwrap();
    assert_eq!(calendar.len(), 84);
    assert_eq!(calendar[83], 2);
    assert_eq!(&calendar[70..], git["commits14"].as_array().unwrap().as_slice());
    let year = git["commits365"].as_array().unwrap();
    assert_eq!(year.len(), 365);
    assert_eq!(&year[281..], calendar.as_slice());
    let branches = git["branches"].as_array().unwrap();
    let names: Vec<&str> = branches.iter().map(|b| b["branch"].as_str().unwrap()).collect();
    assert!(names.contains(&"agent-work") && names.contains(&"main"), "{names:?}");
    let work = branches.iter().find(|b| b["branch"] == "agent-work").unwrap();
    assert_eq!((work["project"].as_str(), work["agent"].as_str(), work["pushed"].as_bool()), (Some("Shop"), Some("Ada"), Some(false)));
    assert!(work["lastCommit"].as_str().unwrap().starts_with("Second commit ("));
    assert!(branches.iter().all(|b| b["project"] == "Shop"), "the plain folder gave nothing");
    assert_eq!(git["lastDay"].as_str().unwrap().len(), 10);
    assert_eq!(call(r.addr, "GET", "/dashboard/git?tz_offset_min=99999", None).await.0, 400);
}

#[tokio::test]
async fn the_workspace_reads_the_files_the_changes_and_the_git_of_a_project() {
    let r = rig().await;
    let (_keep, path) = project_folder();
    git_in(&path, &["init", "-q"]);
    write(&Path::new(&path).join("src/main.rs"), "fn main() {}\n");
    write(&Path::new(&path).join("notes.txt"), "one\ntwo\n");
    git_in(&path, &["add", "-A"]);
    git_in(&path, &["commit", "-q", "-m", "First commit"]);
    // A changed file, a new file, and a secret file that must show no text.
    write(&Path::new(&path).join("notes.txt"), "one\nTWO\nthree\n");
    write(&Path::new(&path).join("new.md"), "hello\n");
    write(&Path::new(&path).join(".env"), "TOKEN=hunter2\n");
    let project = add_project(r.addr, "Shop", &path).await;
    let id = project["id"].as_str().unwrap();

    let (status, ws) = call(r.addr, "GET", &format!("/workspace/{id}"), None).await;
    assert_eq!(status, 200, "{ws}");
    assert_eq!((ws["projectId"].as_str(), ws["branch"].as_str(), ws["ahead"].as_u64()), (Some(id), Some("main"), Some(0)));
    let tree: Vec<&str> = ws["tree"].as_array().unwrap().iter().map(|n| n["name"].as_str().unwrap()).collect();
    assert!(tree.contains(&"src") && tree.contains(&"notes.txt") && !tree.contains(&".git"), "{tree:?}");
    let env = ws["tree"].as_array().unwrap().iter().find(|n| n["name"] == ".env").unwrap();
    assert!(env.get("preview").is_none());
    assert!(!ws.to_string().contains("hunter2"), "the secret text never leaves");

    let changes = ws["changes"].as_array().unwrap();
    let by = |p: &str| changes.iter().find(|c| c["path"] == p).unwrap_or_else(|| panic!("{p} in {changes:?}"));
    let notes = by("notes.txt");
    assert_eq!((notes["status"].as_str(), notes["additions"].as_u64(), notes["deletions"].as_u64()), (Some("modified"), Some(2), Some(1)));
    assert_eq!(notes["hunks"][0]["lines"].as_array().unwrap().iter().filter(|l| l["kind"] == "add").count(), 2);
    let new = by("new.md");
    assert_eq!((new["status"].as_str(), new["additions"].as_u64()), (Some("added"), Some(1)));
    assert_eq!(new["hunks"][0]["lines"][0]["text"], "hello");
    assert!(by(".env")["hunks"].as_array().unwrap().is_empty(), "a secret file has no diff text");

    let log = ws["log"].as_array().unwrap();
    assert_eq!((log.len(), log[0]["subject"].as_str(), log[0]["author"].as_str()), (1, Some("First commit"), Some("Ada")));
    assert_eq!(call(r.addr, "GET", "/workspace/00000000-0000-4000-8000-000000000000", None).await.0, 404);
}

#[tokio::test]
async fn brain_screen_memory_lists_and_deletes_entries() {
    let (dir, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let api = ApiState::open(dir.path()).with_home(home.path().to_path_buf());
    let store = api.store().unwrap().clone();
    store
        .record_screen_observation(
            "com.apple.Notes",
            &[orbit_store::ScreenControlInput { role: "AXButton".into(), label: "New Note".into() }],
            None,
            1000,
        )
        .unwrap();
    let addr = api_kit::start_with(api).await;
    let (status, body) = call(addr, "GET", "/brain/screen-memory", None).await;
    assert_eq!(status, 200);
    let items = body["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["appKey"], "com.apple.notes");
    assert_eq!(call(addr, "DELETE", "/brain/screen-memory/com.apple.notes", None).await.0, 204);
    assert_eq!(call(addr, "GET", "/brain/screen-memory", None).await.1["items"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn projects_and_workspace_flag_missing_folders_clearly() {
    let r = rig().await;
    let (temp, path) = project_folder();
    let project = add_project(r.addr, "Vanished", &path).await;
    let id = project["id"].as_str().unwrap();
    drop(temp);

    let (p_status, listed) = call(r.addr, "GET", "/projects", None).await;
    assert_eq!(p_status, 200);
    assert_eq!(listed["items"][0]["missing"], json!(true));

    let (w_status, w_body) = call(r.addr, "GET", &format!("/workspace/{id}"), None).await;
    assert_eq!(w_status, 404);
    assert_eq!(code(&w_body), "workspace_missing");
    assert!(w_body["error"]["message"].as_str().unwrap().contains(&path));
}

#[tokio::test]
async fn plugin_test_cancellation_is_bound_to_one_probe_and_preserves_previous_status() {
    let r = rig().await;
    let id = add_plugin(r.addr, &fake_server(r._dir.path(), "read a; read b")).await;
    let addr = r.addr;
    call(addr, "PATCH", &format!("/plugins/{id}"), Some(json!({"enabled":true,"trusted":true}))).await;
    let url = format!("/plugins/{id}/test");
    let run = tokio::spawn(async move { call(addr,"POST",&url,None).await });
    let mut token = None;
    for _ in 0..100 {
        let (_,status) = call(addr,"GET","/plugins/status",None).await;
        if status["probe"]["stage"]=="initializing" {
            assert_eq!(status["probe"]["id"],id);
            token = status["probe"]["token"].as_str().map(str::to_owned);
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let url = format!("/plugins/{id}/test/{}",token.expect("live probe"));
    assert_eq!(call(addr,"DELETE",&format!("{url}old"),None).await.0,409);
    assert_eq!(call(addr,"DELETE",&url,None).await.0,204);
    assert_eq!(code(&run.await.unwrap().1),"test_cancelled");
    assert_eq!(call(addr,"DELETE",&url,None).await.0,409);
    assert_eq!(call(addr,"GET","/plugins/status",None).await.1,json!({"available":true}));
    assert_eq!(call(addr,"GET",&format!("/plugins/{id}"),None).await.1["status"],"untested");
}
