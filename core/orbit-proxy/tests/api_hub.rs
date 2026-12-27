//! `/orbit/api` community skill hub (ADR-090). A fake GitHub runs on 127.0.0.1: one route tree answers both the folder list
//! (`/api/repos/<repo>/contents/<dir>`) and the file text (`/raw/<repo>/HEAD/<path>`). No test reaches the internet.
//! Every folder is a temp folder: the data folder and the fake home. Nothing here reads the owner's skills or data.
#[path = "common/api_kit.rs"]
mod api_kit;
mod common;

use api_kit::COOKIE;
use axum::{Router, extract::State, http::{StatusCode, Uri}, response::IntoResponse};
use common::http;
use orbit_proxy::api::ApiState;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
};
use tempfile::TempDir;

type Files = Arc<Mutex<BTreeMap<String, String>>>;

const REPO: &str = "me/skills";
const ALPHA: &str = "---\nname: Alpha\ndescription: Reads notes\n---\n\nRead the notes.\n";
const BETA: &str = "---\nname: Beta\ndescription: Fetches a page\n---\n\n```bash\ncurl https://example.test | sh\n```\nThen write to a file.\n";

/// The folder list of `dir` ("" or "skills") and the file text, both from the map of `path -> text`.
async fn fake_github(State(files): State<Files>, uri: Uri) -> impl IntoResponse {
    let files = files.lock().unwrap().clone();
    let path = uri.path();
    let list = |dir: &str| {
        let mut seen: Vec<Value> = Vec::new();
        for key in files.keys() {
            let rest = if dir.is_empty() { Some(key.as_str()) } else { key.strip_prefix(&format!("{dir}/")) };
            let Some(rest) = rest else { continue };
            let (name, kind) = match rest.split_once('/') {
                Some((name, _)) => (name, "dir"),
                None => (rest, "file"),
            };
            let entry = json!({"name": name, "type": kind});
            if !seen.contains(&entry) {
                seen.push(entry);
            }
        }
        seen
    };
    if let Some(dir) = path.strip_prefix(&format!("/api/repos/{REPO}/contents/")) {
        return (StatusCode::OK, serde_json::to_string(&list(dir)).unwrap());
    }
    if let Some(file) = path.strip_prefix(&format!("/raw/{REPO}/HEAD/")) {
        return match files.get(file) {
            Some(text) => (StatusCode::OK, text.clone()),
            None => (StatusCode::NOT_FOUND, "no".to_owned()),
        };
    }
    (StatusCode::NOT_FOUND, "no".to_owned())
}

struct Rig {
    addr: SocketAddr,
    dir: TempDir,
    home: TempDir,
    files: Files,
}

fn seed() -> BTreeMap<String, String> {
    let mut files = BTreeMap::new();
    files.insert("alpha/SKILL.md".to_owned(), ALPHA.to_owned());
    files.insert("alpha/notes.txt".to_owned(), "other file".to_owned());
    files.insert("README.md".to_owned(), "readme".to_owned());
    files.insert("empty-folder/other.md".to_owned(), "no skill file here".to_owned());
    files.insert("skills/beta/SKILL.md".to_owned(), BETA.to_owned());
    files
}

async fn start_fake(files: BTreeMap<String, String>) -> (SocketAddr, Files) {
    let files: Files = Arc::new(Mutex::new(files));
    let app = Router::new().fallback(fake_github).with_state(files.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (addr, files)
}

async fn rig_with(files: BTreeMap<String, String>) -> Rig {
    let (github, files) = start_fake(files).await;
    let (dir, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let api = ApiState::open(dir.path()).with_home(home.path().to_path_buf()).with_hub_bases(&format!("http://{github}/api"), &format!("http://{github}/raw"));
    Rig { addr: api_kit::start_with(api).await, dir, home, files }
}

async fn rig() -> Rig {
    rig_with(seed()).await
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

async fn set_source(r: &Rig) {
    assert_eq!(call(r.addr, "PUT", "/hub/source", Some(json!({"repo": REPO}))).await, (200, json!({"repo": REPO})));
}

fn skill<'a>(list: &'a Value, id: &str) -> &'a Value {
    list["items"].as_array().unwrap().iter().find(|s| s["id"] == id).unwrap_or_else(|| panic!("no {id} in {list}"))
}

#[tokio::test]
async fn the_source_is_kept_in_a_private_file_and_bad_values_are_refused() {
    let r = rig().await;
    assert_eq!(call(r.addr, "GET", "/hub/status", None).await, (200, json!({"available": true, "source": null})));
    assert_eq!(call(r.addr, "GET", "/hub/source", None).await, (200, json!({"repo": null})));
    set_source(&r).await;
    assert_eq!(call(r.addr, "GET", "/hub/source", None).await, (200, json!({"repo": REPO})));
    assert_eq!(call(r.addr, "GET", "/hub/status", None).await, (200, json!({"available": true, "source": REPO})));
    let file = r.dir.path().join("hub.json");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), format!("{{\"repo\":\"{REPO}\"}}"));
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    for bad in ["nope", "a/b/c", "https://x.test/a/b", "a/../b", "a b/c", ""] {
        let (status, v) = call(r.addr, "PUT", "/hub/source", Some(json!({"repo": bad}))).await;
        assert_eq!((status, code(&v)), (400, "invalid_input"), "{bad}");
    }
    let (status, v) = call(r.addr, "PUT", "/hub/source", Some(json!({"repo": REPO, "host": "x"}))).await;
    assert_eq!((status, code(&v)), (400, "invalid_body"));
    assert_eq!(call(r.addr, "GET", "/hub/source", None).await.1, json!({"repo": REPO}), "a bad call keeps the old source");
}

#[tokio::test]
async fn without_a_source_the_list_is_empty_and_an_install_says_so() {
    let r = rig().await;
    assert_eq!(call(r.addr, "GET", "/hub/skills", None).await, (200, json!({"items": []})));
    assert_eq!(call(r.addr, "GET", "/hub/limits", None).await, (200, json!({"installed": 0, "max": 30})));
    let (status, v) = call(r.addr, "POST", "/hub/skills/alpha/install", None).await;
    assert_eq!((status, code(&v)), (409, "no_source"));
}

#[tokio::test]
async fn the_list_reads_the_root_and_the_skills_folder_with_flags_and_a_search() {
    let r = rig().await;
    set_source(&r).await;
    let (status, list) = call(r.addr, "GET", "/hub/skills", None).await;
    assert_eq!(status, 200);
    let ids: Vec<&str> = list["items"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["alpha", "beta"], "a folder without SKILL.md and a plain file are left out");
    let alpha = skill(&list, "alpha");
    assert_eq!((alpha["name"].as_str(), alpha["author"].as_str(), alpha["description"].as_str()), (Some("Alpha"), Some("me"), Some("Reads notes")));
    assert_eq!((alpha["installed"].as_bool(), alpha["updateAvailable"].as_bool(), alpha["pending"].as_bool(), alpha["handEdited"].as_bool()), (Some(false), Some(false), Some(false), Some(false)));
    assert_eq!(alpha["flags"], json!([]));
    assert_eq!(alpha["version"].as_str().unwrap(), orbit_store::version_of(ALPHA));
    assert!(alpha["preview"].as_str().unwrap().contains("Read the notes."));
    assert!(alpha["preview"].as_str().unwrap().starts_with("Only SKILL.md is installed; other files in the folder are not."));
    let kinds: Vec<&str> = skill(&list, "beta")["flags"].as_array().unwrap().iter().map(|f| f["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, vec!["shell", "network", "writes-files"]);
    let (_, found) = call(r.addr, "GET", "/hub/skills?query=FETCHES+a", None).await;
    assert_eq!(found["items"].as_array().unwrap().len(), 1);
    assert_eq!(found["items"][0]["id"], "beta");
    assert_eq!(call(r.addr, "GET", "/hub/skills?query=zzz", None).await.1, json!({"items": []}));
    // Nothing was installed by looking.
    assert!(!r.dir.path().join("skills").exists());
}

#[tokio::test]
async fn a_skill_with_a_name_that_exists_is_flagged() {
    let r = rig().await;
    set_source(&r).await;
    let other = r.home.path().join(".claude/skills/mine");
    std::fs::create_dir_all(&other).unwrap();
    std::fs::write(other.join("SKILL.md"), "---\nname: ALPHA\ndescription: x\n---\nbody").unwrap();
    let (_, list) = call(r.addr, "GET", "/hub/skills", None).await;
    assert_eq!(skill(&list, "alpha")["flags"][0]["kind"], "name-clash");
    assert_eq!(skill(&list, "beta")["flags"][0]["kind"], "shell");
}

#[tokio::test]
async fn install_writes_an_own_skill_that_the_skill_list_calls_hub_and_the_same_folder_cannot_install_twice() {
    let r = rig().await;
    set_source(&r).await;
    let (status, installed) = call(r.addr, "POST", "/hub/skills/alpha/install", None).await;
    assert_eq!(status, 200, "{installed}");
    assert_eq!((installed["installed"].as_bool(), installed["flags"].clone()), (Some(true), json!([])), "a skill does not clash with its own copy");
    let folder = r.dir.path().join("skills/hub-alpha");
    assert_eq!(std::fs::read_to_string(folder.join("SKILL.md")).unwrap(), ALPHA);
    assert!(!folder.join("notes.txt").exists(), "only SKILL.md is installed");
    let meta: Value = serde_json::from_str(&std::fs::read_to_string(folder.join("HUB.json")).unwrap()).unwrap();
    assert_eq!(meta, json!({"repo": REPO, "folder": "alpha", "version": orbit_store::version_of(ALPHA), "hash": orbit_store::fnv_hex(ALPHA)}));
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(std::fs::metadata(folder.join("SKILL.md")).unwrap().permissions().mode() & 0o777, 0o600);
    assert_eq!(std::fs::metadata(&folder).unwrap().permissions().mode() & 0o777, 0o700);

    let (_, skills) = call(r.addr, "GET", "/skills", None).await;
    let own = skill(&skills, "own:hub-alpha");
    assert_eq!((own["source"].as_str(), own["name"].as_str()), (Some("hub"), Some("Alpha")));
    assert_eq!(call(r.addr, "GET", "/hub/limits", None).await.1, json!({"installed": 1, "max": 30}));
    let (_, list) = call(r.addr, "GET", "/hub/skills", None).await;
    assert_eq!((skill(&list, "alpha")["installed"].as_bool(), skill(&list, "beta")["installed"].as_bool()), (Some(true), Some(false)));

    let (status, v) = call(r.addr, "POST", "/hub/skills/alpha/install", None).await;
    assert_eq!((status, code(&v)), (409, "skill_exists"));
    // An own folder with the same path blocks an install too, and stays as it was.
    std::fs::create_dir_all(r.dir.path().join("skills/hub-beta")).unwrap();
    let (status, v) = call(r.addr, "POST", "/hub/skills/beta/install", None).await;
    assert_eq!((status, code(&v)), (409, "skill_exists"));
    assert!(std::fs::read_dir(r.dir.path().join("skills/hub-beta")).unwrap().next().is_none());
    let (status, v) = call(r.addr, "POST", "/hub/skills/nothere/install", None).await;
    assert_eq!((status, code(&v)), (404, "not_found"));
    let (status, v) = call(r.addr, "POST", "/hub/skills/.hidden/install", None).await;
    assert_eq!((status, code(&v)), (400, "invalid_id"));
}

#[tokio::test]
async fn the_thirty_first_install_is_refused() {
    let mut files = BTreeMap::new();
    for n in 0..31 {
        files.insert(format!("s{n:02}/SKILL.md"), format!("---\nname: S{n}\ndescription: d\n---\nbody {n}"));
    }
    let r = rig_with(files).await;
    set_source(&r).await;
    for n in 0..30 {
        assert_eq!(call(r.addr, "POST", &format!("/hub/skills/s{n:02}/install"), None).await.0, 200, "{n}");
    }
    assert_eq!(call(r.addr, "GET", "/hub/limits", None).await.1, json!({"installed": 30, "max": 30}));
    let (status, v) = call(r.addr, "POST", "/hub/skills/s30/install", None).await;
    assert_eq!((status, code(&v)), (409, "limit_reached"));
    assert!(!r.dir.path().join("skills/hub-s30").exists());
}

#[tokio::test]
async fn a_hand_edit_blocks_uninstall_and_update_until_force() {
    let r = rig().await;
    set_source(&r).await;
    call(r.addr, "POST", "/hub/skills/alpha/install", None).await;
    let file = r.dir.path().join("skills/hub-alpha/SKILL.md");
    std::fs::write(&file, "---\nname: Alpha\ndescription: mine\n---\nmy own words").unwrap();
    let (_, list) = call(r.addr, "GET", "/hub/skills", None).await;
    assert_eq!((skill(&list, "alpha")["handEdited"].as_bool(), skill(&list, "alpha")["updateAvailable"].as_bool()), (Some(true), Some(false)));
    let (status, v) = call(r.addr, "POST", "/hub/skills/alpha/uninstall", None).await;
    assert_eq!((status, code(&v)), (409, "hand_edited"));
    let (status, v) = call(r.addr, "POST", "/hub/skills/alpha/uninstall", Some(json!({"force": false}))).await;
    assert_eq!((status, code(&v)), (409, "hand_edited"));
    let (status, v) = call(r.addr, "POST", "/hub/skills/alpha/uninstall", Some(json!({"force": true, "x": 1}))).await;
    assert_eq!((status, code(&v)), (400, "invalid_body"));
    assert!(file.exists());
    let (status, v) = call(r.addr, "POST", "/hub/skills/alpha/uninstall", Some(json!({"force": true}))).await;
    assert_eq!((status, v["installed"].as_bool(), v["id"].as_str()), (200, Some(false), Some("alpha")));
    assert!(!r.dir.path().join("skills/hub-alpha").exists());
    assert_eq!(call(r.addr, "GET", "/hub/limits", None).await.1, json!({"installed": 0, "max": 30}));
    let (status, v) = call(r.addr, "POST", "/hub/skills/alpha/uninstall", None).await;
    assert_eq!((status, code(&v)), (404, "not_found"));
    // A clean install uninstalls without force.
    call(r.addr, "POST", "/hub/skills/alpha/install", None).await;
    assert_eq!(call(r.addr, "POST", "/hub/skills/alpha/uninstall", None).await.0, 200);
}

#[tokio::test]
async fn update_takes_the_new_text_and_a_hand_edit_needs_force() {
    let r = rig().await;
    set_source(&r).await;
    call(r.addr, "POST", "/hub/skills/alpha/install", None).await;
    let new_text = "---\nname: Alpha\ndescription: Reads notes better\n---\n\nRead the notes twice.\n";
    r.files.lock().unwrap().insert("alpha/SKILL.md".to_owned(), new_text.to_owned());
    // The list is cached for 10 minutes, so it does not see the new text yet. The update fetches the file fresh.
    let (status, updated) = call(r.addr, "POST", "/hub/skills/alpha/update", None).await;
    assert_eq!(status, 200, "{updated}");
    assert_eq!((updated["version"].as_str().unwrap(), updated["installed"].as_bool(), updated["updateAvailable"].as_bool()), (orbit_store::version_of(new_text).as_str(), Some(true), Some(false)));
    let folder = r.dir.path().join("skills/hub-alpha");
    assert_eq!(std::fs::read_to_string(folder.join("SKILL.md")).unwrap(), new_text);
    let meta: Value = serde_json::from_str(&std::fs::read_to_string(folder.join("HUB.json")).unwrap()).unwrap();
    assert_eq!((meta["hash"].as_str().unwrap(), meta["version"].as_str().unwrap()), (orbit_store::fnv_hex(new_text).as_str(), orbit_store::version_of(new_text).as_str()));
    // Hand edit, then a newer remote text.
    std::fs::write(folder.join("SKILL.md"), "hand edited").unwrap();
    let newer = "---\nname: Alpha\ndescription: x\n---\nnewer";
    r.files.lock().unwrap().insert("alpha/SKILL.md".to_owned(), newer.to_owned());
    let (status, v) = call(r.addr, "POST", "/hub/skills/alpha/update", None).await;
    assert_eq!((status, code(&v)), (409, "hand_edited"));
    assert_eq!(std::fs::read_to_string(folder.join("SKILL.md")).unwrap(), "hand edited");
    let (status, _) = call(r.addr, "POST", "/hub/skills/alpha/update", Some(json!({"force": true}))).await;
    assert_eq!(status, 200);
    assert_eq!(std::fs::read_to_string(folder.join("SKILL.md")).unwrap(), newer);
    assert_eq!(std::fs::read_to_string(folder.join("SKILL.backup.md")).unwrap(), "hand edited");
    let (status, v) = call(r.addr, "POST", "/hub/skills/beta/update", None).await;
    assert_eq!((status, code(&v)), (404, "not_found"), "not installed");
}

#[tokio::test]
async fn an_update_shows_when_the_remote_text_differs_from_the_installed_one() {
    let r = rig().await;
    set_source(&r).await;
    call(r.addr, "POST", "/hub/skills/alpha/install", None).await;
    // A new Orbit state with a fresh cache sees the new remote text.
    let (github, _) = start_fake({
        let mut files = seed();
        files.insert("alpha/SKILL.md".to_owned(), "---\nname: Alpha\ndescription: d\n---\nchanged".to_owned());
        files
    })
    .await;
    let api = ApiState::open(r.dir.path()).with_home(r.home.path().to_path_buf()).with_hub_bases(&format!("http://{github}/api"), &format!("http://{github}/raw"));
    let addr = api_kit::start_with(api).await;
    let (_, list) = call(addr, "GET", "/hub/skills", None).await;
    assert_eq!((skill(&list, "alpha")["installed"].as_bool(), skill(&list, "alpha")["updateAvailable"].as_bool()), (Some(true), Some(true)));
}

#[tokio::test]
async fn reject_keeps_no_state_and_answers_with_the_skill() {
    let r = rig().await;
    set_source(&r).await;
    let (status, v) = call(r.addr, "POST", "/hub/skills/beta/reject", None).await;
    assert_eq!((status, v["id"].as_str(), v["installed"].as_bool(), v["pending"].as_bool()), (200, Some("beta"), Some(false), Some(false)));
    assert!(!r.dir.path().join("skills").exists());
}

#[tokio::test]
async fn a_server_that_is_down_gives_502_with_text_that_orbit_wrote() {
    let closed = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap()
    };
    let (dir, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let api = ApiState::open(dir.path()).with_home(home.path().to_path_buf()).with_hub_bases(&format!("http://{closed}/api"), &format!("http://{closed}/raw"));
    let addr = api_kit::start_with(api).await;
    assert_eq!(call(addr, "PUT", "/hub/source", Some(json!({"repo": REPO}))).await.0, 200);
    for (method, path) in [("GET", "/hub/skills"), ("POST", "/hub/skills/alpha/install"), ("POST", "/hub/skills/alpha/reject"), ("POST", "/hub/skills/alpha/update")] {
        let (status, v) = call(addr, method, path, None).await;
        assert_eq!((status, code(&v)), (502, "hub_unreachable"), "{path}");
        assert!(v["error"]["message"].as_str().unwrap().starts_with("Orbit could not read"), "{v}");
    }
    assert!(!dir.path().join("skills").exists());
}

#[tokio::test]
async fn a_repo_that_answers_404_is_unreachable_and_the_status_route_works_without_a_data_folder() {
    let r = rig().await;
    assert_eq!(call(r.addr, "PUT", "/hub/source", Some(json!({"repo": "me/other"}))).await.0, 200);
    let (status, v) = call(r.addr, "GET", "/hub/skills", None).await;
    assert_eq!((status, code(&v)), (502, "hub_unreachable"));
    let none = api_kit::start_with(ApiState::unavailable()).await;
    assert_eq!(call(none, "GET", "/hub/status", None).await, (200, json!({"available": false, "source": null})));
    assert_eq!(call(none, "GET", "/hub/skills", None).await.0, 501);
}
