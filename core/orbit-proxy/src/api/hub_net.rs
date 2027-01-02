//! The only outbound calls of the hub (ADR-090). Two hosts, both fixed in this file: `api.github.com` (a folder list) and
//! `raw.githubusercontent.com` (a file). HTTPS only. The proxy has no TLS client, so it runs the system `curl` (no shell), with a clean
//! environment, no input, no error output, a size limit, a time limit and no redirect. An address is built only from a checked repo
//! (`owner/repo`) and a checked folder name. Text that curl returns is data: it never reaches a log or a shell.
use futures_util::StreamExt;
use orbit_store::{HUB_FOLDER_MAX, folder_name_ok, repo_ok};
use serde_json::Value;
use std::{
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{process::Command, time::timeout};

const API_BASE: &str = "https://api.github.com";
const RAW_BASE: &str = "https://raw.githubusercontent.com";
const FILE_MAX: &str = "262144";
const CALL_LIMIT: Duration = Duration::from_secs(15);
const CACHE_TTL: Duration = Duration::from_secs(600);
const SKILL_TEXT_MAX: usize = 64 * 1024;
const FOLDERS_MAX: usize = 60;
const PARALLEL: usize = 6;
const CURL_HTTP_ERROR: i32 = 22;
const SKILLS_DIR: &str = "skills";
const SKILLS_PREFIX: &str = "skills/";

/// One skill folder of the source repo, with the text of its `SKILL.md`.
#[derive(Debug, Clone)]
pub struct Remote {
    pub folder: String,
    /// `""` for a folder at the root, `"skills/"` for a folder inside `skills/`.
    pub prefix: &'static str,
    pub text: String,
}

/// A fetch that did not end in a file. `Missing`: the host answered with an error status (for example 404). `Unreachable`: anything else.
#[derive(Debug, PartialEq, Eq)]
pub enum FetchError {
    Missing,
    Unreachable,
}

struct Cached {
    at: Instant,
    repo: String,
    items: Arc<Vec<Remote>>,
}

#[derive(Clone)]
pub struct HubNet {
    api_base: String,
    raw_base: String,
    /// True only after `with_bases`: then curl may use plain HTTP, for a test server on this machine.
    plain_http: bool,
    cache: Arc<Mutex<Option<Cached>>>,
}

impl Default for HubNet {
    fn default() -> Self {
        Self { api_base: API_BASE.to_owned(), raw_base: RAW_BASE.to_owned(), plain_http: false, cache: Arc::default() }
    }
}

fn folder_ok(folder: &str) -> bool {
    folder.len() <= HUB_FOLDER_MAX && folder_name_ok(folder)
}

impl HubNet {
    /// Tests only: use these bases instead of the two hosts, and let curl speak plain HTTP.
    pub fn with_bases(api: &str, raw: &str) -> Self {
        Self { api_base: api.trim_end_matches('/').to_owned(), raw_base: raw.trim_end_matches('/').to_owned(), plain_http: true, cache: Arc::default() }
    }

    /// `<api>/repos/<repo>/contents/<dir>`. `None` when a part fails its check.
    pub fn contents_url(&self, repo: &str, dir: &str) -> Option<String> {
        let dir_ok = dir.is_empty() || dir == SKILLS_DIR;
        (repo_ok(repo) && dir_ok).then(|| format!("{}/repos/{repo}/contents/{dir}", self.api_base))
    }

    /// `<raw>/<repo>/HEAD/<prefix><folder>/SKILL.md`. `None` when a part fails its check.
    pub fn raw_url(&self, repo: &str, prefix: &str, folder: &str) -> Option<String> {
        let prefix_ok = prefix.is_empty() || prefix == SKILLS_PREFIX;
        (repo_ok(repo) && prefix_ok && folder_ok(folder)).then(|| format!("{}/{repo}/HEAD/{prefix}{folder}/SKILL.md", self.raw_base))
    }

    /// The arguments of one curl call. `-q` is first: curl reads no config file.
    pub fn curl_args(&self, url: &str) -> Vec<String> {
        let proto = if self.plain_http { "=http,https" } else { "=https" };
        let mut args: Vec<String> =
            ["-q", "--silent", "--show-error", "--fail", "--proto", proto, "--tlsv1.2", "--max-redirs", "0", "--max-time", "10", "--max-filesize", FILE_MAX]
                .into_iter()
                .map(str::to_owned)
                .collect();
        args.extend(["-H", "Accept: application/vnd.github+json", "-H", "User-Agent: Orbit"].map(str::to_owned));
        args.push(url.to_owned());
        args
    }

    async fn fetch(&self, url: Option<String>) -> Result<Vec<u8>, FetchError> {
        let url = url.ok_or(FetchError::Unreachable)?;
        let mut command = Command::new("curl");
        #[cfg(windows)]
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        command.args(self.curl_args(&url)).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).env_clear().kill_on_drop(true);
        for name in ["PATH", "HOME"] {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
        let output = timeout(CALL_LIMIT, command.output()).await.map_err(|_| FetchError::Unreachable)?.map_err(|_| FetchError::Unreachable)?;
        match output.status.code() {
            Some(0) => Ok(output.stdout),
            Some(CURL_HTTP_ERROR) => Err(FetchError::Missing),
            _ => Err(FetchError::Unreachable),
        }
    }

    /// The names of the folders in one repo folder.
    async fn folders(&self, repo: &str, dir: &str) -> Result<Vec<String>, FetchError> {
        let bytes = self.fetch(self.contents_url(repo, dir)).await?;
        let Ok(Value::Array(entries)) = serde_json::from_slice::<Value>(&bytes) else { return Err(FetchError::Unreachable) };
        Ok(entries.iter().filter(|e| e["type"] == "dir").filter_map(|e| e["name"].as_str()).filter(|name| folder_ok(name)).map(str::to_owned).collect())
    }

    /// The text of one `SKILL.md`. A file that is too large, not UTF-8 or with a null byte is `Missing`.
    pub async fn skill_text(&self, repo: &str, prefix: &str, folder: &str) -> Result<String, FetchError> {
        let bytes = self.fetch(self.raw_url(repo, prefix, folder)).await?;
        let text = String::from_utf8(bytes).map_err(|_| FetchError::Missing)?;
        if text.len() > SKILL_TEXT_MAX || text.contains('\0') {
            return Err(FetchError::Missing);
        }
        Ok(text)
    }

    /// The skills of the source repo. The answer is kept for 10 minutes.
    pub async fn index(&self, repo: &str) -> Result<Arc<Vec<Remote>>, FetchError> {
        if let Some(hit) = self.cached(repo) {
            return Ok(hit);
        }
        let root = self.folders(repo, "").await?;
        let mut found: Vec<(bool, String)> = root.iter().filter(|f| *f != SKILLS_DIR).map(|f| (false, f.clone())).collect();
        if root.iter().any(|f| f == SKILLS_DIR) {
            // A failed `skills` list is not an error: the root list worked.
            for folder in self.folders(repo, SKILLS_DIR).await.unwrap_or_default() {
                if !found.iter().any(|(_, name)| *name == folder) {
                    found.push((true, folder));
                }
            }
        }
        found.truncate(FOLDERS_MAX);
        let results: Vec<_> = futures_util::stream::iter(found)
            .map(|(inside, folder): (bool, String)| async move {
                let text = self.skill_text(repo, if inside { SKILLS_PREFIX } else { "" }, &folder).await;
                (inside, folder, text)
            })
            .buffered(PARALLEL)
            .collect()
            .await;
        let mut items = Vec::new();
        for (inside, folder, result) in results {
            match result {
                Ok(text) => items.push(Remote { folder, prefix: if inside { SKILLS_PREFIX } else { "" }, text }),
                Err(FetchError::Missing) => {}
                Err(FetchError::Unreachable) => return Err(FetchError::Unreachable),
            }
        }
        items.sort_by(|a, b| a.folder.cmp(&b.folder));
        let items = Arc::new(items);
        if let Ok(mut slot) = self.cache.lock() {
            *slot = Some(Cached { at: Instant::now(), repo: repo.to_owned(), items: items.clone() });
        }
        Ok(items)
    }

    fn cached(&self, repo: &str) -> Option<Arc<Vec<Remote>>> {
        let slot = self.cache.lock().ok()?;
        slot.as_ref().filter(|c| c.repo == repo && c.at.elapsed() < CACHE_TTL).map(|c| c.items.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_two_hosts_are_built_and_only_from_checked_parts() {
        let net = HubNet::default();
        assert_eq!(net.contents_url("me/skills", "").as_deref(), Some("https://api.github.com/repos/me/skills/contents/"));
        assert_eq!(net.contents_url("me/skills", "skills").as_deref(), Some("https://api.github.com/repos/me/skills/contents/skills"));
        assert_eq!(net.raw_url("me/skills", "skills/", "alpha").as_deref(), Some("https://raw.githubusercontent.com/me/skills/HEAD/skills/alpha/SKILL.md"));
        assert_eq!(net.raw_url("me/skills", "", "alpha").as_deref(), Some("https://raw.githubusercontent.com/me/skills/HEAD/alpha/SKILL.md"));
        for bad_repo in ["x", "a/b/c", "a/b?x", "a/../b", "evil.test@a/b"] {
            assert_eq!(net.contents_url(bad_repo, ""), None, "{bad_repo}");
            assert_eq!(net.raw_url(bad_repo, "", "a"), None, "{bad_repo}");
        }
        for bad_folder in ["..", "a/b", "", ".x", "a?b", &"a".repeat(61)] {
            assert_eq!(net.raw_url("me/skills", "", bad_folder), None, "{bad_folder}");
        }
        assert_eq!(net.contents_url("me/skills", "other"), None);
        assert_eq!(net.raw_url("me/skills", "../", "a"), None);
    }

    #[test]
    fn curl_runs_without_a_config_file_and_speaks_https_only_in_production() {
        let args = HubNet::default().curl_args("https://api.github.com/x");
        assert_eq!(args[0], "-q");
        let line = args.join(" ");
        for part in ["--proto =https", "--tlsv1.2", "--max-redirs 0", "--max-time 10", "--max-filesize 262144", "--fail", "Accept: application/vnd.github+json", "User-Agent: Orbit"] {
            assert!(line.contains(part), "{part}");
        }
        assert!(!line.contains("http,https"));
        assert_eq!(args.last().map(String::as_str), Some("https://api.github.com/x"));
        let test = HubNet::with_bases("http://127.0.0.1:1/", "http://127.0.0.1:2").curl_args("http://127.0.0.1:1/x").join(" ");
        assert!(test.contains("--proto =http,https"));
    }
}
