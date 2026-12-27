//! `/orbit/api/backgrounds` (ADR-169). A real store in a temp folder. Nothing here touches the owner's data.
#[path = "common/api_kit.rs"]
mod api_kit;
mod common;

use api_kit::COOKIE;
use common::{HttpResp, http};
use orbit_proxy::api::ApiState;
use serde_json::{Value, json};
use std::net::SocketAddr;

async fn get(addr: SocketAddr, method: &str, path: &str, extra: &[(&str, &str)]) -> HttpResp {
    let mut headers = vec![("cookie", COOKIE)];
    headers.extend_from_slice(extra);
    http(addr, method, path, &headers, Vec::new()).await
}

fn put(dir: &std::path::Path, name: &str, bytes: &[u8]) {
    let folder = dir.join("backgrounds");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join(name), bytes).unwrap();
}

#[tokio::test]
async fn a_missing_folder_lists_empty_and_serves_404() {
    let dir = tempfile::tempdir().unwrap();
    let addr = api_kit::start_with(ApiState::open(dir.path())).await;
    let resp = get(addr, "GET", "/orbit/api/backgrounds", &[]).await;
    assert_eq!(resp.status.as_u16(), 200);
    assert_eq!(serde_json::from_slice::<Value>(&resp.body).unwrap(), json!({"items": []}));
    assert!(!dir.path().join("backgrounds").exists());
    assert_eq!(get(addr, "GET", "/orbit/api/backgrounds/a.png", &[]).await.status.as_u16(), 404);
}

#[tokio::test]
async fn the_list_and_a_served_picture() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), "panorama.jpg", &[1u8; 300]);
    put(dir.path(), "a.png", &[2u8; 10]);
    put(dir.path(), "x.gif", &[2u8; 10]);
    let addr = api_kit::start_with(ApiState::open(dir.path())).await;

    let list: Value = serde_json::from_slice(&get(addr, "GET", "/orbit/api/backgrounds", &[]).await.body).unwrap();
    let items = list["items"].as_array().unwrap();
    assert_eq!(items.iter().map(|i| i["name"].as_str().unwrap()).collect::<Vec<_>>(), ["a.png", "panorama.jpg"]);
    assert_eq!(items[1]["size"], 300);
    assert!(items[1]["modifiedAt"].as_u64().unwrap() > 1_600_000_000_000);

    let resp = get(addr, "GET", "/orbit/api/backgrounds/panorama.jpg", &[]).await;
    let h = |n: &str| resp.headers.get(n).and_then(|v| v.to_str().ok()).map(str::to_owned);
    assert_eq!(resp.status.as_u16(), 200);
    assert_eq!(resp.body.as_ref(), &[1u8; 300][..]);
    assert_eq!(h("content-type").as_deref(), Some("image/jpeg"));
    assert_eq!(h("content-length").as_deref(), Some("300"));
    assert_eq!(h("cache-control").as_deref(), Some("private, max-age=86400"));
    assert_eq!(h("x-content-type-options").as_deref(), Some("nosniff"));
    let etag = h("etag").unwrap();
    assert!(etag.starts_with('"') && etag.ends_with('"'));

    let again = get(addr, "GET", "/orbit/api/backgrounds/panorama.jpg", &[("if-none-match", &etag)]).await;
    assert_eq!(again.status.as_u16(), 304);
    assert!(again.body.is_empty());
    assert_eq!(again.headers.get("etag").unwrap().to_str().unwrap(), etag);
    let other = get(addr, "GET", "/orbit/api/backgrounds/panorama.jpg", &[("if-none-match", "\"nope\"")]).await;
    assert_eq!(other.status.as_u16(), 200);
    assert_eq!(get(addr, "GET", "/orbit/api/backgrounds/a.png", &[]).await.headers["content-type"], "image/png");

    // other routes keep no-store
    assert_eq!(get(addr, "GET", "/orbit/api/backgrounds", &[]).await.headers["cache-control"], "no-store");
}

#[tokio::test]
async fn tricks_and_other_methods_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), "ok.png", &[1u8; 5]);
    put(dir.path(), ".hidden.png", &[1u8; 5]);
    std::fs::write(dir.path().join("outside.png"), [1u8; 5]).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(dir.path().join("outside.png"), dir.path().join("backgrounds/link.png")).unwrap();
    let addr = api_kit::start_with(ApiState::open(dir.path())).await;
    for bad in ["..%2F..%2Fetc%2Fpasswd", "%2e%2e", "%2e%2e%2foutside.png", "a/b.png", ".hidden.png", "link.png", "%252e%252e", "ok.png%00", "ok.png%0a", "..%5Coutside.png", "missing.png"] {
        let status = get(addr, "GET", &format!("/orbit/api/backgrounds/{bad}"), &[]).await.status.as_u16();
        assert_eq!(status, 404, "{bad}");
    }
    let body: Value = serde_json::from_slice(&get(addr, "GET", "/orbit/api/backgrounds/missing.png", &[]).await.body).unwrap();
    assert_eq!(body["error"]["code"], "not_found");
    let origin = format!("http://{addr}");
    for method in ["POST", "PUT", "PATCH"] {
        let resp = get(addr, method, "/orbit/api/backgrounds/ok.png", &[("origin", &origin)]).await;
        assert_eq!(resp.status.as_u16(), 405, "{method}");
    }
    for method in ["PUT", "DELETE", "PATCH"] {
        let resp = get(addr, method, "/orbit/api/backgrounds", &[("origin", &origin)]).await;
        assert_eq!(resp.status.as_u16(), 405, "{method}");
    }
    assert!(dir.path().join("backgrounds/ok.png").exists());
}

#[tokio::test]
async fn the_routes_need_the_sign_in() {
    let dir = tempfile::tempdir().unwrap();
    let addr = api_kit::start_with(ApiState::open(dir.path())).await;
    assert_eq!(http(addr, "GET", "/orbit/api/backgrounds", &[], Vec::new()).await.status.as_u16(), 401);
    assert_eq!(http(addr, "GET", "/orbit/api/backgrounds/a.png", &[], Vec::new()).await.status.as_u16(), 401);
}

const JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];
const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 9, 9];

async fn post(addr: SocketAddr, query: &str, body: Vec<u8>) -> HttpResp {
    let origin = format!("http://{addr}");
    http(addr, "POST", &format!("/orbit/api/backgrounds{query}"), &[("cookie", COOKIE), ("origin", &origin), ("content-type", "text/plain")], body).await
}

fn code(resp: &HttpResp) -> String {
    serde_json::from_slice::<Value>(&resp.body).unwrap()["error"]["code"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn an_upload_is_listed_served_and_removed() {
    let dir = tempfile::tempdir().unwrap();
    let addr = api_kit::start_with(ApiState::open(dir.path())).await;
    let resp = post(addr, "?name=holiday%20photo.png", JPEG.to_vec()).await;
    assert_eq!(resp.status.as_u16(), 201);
    let made: Value = serde_json::from_slice(&resp.body).unwrap();
    assert_eq!((made["name"].as_str(), made["size"].as_u64()), (Some("holiday photo.jpg"), Some(JPEG.len() as u64)));
    assert!(made["modifiedAt"].as_u64().unwrap() > 1_600_000_000_000);
    assert_eq!(resp.headers["cache-control"], "no-store");

    let list: Value = serde_json::from_slice(&get(addr, "GET", "/orbit/api/backgrounds", &[]).await.body).unwrap();
    assert_eq!(list["items"][0]["name"], "holiday photo.jpg");
    let got = get(addr, "GET", "/orbit/api/backgrounds/holiday%20photo.jpg", &[]).await;
    assert_eq!((got.status.as_u16(), got.body.as_ref(), got.headers["content-type"].to_str().unwrap()), (200, JPEG, "image/jpeg"));

    let same = post(addr, "?name=holiday%20photo.png", JPEG.to_vec()).await;
    assert_eq!(serde_json::from_slice::<Value>(&same.body).unwrap()["name"], "holiday photo-2.jpg");

    let origin = format!("http://{addr}");
    let del = get(addr, "DELETE", "/orbit/api/backgrounds/holiday%20photo.jpg", &[("origin", &origin)]).await;
    assert_eq!((del.status.as_u16(), del.body.len()), (204, 0));
    assert_eq!(get(addr, "GET", "/orbit/api/backgrounds/holiday%20photo.jpg", &[]).await.status.as_u16(), 404);
    let again = get(addr, "DELETE", "/orbit/api/backgrounds/holiday%20photo.jpg", &[("origin", &origin)]).await;
    assert_eq!((again.status.as_u16(), code(&again)), (404, "not_found".to_owned()));
}

#[tokio::test]
async fn bad_uploads_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let addr = api_kit::start_with(ApiState::open(dir.path())).await;
    let text = post(addr, "?name=x.jpg", b"not a picture".to_vec()).await;
    assert_eq!((text.status.as_u16(), code(&text)), (415, "unsupported_type".to_owned()));
    assert!(String::from_utf8_lossy(&text.body).contains("Use a JPG, PNG or WebP picture."));
    assert_eq!(post(addr, "", Vec::new()).await.status.as_u16(), 415);

    let mut edge = PNG.to_vec();
    edge.resize(12 * 1024 * 1024, 0);
    assert_eq!(post(addr, "?name=edge", edge.clone()).await.status.as_u16(), 201);
    edge.push(0);
    let big = post(addr, "?name=big", edge).await;
    assert_eq!((big.status.as_u16(), code(&big)), (413, "too_large".to_owned()));
    assert!(!dir.path().join("backgrounds/big.png").exists());
    let names: Vec<_> = std::fs::read_dir(dir.path().join("backgrounds")).unwrap().flatten().map(|e| e.file_name()).collect();
    assert_eq!(names.len(), 1, "{names:?}");
}

#[tokio::test]
async fn the_folder_holds_at_most_50() {
    let dir = tempfile::tempdir().unwrap();
    for i in 0..50 {
        put(dir.path(), &format!("p{i:02}.png"), PNG);
    }
    let addr = api_kit::start_with(ApiState::open(dir.path())).await;
    let full = post(addr, "?name=more.png", PNG.to_vec()).await;
    assert_eq!((full.status.as_u16(), code(&full)), (409, "too_many".to_owned()));
    assert!(String::from_utf8_lossy(&full.body).contains("Remove a picture first."));
}

#[tokio::test]
async fn a_path_in_the_name_stays_in_the_folder() {
    let dir = tempfile::tempdir().unwrap();
    let addr = api_kit::start_with(ApiState::open(dir.path())).await;
    for (query, stored) in [
        ("?name=../x.png", "x.png"),
        ("?name=..%2F..%2Fx", "x-2.png"),
        ("?name=..%5C..%5Cy.png", "y.png"),
        ("?name=%2Fetc%2Fpasswd", "passwd.png"),
        ("?name=a%00b.png", "ab.png"),
        ("?name=", "picture.png"),
        ("", "picture-2.png"),
        ("?name=%FF%FE.png", "picture-3.png"),
    ] {
        let resp = post(addr, query, PNG.to_vec()).await;
        assert_eq!(resp.status.as_u16(), 201, "{query}");
        assert_eq!(serde_json::from_slice::<Value>(&resp.body).unwrap()["name"], stored, "{query}");
    }
    assert!(!dir.path().join("x.png").exists() && !dir.path().join("etc").exists());
    assert!(std::fs::read_dir(dir.path()).unwrap().flatten().all(|e| !["x.png", "y.png", "passwd.png", "ab.png"].contains(&e.file_name().to_str().unwrap())));
}

#[cfg(unix)]
#[tokio::test]
async fn a_link_is_never_written_through_or_removed() {
    let dir = tempfile::tempdir().unwrap();
    let outside = dir.path().join("outside.png");
    std::fs::write(&outside, b"keep").unwrap();
    std::fs::create_dir(dir.path().join("backgrounds")).unwrap();
    std::os::unix::fs::symlink(&outside, dir.path().join("backgrounds/t.png")).unwrap();
    let addr = api_kit::start_with(ApiState::open(dir.path())).await;
    let resp = post(addr, "?name=t.png", PNG.to_vec()).await;
    assert_eq!(serde_json::from_slice::<Value>(&resp.body).unwrap()["name"], "t-2.png");
    assert_eq!(std::fs::read(&outside).unwrap(), b"keep");
    let origin = format!("http://{addr}");
    assert_eq!(get(addr, "DELETE", "/orbit/api/backgrounds/t.png", &[("origin", &origin)]).await.status.as_u16(), 404);
    assert!(outside.exists());
}

#[tokio::test]
async fn delete_checks_the_name_and_skips_foreign_files() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), "note.txt", b"x");
    put(dir.path(), ".hidden.png", b"x");
    std::fs::write(dir.path().join("outside.png"), b"x").unwrap();
    let addr = api_kit::start_with(ApiState::open(dir.path())).await;
    let origin = format!("http://{addr}");
    for bad in ["note.txt", ".hidden.png", "..%2Foutside.png", "%2e%2e", "missing.png"] {
        let resp = get(addr, "DELETE", &format!("/orbit/api/backgrounds/{bad}"), &[("origin", &origin)]).await;
        assert_eq!(resp.status.as_u16(), 404, "{bad}");
    }
    assert!(dir.path().join("backgrounds/note.txt").exists() && dir.path().join("backgrounds/.hidden.png").exists() && dir.path().join("outside.png").exists());
}

#[tokio::test]
async fn writes_need_the_sign_in_and_the_origin() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), "a.png", PNG);
    let addr = api_kit::start_with(ApiState::open(dir.path())).await;
    let origin = format!("http://{addr}");
    assert_eq!(http(addr, "POST", "/orbit/api/backgrounds?name=b", &[("origin", &origin)], PNG.to_vec()).await.status.as_u16(), 401);
    assert_eq!(http(addr, "DELETE", "/orbit/api/backgrounds/a.png", &[("origin", &origin)], Vec::new()).await.status.as_u16(), 401);
    let no_origin = http(addr, "POST", "/orbit/api/backgrounds?name=b", &[("cookie", COOKIE)], PNG.to_vec()).await;
    assert!(no_origin.status.is_client_error() && no_origin.status.as_u16() != 405);
    assert_eq!(http(addr, "DELETE", "/orbit/api/backgrounds/a.png", &[("cookie", COOKIE)], Vec::new()).await.status.as_u16(), 403);
    assert!(dir.path().join("backgrounds/a.png").exists());
    assert_eq!(std::fs::read_dir(dir.path().join("backgrounds")).unwrap().count(), 1);
}
