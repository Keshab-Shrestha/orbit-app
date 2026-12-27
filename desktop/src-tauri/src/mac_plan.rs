use orbit_proxy::computer::hub::MacPlanLease;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};
use tokio::{
    io::AsyncWriteExt,
    process::Command,
    time::{sleep, timeout},
};

#[derive(Default)]
pub struct Plans {
    running: Mutex<Option<Value>>,
    stop: AtomicBool,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn hash(data: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(data))
}

const SAVE: &str = "Could not save Mac workflow history. Check the last action before continuing.";
fn history(path: &Path) -> Result<Vec<Value>, String> {
    match fs::read(path) {
        Ok(raw) => serde_json::from_slice(&raw).map_err(|_| SAVE.into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(_) => Err(SAVE.into()),
    }
}

fn save(path: &Path, row: &Value) -> Result<(), String> {
    let mut rows = history(path)?;
    rows.retain(|r| r["id"] != row["id"]);
    rows.insert(0, row.clone());
    rows.truncate(60);
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap()).map_err(|_| SAVE)?;
    serde_json::to_writer(&mut tmp, &rows).map_err(|_| SAVE)?;
    tmp.as_file().sync_all().map_err(|_| SAVE)?;
    tmp.persist(path).map_err(|_| SAVE)?;
    Ok(())
}

fn identity(root: &Path) -> Result<String, String> {
    let err = "The project folder changed or is offline.";
    let meta = fs::metadata(root).map_err(|_| err)?;
    if !root.is_absolute()
        || root.parent().is_none()
        || !meta.is_dir()
        || root.canonicalize().map_err(|_| err)? != root
    {
        return Err(err.into());
    }
    Ok(format!("{}:{}", meta.dev(), meta.ino()))
}

fn label(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "inspect" => "Count visible items in the project folder",
        "report" => "Save and verify a new project report",
        "finder" => "Open the project in Finder",
        "terminal" => "Open the project in Terminal",
        "editor" => "Open the project in VS Code",
        "browser" => "Open the research link in Safari",
        "clipboard" => "Replace the clipboard with the prepared text",
        "note" => "Create a note in the default Notes folder",
        "calendar" => "Add a 30-minute Calendar event",
        "reminder" => "Create a timed reminder in the default list",
        _ => return None,
    })
}

struct Plan {
    root: PathBuf,
    stamp: String,
    id: String,
    mode: String,
    steps: Vec<String>,
    text: String,
    link: String,
    calendar: String,
    when: u64,
}

impl Plan {
    fn parse(input: &Value) -> Result<Self, String> {
        let field = |name: &str| input[name].as_str().unwrap_or_default().trim().to_owned();
        let mode = field("mode");
        let raw_root = input["root"].as_str().unwrap_or_default();
        let root = PathBuf::from(raw_root);
        let stamp = identity(&root)?;
        let text = field("text");
        let link = field("link");
        let calendar = field("calendar");
        let when = input["when"].as_u64().unwrap_or_default();
        let raw = input["steps"].as_array().ok_or("Choose a workflow.")?;
        let mut steps = vec![];
        if !matches!(mode.as_str(), "supervised" | "autonomous" | "away")
            || raw.is_empty()
            || raw.len() > 10
            || text.len() > 4000
            || link.len() > 1024
            || calendar.len() > 150
            || root.as_os_str().len() > 4096
        {
            return Err("Check mode, steps and text length.".into());
        }
        if root != Path::new(raw_root.trim())
            || [&field("root"), &link, &calendar]
                .iter()
                .any(|s| s.chars().any(char::is_control))
            || [&text, &link, &calendar, &field("root")].iter().any(|s| {
                s.contains([
                    '\u{202a}', '\u{202b}', '\u{202d}', '\u{202e}', '\u{2066}', '\u{2067}',
                    '\u{2068}', '\u{2069}', '\0',
                ])
            })
        {
            return Err("Remove control characters from the plan.".into());
        }
        for entry in raw {
            let kind = entry.as_str().unwrap_or_default();
            if label(kind).is_none()
                || steps.iter().any(|s| s == kind)
                || (mode != "supervised" && !matches!(kind, "inspect" | "report"))
            {
                return Err("This mode only allows unique background-safe actions.".into());
            }
            if matches!(kind, "note" | "clipboard" | "reminder" | "calendar") && text.is_empty() {
                return Err("Add the text to use.".into());
            }
            if matches!(kind, "reminder" | "calendar")
                && (text.len() > 200
                    || text.contains(['\n', '\r'])
                    || when <= now()
                    || when > now() + 315360000000
                    || (kind == "calendar" && calendar.is_empty()))
            {
                return Err("Choose a future time and a short single-line title. Events need a calendar name.".into());
            }
            if kind == "browser"
                && !tauri::Url::parse(&link).is_ok_and(|u| {
                    u.scheme() == "https"
                        && u.username().is_empty()
                        && u.password().is_none()
                        && u.host().is_some()
                })
            {
                return Err("Choose an HTTPS link without credentials.".into());
            }
            steps.push(kind.to_string());
        }
        let id = hash(json!([root, stamp, mode, steps, text, link, calendar, when]).to_string());
        Ok(Self {
            root,
            stamp,
            id,
            mode,
            steps,
            text,
            link,
            calendar,
            when,
        })
    }

    fn report_name(&self) -> String {
        format!("Orbit-report-{}.txt", &self.id[..12])
    }

    fn review(&self, kind: &str) -> String {
        let detail = match kind {
            "browser" => self.link.clone(),
            "report" => format!("{}\n\n{}", self.report_name(), self.text),
            "note" | "clipboard" => self.text.clone(),
            "reminder" | "calendar" => format!(
                "{}\n{}\n{}",
                self.text,
                self.calendar,
                local_time(self.when)
            ),
            _ => String::new(),
        };
        format!(
            "{}\n{}\n{}",
            label(kind).unwrap(),
            self.root.display(),
            detail
        )
    }

    fn local(&self, kind: &str, rows: &[Value]) -> Result<String, String> {
        if kind == "inspect" {
            let mut files = 0;
            let mut folders = 0;
            let err = "Cannot inspect the project folder.";
            for (index, entry) in fs::read_dir(&self.root).map_err(|_| err)?.enumerate() {
                if index >= 100000 {
                    return Err("Too many project entries.".into());
                }
                let entry = entry.map_err(|_| err)?;
                if entry.file_name().as_encoded_bytes().starts_with(b".") {
                    continue;
                }
                let ty = entry.file_type().map_err(|_| err)?;
                if ty.is_dir() {
                    folders += 1
                }
                if ty.is_file() {
                    files += 1
                }
            }
            return Ok(format!(
                "{folders} folders and {files} files at the top level"
            ));
        }
        let mut report = format!("Orbit project report\n\n{}\n", self.text);
        for row in rows {
            report.push_str(&format!(
                "\n{} — {}\n",
                row["label"].as_str().unwrap_or_default(),
                row["message"].as_str().unwrap_or_default()
            ));
        }
        let name = self.report_name();
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .mode(0o600)
            .create_new(true)
            .open(self.root.join(&name))
            .map_err(|_| "Cannot create report. Existing reports are never overwritten.")?;
        let mut check = String::new();
        let err = "Check the report on disk. Its contents could not be verified.";
        file.write_all(report.as_bytes())
            .and_then(|_| file.sync_all())
            .and_then(|_| file.seek(SeekFrom::Start(0)))
            .and_then(|_| file.read_to_string(&mut check))
            .map_err(|_| err)?;
        if check != report
            || identity(&self.root)? != self.stamp
            || fs::symlink_metadata(self.root.join(&name))
                .map_err(|_| err)?
                .ino()
                != file.metadata().map_err(|_| err)?.ino()
        {
            return Err(err.into());
        }
        Ok(format!("Verified {name} · {} bytes", check.len()))
    }
}

fn local_time(when: u64) -> String {
    std::process::Command::new("/bin/date")
        .args(["-r", &(when / 1000).to_string(), "+%Y-%m-%d %H:%M %Z"])
        .output()
        .ok()
        .filter(|r| r.status.success())
        .map(|r| String::from_utf8_lossy(&r.stdout).into_owned())
        .unwrap_or_else(|| format!("{when} ms since epoch"))
}

async fn confirm(window: &WebviewWindow, message: String) -> bool {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .message(message)
        .title("Orbit — Review Mac workflow")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Cancel".into(),
            "Allow once".into(),
        ))
        .show_with_result(move |result| {
            let _ = tx.send(
                matches!(result,MessageDialogResult::Custom(ref label) if label=="Allow once"),
            );
        });
    matches!(timeout(Duration::from_secs(90), rx).await, Ok(Ok(true)))
}

async fn helper(plan: &Plan, kind: &str) -> Option<Value> {
    let mut cmd = Command::new(
        std::env::current_exe()
            .ok()?
            .with_file_name("orbit-resources"),
    );
    let payload = json!({"root":plan.root,"kind":kind,"away":plan.mode=="away","text":plan.text,"calendar":plan.calendar,"link":plan.link,"when":plan.when});
    let mut proc = cmd
        .arg("mac-step")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    proc.stdin
        .take()?
        .write_all(payload.to_string().as_bytes())
        .await
        .ok()?;
    let result = timeout(Duration::from_secs(45), proc.wait_with_output())
        .await
        .ok()?
        .ok()?;
    if !result.status.success() {
        return None;
    }
    serde_json::from_slice(&result.stdout).ok()
}

struct Run<'a> {
    window: &'a WebviewWindow,
    plans: &'a Plans,
    lease: MacPlanLease,
    journal: PathBuf,
    row: Value,
    plan: Plan,
}

impl Drop for Run<'_> {
    fn drop(&mut self) {
        *self.plans.running.lock().unwrap() = None;
    }
}

impl Run<'_> {
    fn record(&mut self, state: &str, message: &str) -> Result<(), String> {
        self.row["state"] = json!(state);
        self.row["message"] = json!(message);
        self.row["at"] = json!(now());
        save(&self.journal, &self.row)?;
        *self.plans.running.lock().unwrap() = Some(self.row.clone());
        Ok(())
    }

    fn ready(&self) -> Result<(), String> {
        if self.lease.stopped()
            || self.plans.stop.load(Ordering::Acquire)
            || !crate::companion::trusted(self.window)
        {
            return Err("Stopped. Review the remaining steps before resuming.".into());
        }
        if identity(&self.plan.root)? != self.plan.stamp {
            return Err("Project identity changed. Restore the original folder.".into());
        }
        Ok(())
    }

    async fn run(&mut self) -> Result<(), String> {
        let start = self.row["results"].as_array().unwrap().len();
        let supervised = self.plan.mode == "supervised";
        if !supervised {
            let steps = self.plan.steps[start..]
                .iter()
                .map(|kind| self.plan.review(kind))
                .collect::<Vec<_>>();
            self.record("review", "Waiting for approval")?;
            if !confirm(
                self.window,
                format!(
                    "{} · One run only\n\n{}",
                    self.plan.mode,
                    steps.join("\n\n")
                ),
            )
            .await
            {
                return self.record("paused", "Run cancelled or approval expired.");
            }
        }
        let expires = now() + 900000;
        let mut last = now();
        for index in start..self.plan.steps.len() {
            let kind = self.plan.steps[index].clone();
            let title = label(&kind).unwrap();
            self.ready()?;
            if supervised {
                self.record("review", title)?;
                if !confirm(self.window, self.plan.review(&kind)).await {
                    return self.record("paused", "Step cancelled or approval expired.");
                }
                last = now();
            }
            loop {
                self.ready()?;
                if now() > expires || now().abs_diff(last) > 30000 {
                    return self.record(
                        "paused",
                        "Time limit or sleep interruption. Review before resuming.",
                    );
                }
                last = now();
                let check = helper(&self.plan, "check")
                    .await
                    .ok_or("Mac status unavailable.")?;
                match check["state"].as_str() {
                    Some("done") => break,
                    Some("waiting") => {
                        if self.row["state"] != "waiting" {
                            self.record("waiting", "Waiting for one minute of idle time")?;
                        }
                        sleep(Duration::from_secs(3)).await;
                    }
                    _ => {
                        return self.record(
                            "paused",
                            check["message"].as_str().unwrap_or("Check the Mac."),
                        );
                    }
                }
            }
            self.ready()?;
            if matches!(kind.as_str(), "reminder" | "calendar") && self.plan.when <= now() {
                return self.record("paused", "Scheduled time has passed. Prepare a new plan.");
            }
            if now().abs_diff(last) > 15000 {
                return self.record("paused", "Mac state changed. Review before continuing.");
            }
            self.record("dispatching", title)?;
            let result = if matches!(kind.as_str(), "inspect" | "report") {
                match self
                    .plan
                    .local(&kind, self.row["results"].as_array().unwrap())
                {
                    Ok(message) => json!({"state":"done","message":message}),
                    Err(message) => {
                        return self.record(
                            if kind == "report" {
                                "unknown"
                            } else {
                                "paused"
                            },
                            &message,
                        );
                    }
                }
            } else {
                helper(&self.plan,&kind).await.unwrap_or(json!({"state":"unknown","message":"No receipt. Check the destination before starting another workflow."}))
            };
            let state = result["state"].as_str().unwrap_or("unknown");
            let message = result["message"].as_str().unwrap_or("No result");
            if !matches!(state, "accepted" | "done") {
                return self.record(state, message);
            }
            self.row["results"]
                .as_array_mut()
                .unwrap()
                .push(json!({"label":title,"state":state,"message":message,"at":now()}));
            self.record("running", message)?;
            if state == "accepted" && index + 1 < self.plan.steps.len() {
                return self.record("paused", "Return to Orbit after checking the opened app.");
            }
        }
        self.record("finished", "All steps returned. Review the receipts below.")
    }
}

#[tauri::command]
pub async fn mac_plan(window: WebviewWindow, input: Value) -> Result<Value, String> {
    if window.label() != "main" || !crate::companion::trusted(&window) {
        return Err("Use the main Orbit window.".into());
    }
    let plans = window.state::<Plans>();
    let app = window.state::<crate::Running>();
    let journal = app.data.join("mac-workflows.json");
    let action = input["action"].as_str().unwrap_or_default();
    if matches!(action, "status" | "stop") {
        let active = plans.running.lock().unwrap().clone();
        if action == "stop" && active.as_ref().is_some_and(|r| r["id"] == input["id"]) {
            plans.stop.store(true, Ordering::Release);
        }
        let mut rows = history(&journal)?;
        for row in &mut rows {
            if !active.as_ref().is_some_and(|r| r["id"] == row["id"]) {
                match row["state"].as_str() {
                    Some("dispatching") => {
                        row["state"] = json!("unknown");
                        row["message"] = json!(
                            "Interrupted during dispatch. Check the destination. No automatic retry."
                        );
                    }
                    Some("running" | "waiting" | "review") => {
                        row["state"] = json!("paused");
                        row["message"] = json!("Interrupted. Review before resuming.");
                    }
                    _ => {}
                }
            }
        }
        let project = input["root"].as_str().map(hash);
        rows.retain(|r| {
            project
                .as_ref()
                .is_none_or(|id| r["project"] == id.as_str())
        });
        rows.truncate(6);
        return Ok(json!({"active":active,"rows":rows}));
    }
    if !matches!(action, "start" | "resume") {
        return Err("Unknown workflow action.".into());
    }
    let mut plan = Plan::parse(&input)?;
    let hub = app
        .stack
        .lock()
        .unwrap()
        .as_ref()
        .map(|s| s.proxy.computer_hub())
        .ok_or("Mac unavailable.")?;
    let lease = hub
        .reserve_mac_plan()
        .ok_or("Another session has control. Wait for it to finish or halt it.")?;
    let rows = history(&journal)?;
    let signature = plan.id.clone();
    let project = hash(plan.root.as_os_str().as_encoded_bytes());
    let row = if action == "resume" {
        let prior = rows
            .into_iter()
            .find(|r| {
                r["id"] == input["id"]
                    && r["signature"] == signature
                    && matches!(
                        r["state"].as_str(),
                        Some("paused" | "running" | "waiting" | "review")
                    )
                    && r["results"]
                        .as_array()
                        .is_some_and(|v| v.len() <= plan.steps.len())
            })
            .ok_or("Restore the original mode, steps, text, time and project before resuming.")?;
        plan.id = prior["id"].as_str().ok_or(SAVE)?.to_owned();
        prior
    } else {
        if let Some(previous) = rows.iter().find(|r| r["signature"] == signature) {
            if previous["state"] != "finished" && previous["state"] != "invalid" {
                return Err("Review history first. Resume the paused plan or check the uncertain result before preparing a different plan.".into());
            }
            if previous["state"]=="finished" && !confirm(&window, "This exact workflow finished previously. Start a separate run and repeat its actions?".into()).await {
                return Err("Repeat cancelled.".into())
            }
        }
        plan.id = hash(format!("{}-{}", signature, now()));
        json!({"id":plan.id,"signature":signature,"project":project,"mode":plan.mode,"total":plan.steps.len(),"results":[]})
    };
    plans.stop.store(false, Ordering::Release);
    let mut run = Run {
        window: &window,
        plans: &plans,
        lease,
        journal,
        row,
        plan,
    };
    if let Err(e) = run.run().await {
        if e != SAVE {
            run.record("paused", &e)?
        } else {
            return Err(e);
        }
    }
    Ok(run.row.clone())
}
