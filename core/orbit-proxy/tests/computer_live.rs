//! Stage 5 (ADR-053) and stage 6 (ADR-055) hub tests: the live backend gates, per-chat approval, the root guard and the halt path. The screen helper and the driver are
//! fixtures: a python helper and the fake MCP server of `orbit-computer`. No real driver runs and no input reaches the Mac.
use orbit_proxy::computer::{
    ComputerHub, LiveSpec,
    hub::HostCard,
    screen::Bridge,
};
use orbit_store::ComputerSettingsPatch;
use serde_json::{Value, json};
use std::{os::unix::fs::PermissionsExt, path::PathBuf, time::Duration};
use tokio::{
    sync::mpsc::Receiver,
    time::{Instant, sleep, timeout},
};

const FIXTURE: &str = "org.example.orbit.screenfixture";

/// The scope of most tests: two apps, so the start makes no first look (ADR-071) and the tests keep to their own subject.
fn two_apps() -> Vec<String> {
    vec![FIXTURE.to_owned(), "org.example.orbit.second".to_owned()]
}

const HELPER: &str = r##"#!/usr/bin/env python3
import json,sys,os
sid=None
here=os.path.dirname(os.path.abspath(__file__))
state=lambda:dict(event='state',session_id=sid,haltReady=sid is not None,permissions=dict(accessibility=True,screenRecording=True))
def emit(v): print(json.dumps(v),flush=True)
emit(dict(event='ready',version=1,read_only=True))
for line in sys.stdin:
    c=json.loads(line); cmd=c['cmd']; reply=dict(id=c['id'],ok=True)
    if cmd=='quit': break
    if cmd=='heartbeat' and os.path.exists(here+'/watch'):
        with open(here+'/beats','a') as log: log.write('1')
    if cmd=='heartbeat' and os.path.exists(here+'/crash'):
        os.unlink(here+'/crash')
        sys.exit(1)
    if cmd=='arm':
        sid=c['session_id']; reply.update(state()); reply.pop('event')
    elif cmd=='disarm': sid=None
    elif cmd=='resolve':
        a=c['app']
        if a in ('Fixture','org.example.orbit.screenfixture'): reply['app']=dict(pid=42,bundle_id='org.example.orbit.screenfixture',name='Fixture')
        elif a in ('Finder','com.apple.finder'): reply['app']=dict(pid=42,bundle_id='com.apple.finder',name='Finder')
        elif a in ('Brave Browser','com.brave.Browser'): reply['app']=dict(pid=42,bundle_id='com.brave.Browser',name='Brave Browser')
        elif a in ('Gone','System Settings','com.apple.keychainaccess'): reply=dict(id=c['id'],ok=False,code='app_not_running')
        elif a=='Twin': reply=dict(id=c['id'],ok=False,code='app_ambiguous')
        elif a=='Late':
            n=int(open(here+'/late').read()) if os.path.exists(here+'/late') else 0
            open(here+'/late','w').write(str(n+1))
            if n<2: reply=dict(id=c['id'],ok=False,code='app_not_running')
            else: reply['app']=dict(pid=42,bundle_id='org.example.late',name='Late')
        else: reply['app']=dict(pid=43,bundle_id='com.apple.Notes',name='Notes')
    emit(reply)
    emit(state())
"##;

struct Rig {
    hub: ComputerHub,
    store: std::sync::Arc<orbit_store::Store>,
    bridge: Option<Bridge>,
    cards: Receiver<HostCard>,
    _page: Receiver<String>,
    dir: tempfile::TempDir,
    driver: PathBuf,
}

impl Rig {
    fn calls(&self) -> Vec<(String, Value)> {
        let text = std::fs::read_to_string(self.dir.path().join("calls.log")).unwrap_or_default();
        text.lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|c| c["method"] == "tools/call")
            .map(|c| (c["params"]["name"].as_str().unwrap().to_owned(), c["params"]["arguments"].clone()))
            .collect()
    }
}

async fn rig(mode: &str, live_input: bool, with_driver: bool) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let api = orbit_proxy::api::ApiState::open(dir.path());
    let store = api.store().unwrap().clone();
    store.update_computer_settings(ComputerSettingsPatch { enabled: Some(true), live_input: Some(live_input), ..Default::default() }).unwrap();
    let helper = dir.path().join("screen-fixture");
    std::fs::write(&helper, HELPER).unwrap();
    std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o755)).unwrap();
    let driver = dir.path().join("fake_mcp_live.sh");
    std::fs::copy(concat!(env!("CARGO_MANIFEST_DIR"), "/../orbit-computer/tests/fixtures/fake_mcp_live.sh"), &driver).unwrap();
    std::fs::write(dir.path().join("mode"), mode).unwrap();
    let hub = ComputerHub::new();
    hub.attach_store(store.clone());
    let cards = hub.attach_approver();
    let (_client, page) = hub.register_client().await;
    let bridge = Bridge::start(hub.clone(), helper);
    wait_status(&hub, |s| s["helper"]["available"] == true).await;
    if with_driver {
        hub.attach_live_driver(Some(LiveSpec { bin: driver.clone(), home: dir.path().join("home") }));
    }
    Rig { hub, store, bridge: Some(bridge), cards, _page: page, dir, driver }
}

async fn wait_status(hub: &ComputerHub, want: impl Fn(&Value) -> bool) {
    timeout(Duration::from_secs(5), async {
        loop {
            if want(&hub.status().await) {
                break;
            }
            sleep(Duration::from_millis(10)).await
        }
    })
    .await
    .expect("status in time");
}

async fn card(r: &mut Rig) -> HostCard {
    timeout(Duration::from_secs(5), r.cards.recv()).await.expect("a card in time").expect("open")
}

/// Start a session on the fixture. A live backend opens no card (ADR-059). A read-only one opens a card, and the test allows it.
async fn start(r: &mut Rig) -> Value {
    let live = r.hub.status().await["backend"] == "live";
    let hub = r.hub.clone();
    let task = tokio::spawn(async move { hub.start("live1", "fixture test", &two_apps()).await });
    if !live {
        let c = card(r).await;
        assert_eq!(c.frame["kind"], "start");
        r.hub.answer_host(&c, true).unwrap();
    }
    let out = timeout(Duration::from_secs(10), task).await.expect("start in time").unwrap().unwrap();
    assert!(r.cards.try_recv().is_err(), "no stray card");
    out
}

/// Start a session for a chat. `answer` = Some(allow) means the dialog for a halted chat must appear and gets that answer; None means no card.
async fn start_chat(r: &mut Rig, chat: &str, answer: Option<bool>) -> Value {
    let hub = r.hub.clone();
    let chat = chat.to_owned();
    let task = tokio::spawn(async move { hub.start_for_chat(Some(&chat), "live1", "fixture test", &two_apps()).await });
    if let Some(allow) = answer {
        let c = card(r).await;
        assert_eq!(c.frame["kind"], "start");
        assert_eq!(c.frame["backend"], "live");
        assert_eq!(c.frame["resume"], true, "only a halted chat gets a dialog");
        r.hub.answer_host(&c, allow).unwrap();
    }
    let out = timeout(Duration::from_secs(10), task).await.expect("start in time").unwrap().expect("reply");
    if answer.is_none() {
        assert!(r.cards.try_recv().is_err(), "no start card (ADR-059)");
    }
    out
}

/// Use up the step cap (max_steps is 1 in these tests): the session ends with no halt.
async fn end_by_cap(r: &mut Rig) {
    act(r, json!({"kind":"look","app":"Fixture"}), None).await;
    let (first, _) = act(r, json!({"kind":"click","element":1}), None).await;
    assert_eq!(first["decision"], "allowed");
    let (second, _) = act(r, json!({"kind":"click","element":1}), None).await;
    assert_eq!((second["code"].as_str(), second["ended"].as_bool()), (Some("STEP_CAP"), Some(true)));
}

/// One action. If the policy asks, `answer` decides (`None` = a card must not appear).
async fn act(r: &mut Rig, action: Value, answer: Option<bool>) -> (Value, Option<Value>) {
    let hub = r.hub.clone();
    let task = tokio::spawn(async move { hub.act("live1", &action, false).await });
    let mut frame = None;
    if let Some(allow) = answer {
        let c = card(r).await;
        frame = Some(c.frame.clone());
        r.hub.answer_host(&c, allow).unwrap();
    }
    let reply = timeout(Duration::from_secs(10), task).await.expect("act in time").unwrap().expect("reply");
    if answer.is_none() {
        assert!(r.cards.try_recv().is_err(), "no card for this step");
    }
    (reply, frame)
}

fn alive(pid: &str) -> bool {
    std::process::Command::new("/bin/kill").args(["-0", pid]).stderr(std::process::Stdio::null()).status().is_ok_and(|s| s.success())
}

async fn shutdown(r: &mut Rig) {
    if let Some(b) = r.bridge.take() {
        b.shutdown().await;
    }
}

#[tokio::test]
async fn each_missing_gate_keeps_the_backend_read_only() {
    // No driver: read-only, and the status says why.
    let mut r = rig("ok", true, false).await;
    let s = r.hub.status().await;
    assert_eq!((s["backend"].as_str(), s["live"].as_bool(), s["liveMissing"].as_str()), (Some("read_only"), Some(false), Some("driver_missing")));
    let out = start(&mut r).await;
    assert_eq!((out["backend"].as_str(), out["read_only"].as_bool(), out["live"].as_bool()), (Some("read_only"), Some(true), Some(false)));
    r.hub.halt(None, "test").await.unwrap();
    // Driver but the setting is off: read-only.
    r.hub.attach_live_driver(Some(LiveSpec { bin: r.driver.clone(), home: r.dir.path().join("home") }));
    r.store.update_computer_settings(ComputerSettingsPatch { live_input: Some(false), ..Default::default() }).unwrap();
    let s = r.hub.status().await;
    assert_eq!((s["backend"].as_str(), s["liveMissing"].as_str()), (Some("read_only"), Some("setting_off")));
    let out = start(&mut r).await;
    assert_eq!(out["backend"], "read_only");
    r.hub.halt(None, "test").await.unwrap();
    // Helper gone: a dry run, never live.
    r.store.update_computer_settings(ComputerSettingsPatch { live_input: Some(true), ..Default::default() }).unwrap();
    assert_eq!(r.hub.status().await["backend"], "live");
    shutdown(&mut r).await;
    wait_status(&r.hub, |s| s["helper"]["available"] == false).await;
    assert_eq!(r.hub.status().await["backend"], "read_only", "a lost helper is a missing gate");
    assert_eq!(r.calls().len(), 0, "no driver call ever happened");
}

#[tokio::test]
async fn an_approved_live_session_runs_input_with_no_card_and_sends_the_exact_call() {
    let mut r = rig("ok", true, true).await;
    let out = start(&mut r).await;
    assert_eq!((out["backend"].as_str(), out["live"].as_bool(), out["dry_run"].as_bool(), out["read_only"].as_bool()), (Some("live"), Some(true), Some(false), Some(false)));
    let (look, frame) = act(&mut r, json!({"kind":"look","app":"Fixture"}), None).await;
    assert!(frame.is_none());
    assert_eq!((look["decision"].as_str(), look["backend"].as_str(), look["live"].as_bool()), (Some("allowed"), Some("live"), Some(true)));
    assert_eq!(look["elements"].as_array().unwrap().len(), 3);
    // A click and typed text run with no card (ADR-055).
    let (sent, _) = act(&mut r, json!({"kind":"click","element":1}), None).await;
    assert_eq!((sent["decision"].as_str(), sent["code"].as_str(), sent["effect"].as_str()), (Some("allowed"), Some("ALLOW"), Some("confirmed")));
    let clicks: Vec<_> = r.calls().into_iter().filter(|(n, _)| n == "click").collect();
    assert_eq!(clicks, [("click".to_owned(), json!({"element_token":"s0000002a:1","pid":42,"window_id":8}))]);
    // The audit holds kinds and codes only.
    let rows = r.store.computer_audit().unwrap();
    assert!(rows.iter().any(|x| x.action_kind == "click" && x.verdict == "allowed" && x.code == "ALLOW"));
    shutdown(&mut r).await;
}

#[tokio::test]
async fn any_app_is_allowed_there_is_no_fixture_lock() {
    let mut r = rig("ok", true, true).await;
    start(&mut r).await;
    // The fake driver has no window for Notes, so the look ends as STALE_SNAPSHOT. The lock code is gone.
    let (reply, frame) = act(&mut r, json!({"kind":"look","app":"Notes"}), None).await;
    assert!(frame.is_none());
    assert_ne!(reply["code"], "TARGET_LOCKED");
    assert!(r.hub.status().await.get("targetLock").is_none());
    assert_eq!(r.hub.status().await["liveGates"].get("lock"), None);
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_typed_root_command_is_refused_with_no_card_and_no_driver_call() {
    let mut r = rig("ok", true, true).await;
    start(&mut r).await;
    act(&mut r, json!({"kind":"look","app":"Fixture"}), None).await;
    for text in ["sudo rm -rf x", "/etc/hosts", "rm -rf /"] {
        let (reply, frame) = act(&mut r, json!({"kind":"type","element":2,"text":text}), None).await;
        assert!(frame.is_none());
        assert_eq!((reply["decision"].as_str(), reply["code"].as_str()), (Some("denied"), Some("ROOT_DIR")), "{text}");
        // Another text breaks the repeat guard.
        act(&mut r, json!({"kind":"scroll","dy":1}), None).await;
        sleep(Duration::from_millis(450)).await; // the input gap of the policy
    }
    assert!(r.calls().iter().all(|(n, _)| n != "type_text"), "nothing was typed");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_live_start_from_any_chat_has_no_card_and_a_halt_blocks_only_that_chat_for_a_while() {
    let mut r = rig("ok", true, true).await;
    r.store.update_computer_settings(ComputerSettingsPatch { max_steps: Some(1), ..Default::default() }).unwrap();
    // The switch is the consent: a first start from any chat opens no card, and neither does a start with no chat id.
    let out = start_chat(&mut r, "chat-a", None).await;
    assert_eq!((out["started"].as_bool(), out["chat_approved"].as_bool(), out["backend"].as_str()), (Some(true), Some(true), Some("live")));
    end_by_cap(&mut r).await;
    assert_eq!(start_chat(&mut r, "chat-b", None).await["started"], true);
    end_by_cap(&mut r).await;
    assert_eq!(start(&mut r).await["started"], true);
    end_by_cap(&mut r).await;
    // Halt in chat-a. Another chat is not touched.
    start_chat(&mut r, "chat-a", None).await;
    r.hub.halt(Some("live1"), "native_halt").await.unwrap();
    assert_eq!(start_chat(&mut r, "chat-b", None).await["started"], true);
    end_by_cap(&mut r).await;
    // ADR-067: the next start of chat-a is refused for the cooldown, with no dialog. After the cooldown it starts.
    r.hub.set_halt_cooldown(Duration::from_secs(600));
    let refused = r.hub.start_for_chat(Some("chat-a"), "live1", "fixture test", &[FIXTURE.to_owned()]).await.unwrap_err();
    assert_eq!(refused.code, "OWNER_HALTED");
    assert!(r.cards.try_recv().is_err(), "no dialog for a halted chat");
    r.hub.set_halt_cooldown(Duration::ZERO);
    assert_eq!(start_chat(&mut r, "chat-a", None).await["started"], true);
    end_by_cap(&mut r).await;
    assert_eq!(start_chat(&mut r, "chat-a", None).await["started"], true);
    end_by_cap(&mut r).await;
    // A lost or replaced page halts the open session: that chat is blocked for the cooldown too.
    start_chat(&mut r, "chat-c", None).await;
    let (_client, _page) = r.hub.register_client().await;
    r.hub.set_halt_cooldown(Duration::from_secs(600));
    let refused = r.hub.start_for_chat(Some("chat-c"), "live1", "fixture test", &[FIXTURE.to_owned()]).await.unwrap_err();
    assert_eq!(refused.code, "OWNER_HALTED");
    r.hub.set_halt_cooldown(Duration::ZERO);
    assert_eq!(start_chat(&mut r, "chat-c", None).await["started"], true);
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_restart_clears_the_halted_chats() {
    let mut r = rig("ok", true, true).await;
    start_chat(&mut r, "chat-a", None).await;
    r.hub.halt(Some("live1"), "native_halt").await.unwrap();
    shutdown(&mut r).await;
    // A new hub is a restart: its halted set is empty.
    let mut r2 = rig("ok", true, true).await;
    assert_eq!(start_chat(&mut r2, "chat-a", None).await["started"], true);
    shutdown(&mut r2).await;
}

#[tokio::test]
async fn turning_the_switch_off_ends_a_live_session_and_marks_no_chat() {
    let mut r = rig("ok", true, true).await;
    start_chat(&mut r, "chat-a", None).await;
    assert_eq!(r.hub.status().await["activeSession"]["phase"], "active");
    // liveInput off ends the live session (not a Halt: no chat is marked).
    r.store.update_computer_settings(ComputerSettingsPatch { live_input: Some(false), ..Default::default() }).unwrap();
    assert!(r.hub.status().await["activeSession"].is_null());
    assert!(r.hub.act("live1", &json!({"kind":"look","app":"Fixture"}), false).await.is_err());
    r.store.update_computer_settings(ComputerSettingsPatch { live_input: Some(true), ..Default::default() }).unwrap();
    r.hub.status().await;
    assert_eq!(start_chat(&mut r, "chat-a", None).await["started"], true);
    // The control switch off ends it too, and every call is refused.
    r.store.update_computer_settings(ComputerSettingsPatch { enabled: Some(false), ..Default::default() }).unwrap();
    assert!(r.hub.status().await["activeSession"].is_null());
    assert_eq!(r.hub.act("live1", &json!({"kind":"look","app":"Fixture"}), false).await.unwrap_err().code, "COMPUTER_OFF");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_read_only_start_keeps_its_card_and_remembers_no_chat() {
    let mut r = rig("ok", false, true).await;
    for _ in 0..2 {
        let hub = r.hub.clone();
        let task = tokio::spawn(async move { hub.start_for_chat(Some("chat-a"), "live1", "g", &[FIXTURE.to_owned()]).await });
        let c = card(&mut r).await;
        assert_eq!((c.frame["backend"].as_str(), c.frame["resume"].as_bool()), (Some("read_only"), Some(false)));
        r.hub.answer_host(&c, true).unwrap();
        assert_eq!(task.await.unwrap().unwrap()["backend"], "read_only");
        r.hub.halt(None, "test").await.unwrap();
    }
    shutdown(&mut r).await;
}

#[tokio::test]
async fn halt_kills_a_blocked_driver_at_once_and_ends_the_session() {
    let mut r = rig("hang", true, true).await;
    start(&mut r).await;
    act(&mut r, json!({"kind":"look","app":"Fixture"}), None).await;
    let pid = std::fs::read_to_string(r.dir.path().join("pid")).unwrap().trim().to_owned();
    assert!(alive(&pid));
    // The click blocks in the driver. The owner has allowed it.
    let hub = r.hub.clone();
    let click = tokio::spawn(async move { hub.act("live1", &json!({"kind":"click","element":1}), false).await });
    wait_calls(&r, "click").await;
    let started = Instant::now();
    r.hub.halt(Some("live1"), "native_halt").await.unwrap();
    assert!(started.elapsed() < Duration::from_secs(3), "halt does not wait for the 30 s call limit");
    let reply = timeout(Duration::from_secs(5), click).await.unwrap().unwrap().unwrap();
    assert_eq!(reply["decision"], "driver_failed");
    assert!(timeout(Duration::from_secs(3), async { while alive(&pid) { sleep(Duration::from_millis(20)).await } }).await.is_ok(), "the child is gone");
    assert_eq!(r.calls().iter().filter(|(n, _)| n == "click").count(), 1, "never replayed");
    assert!(r.hub.status().await["activeSession"].is_null());
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_driver_crash_ends_the_session_and_is_never_replayed() {
    let mut r = rig("crash", true, true).await;
    start(&mut r).await;
    act(&mut r, json!({"kind":"look","app":"Fixture"}), None).await;
    let (reply, _) = act(&mut r, json!({"kind":"click","element":1}), None).await;
    assert_eq!(reply["decision"], "driver_failed");
    assert!(r.hub.status().await["activeSession"].is_null(), "the session halted");
    let err = r.hub.act("live1", &json!({"kind":"click","element":1}), false).await;
    assert!(err.is_err(), "no session: nothing is sent again");
    assert_eq!(r.calls().iter().filter(|(n, _)| n == "click").count(), 1);
    shutdown(&mut r).await;
}

async fn wait_calls(r: &Rig, tool: &str) {
    timeout(Duration::from_secs(5), async {
        while !r.calls().iter().any(|(n, _)| n == tool) {
            sleep(Duration::from_millis(10)).await
        }
    })
    .await
    .expect("the driver got the call");
}

fn tool_names(r: &Rig) -> Vec<String> {
    r.calls().into_iter().map(|(n, _)| n).collect()
}

fn labels(reply: &Value) -> Vec<String> {
    reply["elements"].as_array().unwrap().iter().map(|e| e["label"].as_str().unwrap().to_owned()).collect()
}

#[tokio::test]
async fn a_helper_refusal_keeps_its_code_in_the_error_and_a_look_at_a_closed_app_makes_no_driver_call() {
    let mut r = rig("ok", true, true).await;
    start(&mut r).await;
    for (app, code) in [("Gone", "app_not_running"), ("Twin", "app_ambiguous")] {
        let err = r.hub.act("live1", &json!({"kind":"look","app":app}), false).await.unwrap_err();
        assert_eq!((err.code, err.helper_code.as_deref()), ("HELPER_REFUSED", Some(code)), "{app}");
        assert!(!err.message.contains(app), "no app text in the message");
    }
    assert!(r.calls().is_empty(), "no driver call");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn open_launches_an_app_that_is_not_running_and_resolves_it_again_for_the_next_look() {
    let mut r = rig("ok", true, true).await;
    start(&mut r).await;
    // "Late" is not running for the first two resolves (the process needs a moment). Open works. The identity comes after the launch.
    let (opened, frame) = act(&mut r, json!({"kind":"open","app":"Late"}), None).await;
    assert!(frame.is_none());
    assert_eq!((opened["decision"].as_str(), opened["effect"].as_str()), (Some("allowed"), Some("confirmed")));
    // ADR-060: the reply of the open already holds the look of the new window.
    assert_eq!((opened["refreshed"].as_bool(), opened["elements"].as_array().map(Vec::len)), (Some(true), Some(3)));
    assert_eq!(tool_names(&r), ["launch_app", "list_windows", "list_windows", "get_window_state"]);
    let (look, _) = act(&mut r, json!({"kind":"look","app":"Late"}), None).await;
    assert_eq!(look["decision"], "allowed", "the look finds the app");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn open_refuses_blocked_apps_paths_and_unhandled_names_with_no_launch() {
    let mut r = rig("ok", true, true).await;
    start(&mut r).await;
    let (blocked, _) = act(&mut r, json!({"kind":"open","app":"System Settings"}), None).await;
    assert_eq!((blocked["decision"].as_str(), blocked["code"].as_str()), (Some("denied"), Some("APP_BLOCKED")));
    r.hub.halt(Some("live1"), "test").await.unwrap(); // the repeat guard ends a session after the same refusal twice
    start(&mut r).await;
    let (blocked, _) = act(&mut r, json!({"kind":"open","app":"com.apple.keychainaccess"}), None).await;
    assert_eq!(blocked["code"], "APP_BLOCKED");
    let (bad, _) = act(&mut r, json!({"kind":"open","app":"/Applications/Brave.app"}), None).await;
    assert_eq!(bad["code"], "BAD_ACTION");
    assert!(r.calls().is_empty(), "nothing was launched");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn owner_scenario_finder_opens_and_goes_to_downloads() {
    let mut r = rig("scenario", true, true).await;
    start(&mut r).await;
    // ADR-060: `open` returns the look of the new window in the same reply, and a key returns the window after the key.
    let (opened, _) = act(&mut r, json!({"kind":"open","app":"Finder"}), None).await;
    assert_eq!((opened["effect"].as_str(), opened["refreshed"].as_bool()), (Some("confirmed"), Some(true)));
    assert!(labels(&opened).contains(&"Start".to_owned()));
    let (key, _) = act(&mut r, json!({"kind":"key","keys":["cmd","shift","l"]}), Some(true)).await;
    assert_eq!((key["decision"].as_str(), key["effect"].as_str(), key["refreshed"].as_bool()), (Some("owner_allowed"), Some("confirmed"), Some(true)));
    assert!(labels(&key).contains(&"Downloads".to_owned()), "the window is titled Downloads, with no extra look");
    let list = ("list_windows".to_owned(), json!({"pid": 42}));
    let state = ("get_window_state".to_owned(), json!({"pid": 42, "window_id": 8, "tree_format": "both", "include_screenshot": false, "max_elements": 2000, "max_depth": 60, "timeout_ms": 5000}));
    assert_eq!(
        r.calls(),
        [
            ("launch_app".to_owned(), json!({"bundle_id": "com.apple.finder"})),
            // ADR-067: the launch answer showed no Finder window, so Orbit asks once more with the owner's home folder.
            ("launch_app".to_owned(), json!({"bundle_id": "com.apple.finder", "urls": [std::env::var("HOME").unwrap()]})),
            list.clone(), // the wait until the window exists
            list,         // the look inside open
            state.clone(),
            ("press_key".to_owned(), json!({"key": "l", "modifiers": ["cmd", "shift"], "element_token": "s0000002a:1", "pid": 42, "window_id": 8})),
            state, // the fresh look of the same window: no list_windows
        ]
    );
    shutdown(&mut r).await;
}

#[tokio::test]
async fn owner_scenario_brave_opens_and_searches_for_a_song() {
    let mut r = rig("scenario", true, true).await;
    start(&mut r).await;
    act(&mut r, json!({"kind":"open","app":"Brave Browser"}), None).await;
    let (moved, _) = act(&mut r, json!({"kind":"key","keys":["cmd","l"]}), Some(true)).await;
    // The key moved the focus. The reply of the key already shows the window with the address bar focused: no look call needed.
    assert_eq!(moved["refreshed"], true);
    let url = "youtube.com/results?search_query=lofi+hip+hop";
    let (typed, _) = act(&mut r, json!({"kind":"type","text":url}), None).await;
    assert_eq!((typed["decision"].as_str(), typed["effect"].as_str()), (Some("allowed"), Some("confirmed")));
    let (enter, _) = act(&mut r, json!({"kind":"key","keys":["return"]}), None).await;
    assert_eq!(enter["decision"], "allowed");
    let list = ("list_windows".to_owned(), json!({"pid": 42}));
    let state = ("get_window_state".to_owned(), json!({"pid": 42, "window_id": 8, "tree_format": "both", "include_screenshot": false, "max_elements": 2000, "max_depth": 60, "timeout_ms": 5000}));
    let base = |v: Value| {
        let mut v = v;
        v["pid"] = 42.into();
        v["window_id"] = 8.into();
        v
    };
    assert_eq!(
        r.calls(),
        [
            ("launch_app".to_owned(), json!({"bundle_id": "com.brave.Browser"})),
            list.clone(),
            list,
            state.clone(),
            ("press_key".to_owned(), base(json!({"key": "l", "modifiers": ["cmd"], "element_token": "s0000002a:1"}))),
            state.clone(),
            ("type_text".to_owned(), base(json!({"text": url, "element_token": "s0000002a:2"}))),
            state.clone(),
            ("press_key".to_owned(), base(json!({"key": "return", "modifiers": [], "element_token": "s0000002a:2"}))),
            state,
        ]
    );
    assert_eq!(tool_names(&r).iter().filter(|n| *n == "launch_app").count(), 1);
    shutdown(&mut r).await;
}

// ----- ADR-060: fresh window, static text, batch, warm driver, timing -----

fn pid_of(r: &Rig) -> String {
    std::fs::read_to_string(r.dir.path().join("pid")).unwrap().trim().to_owned()
}

fn telemetry_runs(r: &Rig) -> usize {
    std::fs::read_to_string(r.dir.path().join("telemetry.log")).map(|t| t.lines().count()).unwrap_or(0)
}

#[tokio::test]
async fn an_unverifiable_click_returns_the_new_window_and_the_next_click_needs_no_look() {
    let mut r = rig("noeffect", true, true).await;
    start(&mut r).await;
    act(&mut r, json!({"kind":"look","app":"Fixture"}), None).await;
    let (first, _) = act(&mut r, json!({"kind":"click","element":1}), None).await;
    assert_eq!((first["effect"].as_str(), first["refreshed"].as_bool()), (Some("unverifiable"), Some(true)));
    assert_eq!(first["elements"].as_array().unwrap().len(), 3, "the elements are in the same reply");
    assert!(first["message"].as_str().unwrap().contains("read again"));
    let (second, _) = act(&mut r, json!({"kind":"click","element":1}), None).await;
    assert_eq!((second["decision"].as_str(), second["code"].as_str()), (Some("allowed"), Some("ALLOW")), "no UNCERTAIN_OUTCOME and no model look");
    let clicks = tool_names(&r).iter().filter(|n| *n == "click").count();
    assert_eq!(clicks, 2, "two inputs, none replayed");
    let rows = r.store.computer_audit().unwrap();
    let click = rows.iter().find(|x| x.action_kind == "click").unwrap();
    assert!(click.driver_ms.is_some() && click.step_ms.is_some(), "content-free timing is stored");
    let json = serde_json::to_string(&rows).unwrap();
    assert!(!json.contains("\"Count\"") && !json.contains("\"Name\""), "no label in the audit");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_failed_fresh_look_keeps_the_old_refusal_and_says_why() {
    let mut r = rig("lookgone", true, true).await;
    start(&mut r).await;
    act(&mut r, json!({"kind":"look","app":"Fixture"}), None).await;
    let (first, _) = act(&mut r, json!({"kind":"click","element":1}), None).await;
    assert_eq!((first["effect"].as_str(), first["refreshed"].as_bool(), first["refresh_failed"].as_str()), (Some("unverifiable"), Some(false), Some("STALE_SNAPSHOT")));
    assert!(first["message"].as_str().unwrap().contains("could not be read again"));
    let (second, _) = act(&mut r, json!({"kind":"click","element":1}), None).await;
    assert_eq!((second["decision"].as_str(), second["code"].as_str()), (Some("denied"), Some("UNCERTAIN_OUTCOME")), "uncertain stays after a failed look");
    assert_eq!(tool_names(&r).iter().filter(|n| *n == "click").count(), 1, "the click was sent once and never replayed");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn static_text_reaches_the_reply_and_secret_rows_do_not() {
    let mut r = rig("text", true, true).await;
    start(&mut r).await;
    let (look, _) = act(&mut r, json!({"kind":"look","app":"Fixture"}), None).await;
    assert_eq!(look["texts"], json!([{"label": "Result", "value": "84"}]));
    assert!(!look.to_string().contains("hunter2"));
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_key_without_a_focused_element_goes_by_pid() {
    let mut r = rig("nofocus", true, true).await;
    start(&mut r).await;
    act(&mut r, json!({"kind":"look","app":"Fixture"}), None).await;
    let (key, _) = act(&mut r, json!({"kind":"key","keys":["return"]}), Some(true)).await;
    assert_eq!(key["decision"], "owner_allowed", "the key is not refused for a missing focus");
    let sent = r.calls().into_iter().find(|(n, _)| n == "press_key").unwrap().1;
    assert_eq!(sent, json!({"key": "return", "modifiers": [], "pid": 42, "window_id": 8}));
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_batch_runs_its_steps_in_one_call_and_returns_the_final_window() {
    let mut r = rig("ok", true, true).await;
    start(&mut r).await;
    act(&mut r, json!({"kind":"look","app":"Fixture"}), None).await;
    let batch = json!({"kind":"batch","steps":[{"kind":"click","element":1},{"kind":"type","element":2,"text":"hi"},{"kind":"key","keys":["left"]}]});
    let (out, frame) = act(&mut r, batch, None).await;
    assert!(frame.is_none(), "a batch opens no card");
    assert_eq!((out["batch"].as_bool(), out["stopped"].is_null(), out["steps"].as_array().map(Vec::len)), (Some(true), true, Some(3)));
    assert_eq!(out["steps"][2]["effect"], "confirmed");
    assert_eq!(out["elements"].as_array().unwrap().len(), 3);
    assert_eq!(tool_names(&r), ["list_windows", "get_window_state", "click", "get_window_state", "type_text", "get_window_state", "press_key", "get_window_state"]);
    let rows = r.store.computer_audit().unwrap();
    assert_eq!(rows.iter().filter(|x| matches!(x.action_kind.as_str(), "click" | "key" | "type")).count(), 3, "one audit row for each step");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_batch_stops_at_a_refusal_and_a_bad_batch_is_refused_before_any_step() {
    let mut r = rig("ok", true, true).await;
    start(&mut r).await;
    act(&mut r, json!({"kind":"look","app":"Fixture"}), None).await;
    let (out, _) = act(&mut r, json!({"kind":"batch","steps":[{"kind":"click","element":1},{"kind":"click","element":99},{"kind":"click","element":2}]}), None).await;
    assert_eq!((out["stopped"].as_str(), out["steps"].as_array().map(Vec::len)), (Some("refused"), Some(2)));
    assert_eq!(out["steps"][1]["code"], "STALE_SNAPSHOT");
    assert_eq!(tool_names(&r).iter().filter(|n| *n == "click").count(), 1);
    let (bad, _) = act(&mut r, json!({"kind":"batch","steps":[]}), None).await;
    assert_eq!((bad["decision"].as_str(), bad["code"].as_str()), (Some("denied"), Some("BAD_ACTION")));
    let (look_in_batch, _) = act(&mut r, json!({"kind":"batch","steps":[{"kind":"look","app":"Fixture"}]}), None).await;
    assert_eq!(look_in_batch["code"], "BAD_ACTION", "a look is not a batch step");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_batch_is_refused_by_the_read_only_helper_and_for_a_wrong_session() {
    let mut r = rig("ok", true, false).await;
    start(&mut r).await; // read-only backend
    let err = r.hub.act("live1", &json!({"kind":"batch","steps":[{"kind":"click","element":1}]}), false).await.unwrap_err();
    assert_eq!(err.code, "READ_ONLY");
    let err = r.hub.act("other", &json!({"kind":"batch","steps":[{"kind":"click","element":1}]}), false).await.unwrap_err();
    assert_eq!(err.code, "NO_SESSION");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn the_driver_stays_warm_across_sessions_and_a_halt_kills_it() {
    let mut r = rig("ok", true, true).await;
    r.store.update_computer_settings(ComputerSettingsPatch { max_steps: Some(1), ..Default::default() }).unwrap();
    assert!(!r.dir.path().join("pid").exists(), "no child before the first session needs it");
    start(&mut r).await;
    end_by_cap(&mut r).await; // the session ends with no halt
    let pid = pid_of(&r);
    assert!(alive(&pid), "the driver stays after the session ended");
    start(&mut r).await; // a second session
    act(&mut r, json!({"kind":"look","app":"Fixture"}), None).await;
    assert_eq!(pid_of(&r), pid, "the same child serves the second session");
    assert_eq!(telemetry_runs(&r), 2, "the telemetry check ran once");
    let inits = std::fs::read_to_string(r.dir.path().join("calls.log")).unwrap().lines().filter(|l| l.contains("\"initialize\"")).count();
    assert_eq!(inits, 1);
    r.hub.halt(Some("live1"), "test").await.unwrap();
    let start_wait = Instant::now();
    while alive(&pid) && start_wait.elapsed() < Duration::from_secs(3) {
        sleep(Duration::from_millis(20)).await;
    }
    assert!(!alive(&pid), "a halt kills the child at once");
    // A new session starts a new child by itself.
    start(&mut r).await;
    act(&mut r, json!({"kind":"look","app":"Fixture"}), None).await;
    assert_ne!(pid_of(&r), pid);
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_live_start_for_one_app_returns_the_first_look_in_the_same_reply() {
    // ADR-071: the agent needs no extra model round trip for its first look.
    let mut r = rig("ok", true, true).await;
    let hub = r.hub.clone();
    let out = tokio::spawn(async move { hub.start("live1", "fixture test", &[FIXTURE.to_owned()]).await }).await.unwrap().unwrap();
    assert_eq!((out["started"].as_bool(), out["refreshed"].as_bool()), (Some(true), Some(true)));
    assert!(out["elements"].as_array().is_some_and(|e| !e.is_empty()), "the elements of the window are in the start reply");
    assert!(out["first_look_failed"].is_null());
    let names: Vec<String> = r.calls().into_iter().map(|(n, _)| n).collect();
    assert_eq!(names, ["list_windows", "get_window_state"], "one look, made by the start");
    let rows = r.store.computer_audit().unwrap();
    assert!(rows.iter().any(|row| row.action_kind == "look" && row.code == "ALLOW"), "the look is in the audit: {rows:?}");
    // The next step needs no look from the agent.
    let (clicked, _) = act(&mut r, json!({"kind": "click", "element": 1}), None).await;
    assert_eq!(clicked["decision"], "allowed");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_live_start_for_two_apps_makes_no_first_look() {
    let mut r = rig("ok", true, true).await;
    let out = start(&mut r).await;
    assert_eq!(out["started"], true);
    assert!(out["elements"].is_null() && out["refreshed"].is_null());
    assert!(r.calls().is_empty(), "no driver call at the start");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_live_start_for_one_app_that_is_not_running_opens_it_and_returns_its_window() {
    // ADR-071: a session for one app that is not running opens it at once, as the agent would do next.
    let mut r = rig("ok", true, true).await;
    let hub = r.hub.clone();
    let out = tokio::spawn(async move { hub.start("live1", "late test", &["Late".to_owned()]).await }).await.unwrap().unwrap();
    assert_eq!(out["started"], true);
    assert_eq!(out["refreshed"], true, "the app was opened and its window read: {out}");
    assert!(out["first_look_failed"].is_null());
    assert!(out["elements"].as_array().is_some_and(|e| !e.is_empty()));
    assert!(tool_names(&r).contains(&"launch_app".to_owned()), "the app was launched");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_live_start_for_one_app_that_cannot_be_opened_says_why_in_plain_codes() {
    // A blocked app is not launched, and the start still stands with a code word.
    let mut r = rig("ok", true, true).await;
    let hub = r.hub.clone();
    let out = tokio::spawn(async move { hub.start("live1", "blocked test", &["System Settings".to_owned()]).await }).await.unwrap().unwrap();
    assert_eq!(out["started"], true);
    assert!(out["refreshed"].is_null(), "no window was read: {out}");
    assert!(out["first_look_failed"].is_string(), "{out}");
    assert!(!tool_names(&r).contains(&"launch_app".to_owned()), "a blocked app is never launched");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_new_start_replaces_an_idle_session_and_only_the_owners_halt_adds_a_wait() {
    // ADR-073: a second task in the same chat needs no Halt.
    let mut r = rig("ok", true, true).await;
    assert_eq!(start_chat(&mut r, "chat-a", None).await["started"], true);
    assert_eq!(start_chat(&mut r, "chat-a", None).await["started"], true, "the idle session is replaced");
    assert_eq!(r.hub.status().await["activeSession"]["phase"], "active");
    // The agent ends its own session: the next start of the chat is not refused.
    r.hub.halt(Some("live1"), "sidecar").await.unwrap();
    assert_eq!(start_chat(&mut r, "chat-a", None).await["started"], true);
    let conflict = r.hub.start_for_chat(Some("chat-b"), "live1", "x", &two_apps()).await.unwrap_err();
    assert_eq!(conflict.code, "SESSION_OPEN");
    assert_eq!(start_chat(&mut r, "chat-a", None).await["started"], true);
    // The owner's Halt does add the wait.
    r.hub.halt(Some("live1"), "native_halt").await.unwrap();
    let refused = r.hub.start_for_chat(Some("chat-a"), "live1", "x", &two_apps()).await.unwrap_err();
    assert_eq!(refused.code, "OWNER_HALTED");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn an_idle_session_is_told_to_the_supervisor_and_a_session_that_just_ran_is_not() {
    let mut r = rig("ok", true, true).await;
    start(&mut r).await;
    assert!(!r.hub.session_idle_for(Duration::from_secs(3600)), "not idle for an hour");
    tokio::time::sleep(Duration::from_millis(40)).await;
    assert!(r.hub.session_idle_for(Duration::from_millis(10)), "idle for 10 ms after 40 ms of nothing");
    act(&mut r, json!({"kind": "look", "app": "Fixture"}), None).await;
    assert!(!r.hub.session_idle_for(Duration::from_millis(30)), "a step just ran");
    r.hub.halt(Some("live1"), "idle").await.unwrap();
    assert!(r.hub.status().await["activeSession"].is_null(), "an idle end closes the session");
    assert!(!r.hub.session_idle_for(Duration::ZERO), "no open session is never idle");
    // An idle end adds no wait for the chat.
    assert_eq!(start_chat(&mut r, "chat-a", None).await["started"], true);
    shutdown(&mut r).await;
}

#[tokio::test]
async fn first_look_command_can_run_only_once_and_still_respects_halt() {
    let mut r = rig("ok", true, true).await;
    let out = r.hub.start("live1", "scroll down", &[FIXTURE.into()]).await.unwrap();
    assert_eq!(out["refreshed"], true);
    assert_eq!(r.hub.owner_command("live1", Some("scroll down")).await.unwrap()["matched"], false);
    let cmd = json!({"cmd":"reflex","session_id":"live1","screen_guard":false});
    let reply = orbit_proxy::computer::socket::dispatch(&r.hub, &cmd.to_string()).await;
    assert_eq!(reply["matched"], true, "{reply}");
    assert_eq!(reply["command_kind"], "scroll");
    assert_eq!(r.store.computer_performance().unwrap()[0]["instant"], 1);
    assert_eq!(reply["decision"], "allowed");
    assert_eq!(r.hub.owner_command("live1", None).await.unwrap()["matched"], false);
    r.hub.halt(Some("live1"), "test").await.unwrap();
    assert_eq!(r.hub.owner_command("live1", Some("scroll up")).await.unwrap()["matched"], false);
    shutdown(&mut r).await;
}

#[tokio::test]
async fn only_a_verified_owner_batch_can_replay_in_a_fresh_session() {
    use orbit_proxy::computer::socket::dispatch;
    let mut r = rig("ok", true, true).await;
    let initial = r.hub.start("live1", "Review fixture", &[FIXTURE.into()]).await.unwrap();
    let command = |id: &str| json!({"cmd":"reflex","session_id":id,"screen_guard":false}).to_string();
    let reply = dispatch(&r.hub, &command("live1")).await;
    assert_eq!(reply["matched"], false, "{reply}");
    let label = &initial["elements"][0]["label"];
    let batch = json!({"kind":"batch","steps":[{"kind":"click","label":label},{"kind":"click","label":label}]});
    let (out, _) = act(&mut r, batch, None).await;
    assert_eq!(out["steps"][1]["effect"], "confirmed", "{out}");
    for _ in 0..60 {
        if r.store.get_screen_memory(FIXTURE).unwrap().is_some_and(|m| m.recipes.iter().any(|v| v.replayable)) {
            break;
        }
        sleep(std::time::Duration::from_millis(10)).await;
    }
    let memory = r.store.get_screen_memory(FIXTURE).unwrap();
    assert!(memory.as_ref().is_some_and(|m| m.recipes.iter().any(|v| v.replayable)), "{memory:?} {out}");
    r.hub.halt(Some("live1"), "test").await.unwrap();
    r.hub.start("live2", "Review fixture", &[FIXTURE.into()]).await.unwrap();
    let reply = dispatch(&r.hub, &command("live2")).await;
    assert_eq!(reply["matched"], true, "{reply}");
    assert_eq!(reply["command_kind"], "batch");
    assert_eq!(r.store.computer_performance().unwrap()[0]["reused"], 1);
    assert_eq!(reply["reported_steps"], 2);
    assert!(reply["stopped"].is_null());
    assert_eq!(dispatch(&r.hub, &command("live2")).await["matched"], false);
    shutdown(&mut r).await;
}

#[tokio::test]
async fn guarded_or_revoked_sessions_cannot_run_shortcuts() {
    use orbit_proxy::computer::socket::dispatch;
    let mut r = rig("ok", true, true).await;
    let cmd = |id: &str, guarded: bool| json!({"cmd":"reflex","session_id":id,"screen_guard":guarded}).to_string();
    r.hub.start("live1", "scroll down", &[FIXTURE.into()]).await.unwrap();
    for guarded in [true, false] {
        assert_eq!(dispatch(&r.hub, &cmd("live1", guarded)).await["matched"], false);
    }
    assert_eq!(r.hub.owner_command("live1", Some("scroll down")).await.unwrap()["matched"], false);
    r.hub.halt(Some("live1"), "test").await.unwrap();
    r.hub.start("live2", "Review fixture", &[FIXTURE.into()]).await.unwrap();
    assert_eq!(dispatch(&r.hub, &cmd("live2", false)).await["matched"], false);
    assert_eq!(dispatch(&r.hub, r#"{"cmd":"block_shortcuts","session_id":"live2"}"#).await["ok"], true);
    assert_eq!(r.hub.owner_command("live2", Some("scroll down")).await.unwrap()["matched"], false);
    assert!(tool_names(&r).iter().all(|name| matches!(name.as_str(), "list_windows" | "get_window_state")));
    shutdown(&mut r).await;
}

#[tokio::test]
async fn enabling_takeover_before_shortcut_dispatch_requires_an_active_watch() {
    let mut r = rig("ok", true, true).await;
    r.hub.start("live1", "scroll down", &[FIXTURE.into()]).await.unwrap();
    r.store.update_computer_settings(ComputerSettingsPatch { takeover_stop: Some(true), ..Default::default() }).unwrap();
    let cmd = json!({"cmd":"reflex","session_id":"live1","screen_guard":false});
    let reply = orbit_proxy::computer::socket::dispatch(&r.hub, &cmd.to_string()).await;
    assert_ne!(reply["decision"], "allowed", "{reply}");
    assert_eq!(tool_names(&r), ["list_windows", "get_window_state"]);
    shutdown(&mut r).await;
}

#[tokio::test]
async fn lost_helper_recovers_without_rearming_or_replaying() {
    let mut r = rig("ok", true, true).await;
    start(&mut r).await;
    std::fs::write(r.dir.path().join("crash"), "").unwrap();
    wait_status(&r.hub, |s| s["helper"]["available"] == false).await;
    wait_status(&r.hub, |s| s["helper"]["available"] == true).await;
    assert!(r.hub.screen_session().is_none());
    assert_eq!(r.store.computer_performance().unwrap()[0]["stopCode"], "HELPER_LOST");
    assert!(r.calls().is_empty());
    start_chat(&mut r, "new-chat", None).await;
    shutdown(&mut r).await;
}

#[tokio::test]
async fn heartbeat_continues_while_a_batch_holds_the_driver() {
    let mut r = rig("hang", true, true).await;
    start(&mut r).await;
    act(&mut r, json!({"kind":"look","app":"Fixture"}), None).await;
    let hub = r.hub.clone();
    let batch = tokio::spawn(async move {
        hub.act("live1", &json!({"kind":"batch","steps":[{"kind":"click","element":1},{"kind":"click","element":2}]}), false).await
    });
    wait_calls(&r, "click").await;
    std::fs::write(r.dir.path().join("watch"), "").unwrap();
    sleep(Duration::from_millis(3300)).await;
    let beats = std::fs::read(r.dir.path().join("beats")).unwrap_or_default();
    assert!(beats.len() >= 4);
    assert!(!batch.is_finished());
    r.hub.halt(Some("live1"), "native_halt").await.unwrap();
    timeout(Duration::from_secs(5), batch).await.unwrap().unwrap().unwrap();
    assert_eq!(r.calls().iter().filter(|(n, _)| n == "click").count(), 1);
    shutdown(&mut r).await;
}

#[tokio::test]
async fn planner_resolves_only_one_running_app_and_sends_no_input() {
    let mut r = rig("ok", true, true).await;
    assert_eq!(r.hub.planner_resolve("Fixture").await.unwrap()["bundle"], FIXTURE);
    for name in ["Gone", "Twin", "Not Fixture", ""] {
        assert!(r.hub.planner_resolve(name).await.is_err());
    }
    assert!(r.calls().is_empty());
    assert!(r.hub.screen_session().is_none());
    shutdown(&mut r).await;
}
