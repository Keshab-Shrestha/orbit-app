//! The launch sequence, with no window and no Tauri: find the files, start the sidecar and the proxy.
//! The GUI and the smoke mode both call [`start`]. On any exit path call [`Stack::shutdown`].
use anyhow::{Context, bail};
use orbit_proxy::{
    Handle,
    config::{Config, SidecarMode},
    enter::random_hex,
    sidecar::SpawnConfig,
};
use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
};

pub const BUNDLE_ID: &str = "dev.orbit.app";
const PORT_FILE: &str = "proxy-port";

/// The data folder of Orbit: `ORBIT_HOME` (absolute), else `~/.orbit`. Created with mode 0700 when missing.
/// A new empty folder next to the old app data folder gets one line in the launcher log (no copy, no read).
pub fn data_dir() -> anyhow::Result<PathBuf> {
    let home = std::env::var_os("HOME");
    let dir = resolve_data_dir(std::env::var_os("ORBIT_HOME"), home.as_deref().map(Path::new))?;
    let created = ensure_private_dir(&dir)?;
    if created && let Some(home) = home {
        let old = Path::new(&home).join("Library/Application Support").join(BUNDLE_ID).join("orbit.sqlite");
        if old.exists() {
            note_old_folder(&dir);
        }
    }
    Ok(dir)
}

/// Pure rule: a non-empty `ORBIT_HOME` wins and must be absolute. Else `<home>/.orbit`.
fn resolve_data_dir(env: Option<std::ffi::OsString>, home: Option<&Path>) -> anyhow::Result<PathBuf> {
    if let Some(dir) = env.filter(|d| !d.is_empty()) {
        let dir = PathBuf::from(dir);
        if !dir.is_absolute() {
            bail!("ORBIT_HOME must be an absolute path, got {}", dir.display());
        }
        return Ok(dir);
    }
    Ok(home.context("HOME is not set")?.join(".orbit"))
}

/// Create the folder (and missing parents) with mode 0700. An existing folder keeps its mode. True when created.
fn ensure_private_dir(dir: &Path) -> anyhow::Result<bool> {
    use std::os::unix::fs::DirBuilderExt;
    if dir.is_dir() {
        return Ok(false);
    }
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir).with_context(|| format!("create {}", dir.display()))?;
    Ok(true)
}

fn note_old_folder(data: &Path) {
    let launcher = log_dir(data);
    if std::fs::create_dir_all(&launcher).is_err() {
        return;
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(launcher.join("app.log")) {
        use std::io::Write;
        let _ = writeln!(f, "Orbit data folder is now ~/.orbit. The old folder is unchanged and unused.");
    }
}

/// Folder with the launcher's own logs.
pub fn log_dir(data: &Path) -> PathBuf {
    data.join("launcher")
}

/// Files the app ships: `node` and `sidecar/`. In the bundle they sit in `Contents/Resources`.
/// For a dev build, `ORBIT_RESOURCE_DIR` or the `resources/` folder of the desktop crate.
pub fn resource_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("ORBIT_RESOURCE_DIR").filter(|d| !d.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
    let bundled = exe.parent()?.parent()?.join("Resources");
    if bundled.join("sidecar").is_dir() {
        return Some(bundled);
    }
    dev_resource_dir()
}

/// A debug build also looks in the `resources/` folder of the desktop crate. A release build has no such fallback:
/// the folder is a path on the machine that built it, and it would put that path inside the shipped program.
#[cfg(debug_assertions)]
fn dev_resource_dir() -> Option<PathBuf> {
    let dev = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources");
    dev.join("sidecar").is_dir().then_some(dev)
}

#[cfg(not(debug_assertions))]
fn dev_resource_dir() -> Option<PathBuf> {
    None
}

/// What to run. `ORBIT_NODE_BIN` beats the bundled `node`, which beats `node` on PATH (dev builds only).
pub struct Layout {
    pub node: String,
    pub sidecar_dir: PathBuf,
    pub entry: PathBuf,
}

pub fn layout() -> anyhow::Result<Layout> {
    let res = resource_dir();
    let sidecar_dir = match (std::env::var_os("ORBIT_SIDECAR_DIR"), &res) {
        (Some(d), _) if !d.is_empty() => PathBuf::from(d),
        (_, Some(r)) => r.join("sidecar"),
        _ => bail!("no sidecar found: build the app with scripts/build-app.sh or set ORBIT_SIDECAR_DIR"),
    };
    let entry = ["dist/bin.mjs", "src/bin.ts"]
        .iter()
        .map(PathBuf::from)
        .find(|e| sidecar_dir.join(e).is_file())
        .with_context(|| format!("no dist/bin.mjs or src/bin.ts in {}", sidecar_dir.display()))?;
    let bundled_node = res.map(|r| r.join("node")).filter(|n| n.is_file());
    let node = match (std::env::var("ORBIT_NODE_BIN").ok().filter(|n| !n.is_empty()), bundled_node) {
        (Some(n), _) => n,
        (None, Some(n)) => n.display().to_string(),
        (None, None) => "node".to_string(), // dev fallback: found on PATH
    };
    Ok(Layout { node, sidecar_dir, entry })
}

/// Everything that runs: the sidecar and the proxy.
pub struct Stack {
    pub(crate) plugin_channel: (String,String),
    pub proxy: Handle,
    /// The key helper bridge. `None` when there is no helper binary.
    pub native: Option<crate::native::Bridge>,
    pub screen: Option<orbit_proxy::computer::screen::Bridge>,
}

impl Stack {
    pub fn url(&self) -> String {
        self.proxy.url()
    }

    /// A one-time URL. The window opens it and is signed in without a pairing screen.
    pub fn enter_url(&self) -> anyhow::Result<String> {
        self.proxy.enter_url()?.context("no launch credential")
    }

    /// Stop the native/screen helpers and the proxy+sidecar concurrently so shutdown stays prompt.
    pub async fn shutdown(self) {
        let native = async {
            if let Some(native) = self.native {
                native.shutdown().await;
            }
        };
        let screen = async {
            if let Some(screen) = self.screen {
                screen.shutdown().await;
            }
        };
        tokio::join!(native, screen, self.proxy.shutdown());
    }
}

/// The port of the last run when it is free, so the web storage of the window (per origin) survives a restart.
fn preferred_port(data: &Path) -> u16 {
    let file = log_dir(data).join(PORT_FILE);
    std::fs::read_to_string(file).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0)
}

pub async fn start(data: &Path) -> anyhow::Result<Stack> {
    start_with_helpers(data,true).await
}

pub async fn start_engine(data:&Path) -> anyhow::Result<Stack> {
    start_with_helpers(data,false).await
}

async fn start_with_helpers(data:&Path,foreground:bool) -> anyhow::Result<Stack> {
    let layout = layout()?;
    let launcher = log_dir(data);
    std::fs::create_dir_all(&launcher).with_context(|| format!("create {}", launcher.display()))?;
    tracing::info!(node = %layout.node, sidecar = %layout.sidecar_dir.display(), entry = %layout.entry.display(), data = %data.display(), "launch");
    let bootstrap=random_hex().context("make the launch credential")?;
    let plugin_channel = orbit_proxy::enter::plugin_channel(&bootstrap);
    let spawn = SpawnConfig {
        node: layout.node,
        sidecar_dir: layout.sidecar_dir,
        entry: layout.entry,
        bootstrap_token: Some(bootstrap),
        data_dir: data.to_path_buf(),
        log_path: launcher.join("sidecar.log"),
    };
    let config = |port: u16| Config { listen: ([127, 0, 0, 1], port).into(), sidecar: SidecarMode::Spawn(spawn.clone()) };
    let preferred = preferred_port(data);
    let proxy = match orbit_proxy::run_embedded(config(preferred)).await {
        Ok(p) => p,
        Err(err) if preferred != 0 && is_addr_in_use(&err) => {
            tracing::info!(preferred, "last port is taken, using a free one");
            orbit_proxy::run_embedded(config(0)).await?
        }
        Err(err) => return Err(err),
    };
    if let Err(err) = std::fs::write(launcher.join(PORT_FILE), proxy.port().to_string()) {
        tracing::warn!(%err, "could not save the proxy port");
    }
    if !foreground { return Ok(Stack {proxy,native:None,screen:None,plugin_channel}); }
    let native = crate::native::helper_path().map(|bin| {
        tracing::info!(helper = %bin.display(), "key helper found");
        crate::native::Bridge::start(proxy.native_hub(), bin, launcher.join("orbit-keys.log"), crate::native::DEFAULT_BACKOFF)
    });
    let screen = screen_helper_path().map(|bin| orbit_proxy::computer::screen::Bridge::start(proxy.computer_hub(), bin));
    Ok(Stack { proxy, native, screen, plugin_channel })
}

/// Headless smoke never discovers a real screen helper; fixture binaries require an explicit path.
pub(crate) fn screen_helper_path() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("ORBIT_SCREEN_BIN").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(path));
    }
    if std::env::var_os("ORBIT_HEADLESS_SMOKE").is_some_and(|v| v == "1") {
        return None;
    }
    let path = std::env::current_exe().ok()?.parent()?.join("orbit-screen");
    path.is_file().then_some(path)
}

fn is_addr_in_use(err: &anyhow::Error) -> bool {
    err.downcast_ref::<std::io::Error>().is_some_and(|e| e.kind() == ErrorKind::AddrInUse)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_dir_rule() {
        let home = Path::new("/h");
        assert_eq!(resolve_data_dir(Some("/env/x".into()), Some(home)).unwrap(), PathBuf::from("/env/x"));
        assert_eq!(resolve_data_dir(None, Some(home)).unwrap(), PathBuf::from("/h/.orbit"));
        assert_eq!(resolve_data_dir(Some("".into()), Some(home)).unwrap(), PathBuf::from("/h/.orbit"));
        let err = resolve_data_dir(Some("rel/dir".into()), Some(home)).unwrap_err();
        assert!(err.to_string().contains("absolute"));
        assert!(resolve_data_dir(None, None).is_err());
    }

    #[test]
    fn ensure_private_dir_makes_0700_and_keeps_an_existing_mode() {
        use std::os::unix::fs::PermissionsExt;
        let base = std::env::temp_dir().join(format!("orbit-desktop-home-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let dir = base.join(".orbit");
        assert!(ensure_private_dir(&dir).unwrap());
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o750)).unwrap();
        assert!(!ensure_private_dir(&dir).unwrap());
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o750);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn preferred_port_reads_the_saved_port_and_defaults_to_any() {
        let dir = std::env::temp_dir().join(format!("orbit-desktop-port-{}", std::process::id()));
        assert_eq!(preferred_port(&dir), 0);
        std::fs::create_dir_all(log_dir(&dir)).unwrap();
        std::fs::write(log_dir(&dir).join(PORT_FILE), "40123\n").unwrap();
        assert_eq!(preferred_port(&dir), 40123);
        std::fs::write(log_dir(&dir).join(PORT_FILE), "junk").unwrap();
        assert_eq!(preferred_port(&dir), 0);
    }

    #[test]
    fn layout_prefers_the_explicit_sidecar_dir_and_finds_the_entry() {
        let dir = std::env::temp_dir().join(format!("orbit-desktop-layout-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("dist")).unwrap();
        std::fs::write(dir.join("dist/bin.mjs"), "").unwrap();
        // SAFETY of env use: this is the only test that touches these variables.
        unsafe {
            std::env::set_var("ORBIT_SIDECAR_DIR", &dir);
            std::env::set_var("ORBIT_NODE_BIN", "/x/node");
        }
        let l = layout().unwrap();
        assert_eq!(l.entry, PathBuf::from("dist/bin.mjs"));
        assert_eq!(l.node, "/x/node");
        assert_eq!(l.sidecar_dir, dir);
    }
}
