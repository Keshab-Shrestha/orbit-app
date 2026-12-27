//! ADR-061: the physical takeover stop and the held-input release. The screen helper is a python fixture that logs each command and
//! emits a `takeover` line when a test asks. The driver is the fake MCP server. No real event tap runs and no input reaches the Mac.
use orbit_proxy::computer::{ComputerHub, LiveSpec, hub::HostCard, screen::Bridge};
use orbit_store::ComputerSettingsPatch;
use serde_json::{Value, json};
use std::{os::unix::fs::PermissionsExt, path::Path, time::Duration};
use tokio::{
    sync::mpsc::Receiver,
    time::{sleep, timeout},
};

const FIXTURE: &str = "org.example.orbit.screenfixture";
const PLAIN_TEXT: &str = "The owner took over. Orbit stopped.";

/// Logs each command to `helper.log`. `watch_mode` = `missing` makes `takeover_watch` fail like a helper with no Input Monitoring.
/// A file `fire` holding `<session> <kind>` makes the next command also emit a `takeover` line (the 500 ms lease keeps commands coming).
const HELPER: &str = r##"#!/usr/bin/env python3
import json,sys,os
sid=None
here=os.path.dirname(os.path.abspath(__file__))
state=lambda:dict(event='state',session_id=sid,haltReady=sid is not None,permissions=dict(accessibility=True,screenRecording=True))
def emit(v): print(json.dumps(v),flush=True)
emit(dict(event='ready',version=1,read_only=True,takeover=True))
for line in sys.stdin:
    c=json.loads(line); cmd=c['cmd']; reply=dict(id=c['id'],ok=True)
    if cmd not in ('heartbeat','disarm','resolve','arm'):
        open(here+'/helper.log','a').write(json.dumps({k:v for k,v in c.items() if k!='id'})+'\n')
    if cmd=='quit': break
    fire=here+'/fire'
    if os.path.exists(fire):
        s,k=open(fire).read().split(); os.remove(fire)
        emit(dict(event='takeover',session_id=s,kind=k))
    if cmd=='arm':
        sid=c['session_id']; reply.update(state()); reply.pop('event')
    elif cmd=='disarm': sid=None
    elif cmd=='resolve': reply['app']=dict(pid=42,bundle_id='org.example.orbit.screenfixture',name='Fixture')
    elif cmd=='takeover_watch':
        mode=open(here+'/watch_mode').read().strip() if os.path.exists(here+'/watch_mode') else 'ok'
        if mode=='missing': reply=dict(id=c['id'],ok=False,code='input_monitoring_missing')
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
}

impl Rig {
    fn helper_commands(&self) -> Vec<Value> {
        let text = std::fs::read_to_string(self.dir.path().join("helper.log")).unwrap_or_default();
        text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
    }
    fn count(&self, cmd: &str) -> usize {
        self.helper_commands().iter().filter(|c| c["cmd"] == cmd).count()
    }
    fn calls_of(&self, tool: &str) -> usize {
        let text = std::fs::read_to_string(self.dir.path().join("calls.log")).unwrap_or_default();
        text.lines().filter(|l| l.contains("\"tools/call\"") && l.contains(&format!("\"name\":\"{tool}\""))).count()
    }
    fn fire(&self, session: &str, kind: &str) {
        std::fs::write(self.dir.path().join("fire"), format!("{session} {kind}")).unwrap();
    }
}

async fn rig(mode: &str, with_driver: bool, watch_mode: &str) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let api = orbit_proxy::api::ApiState::open(dir.path());
    let store = api.store().unwrap().clone();
    store.update_computer_settings(ComputerSettingsPatch { enabled: Some(true), live_input: Some(true), takeover_stop: Some(true), ..Default::default() }).unwrap();
    let helper = dir.path().join("screen-fixture");
    std::fs::write(&helper, HELPER).unwrap();
    std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o755)).unwrap();
    let driver = dir.path().join("fake_mcp_live.sh");
    std::fs::copy(concat!(env!("CARGO_MANIFEST_DIR"), "/../orbit-computer/tests/fixtures/fake_mcp_live.sh"), &driver).unwrap();
    std::fs::write(dir.path().join("mode"), mode).unwrap();
    std::fs::write(dir.path().join("watch_mode"), watch_mode).unwrap();
    let hub = ComputerHub::new();
    hub.attach_store(store.clone());
    let cards = hub.attach_approver();
    let (_client, page) = hub.register_client().await;
    let bridge = Bridge::start(hub.clone(), helper);
    wait_status(&hub, |s| s["helper"]["available"] == true).await;
    if with_driver {
        hub.attach_live_driver(Some(LiveSpec { bin: driver, home: dir.path().join("home") }));
    }
    Rig { hub, store, bridge: Some(bridge), cards, _page: page, dir }
}

async fn wait_status(hub: &ComputerHub, want: impl Fn(&Value) -> bool) {
    timeout(Duration::from_secs(8), async {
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

async fn wait_command(r: &Rig, want: impl Fn(&Value) -> bool) {
    timeout(Duration::from_secs(5), async {
        while !r.helper_commands().iter().any(&want) {
            sleep(Duration::from_millis(10)).await
        }
    })
    .await
    .expect("helper command in time");
}

/// A live start. The switch is the consent, so there is no card.
async fn start_live(r: &mut Rig, chat: Option<&str>) -> Value {
    let (hub, chat) = (r.hub.clone(), chat.map(str::to_owned));
    let task = tokio::spawn(async move { hub.start_for_chat(chat.as_deref(), "live1", "takeover test", &[FIXTURE.to_owned()]).await });
    let out = timeout(Duration::from_secs(10), task).await.expect("start in time").unwrap().expect("reply");
    assert!(r.cards.try_recv().is_err(), "no card");
    out
}

async fn act(r: &Rig, action: Value) -> Value {
    timeout(Duration::from_secs(10), r.hub.act("live1", &action, false)).await.expect("act in time").expect("reply")
}

async fn shutdown(r: &mut Rig) {
    if let Some(b) = r.bridge.take() {
        b.shutdown().await;
    }
}

fn path_exists(dir: &Path, name: &str) -> bool {
    dir.join(name).exists()
}

#[tokio::test]
async fn a_takeover_halts_a_live_session_with_the_plain_text_and_asks_the_helper_to_release_held_input() {
    let mut r = rig("ok", true, "ok").await;
    let out = start_live(&mut r, Some("chat-a")).await;
    assert_eq!((out["started"].as_bool(), out["takeover"].as_str()), (Some(true), Some("watching")));
    assert_eq!(r.hub.status().await["takeover"]["state"], "watching");
    assert_eq!(r.helper_commands().iter().filter(|c| c["cmd"] == "takeover_watch" && c["on"] == true).count(), 1);
    act(&r, json!({"kind":"look","app":"Fixture"})).await;

    r.fire("live1", "key");
    wait_status(&r.hub, |s| s["activeSession"].is_null()).await;
    assert_eq!(r.hub.status().await["takeover"]["state"], "idle");
    wait_command(&r, |c| c["cmd"] == "release_held_input").await;
    let release = r.helper_commands().into_iter().find(|c| c["cmd"] == "release_held_input").unwrap();
    assert_eq!(release["scope"], "tracked", "an owner stop releases only what the helper saw held");

    // The agent gets the plain text, and nothing runs.
    for action in [json!({"kind":"click","element":1}), json!({"kind":"look","app":"Fixture"}), json!({"kind":"batch","steps":[{"kind":"click","element":1}]})] {
        let err = r.hub.act("live1", &action, false).await.unwrap_err();
        assert_eq!((err.code, err.message.as_str()), ("TAKEOVER", PLAIN_TEXT), "{action}");
    }
    assert_eq!(r.calls_of("click"), 0, "no input after the takeover");
    // The audit has its own code. The page frame is not needed here: the row is the record.
    let rows = r.store.computer_audit().unwrap();
    assert!(rows.iter().any(|row| row.action_kind == "halt" && row.code == "TAKEOVER"), "{rows:?}");
    // ADR-067: a halt blocks the next start of that chat for a short time, with no dialog. After that it starts.
    let refused = r.hub.start_for_chat(Some("chat-a"), "live1", "again", &[FIXTURE.to_owned()]).await.unwrap_err();
    assert_eq!(refused.code, "OWNER_HALTED");
    assert!(r.cards.try_recv().is_err(), "no dialog for a halted chat");
    r.hub.set_halt_cooldown(Duration::ZERO);
    let again = r.hub.start_for_chat(Some("chat-a"), "live1", "again", &[FIXTURE.to_owned()]).await.unwrap();
    assert_eq!(again["started"], true);
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_takeover_is_ignored_with_no_session_for_another_session_or_a_bad_kind() {
    let mut r = rig("ok", true, "ok").await;
    // No session: the line comes from the helper, and nothing halts or crashes.
    r.fire("live1", "mouse");
    timeout(Duration::from_secs(5), async { while path_exists(r.dir.path(), "fire") { sleep(Duration::from_millis(10)).await } }).await.expect("the helper sent the line");
    sleep(Duration::from_millis(100)).await;
    assert!(!r.hub.takeover("live1", "mouse").await);
    assert!(r.store.computer_audit().unwrap().is_empty(), "no halt row");
    start_live(&mut r, None).await;
    assert!(!r.hub.takeover("other", "key").await, "another session id");
    assert!(!r.hub.takeover("live1", "keycode:53").await, "only key, mouse and scroll exist");
    assert!(!r.hub.takeover("", "key").await);
    assert!(!r.hub.status().await["activeSession"].is_null(), "the session still runs");
    assert!(r.hub.takeover("live1", "scroll").await, "the real thing halts");
    assert!(r.hub.status().await["activeSession"].is_null());
    assert!(!r.hub.takeover("live1", "key").await, "a second line after the halt is ignored");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn with_the_setting_off_the_helper_is_not_asked_to_watch_and_a_takeover_does_nothing() {
    let mut r = rig("ok", true, "ok").await;
    r.store.update_computer_settings(ComputerSettingsPatch { takeover_stop: Some(false), ..Default::default() }).unwrap();
    let out = start_live(&mut r, None).await;
    assert_eq!(out["takeover"], "off");
    assert_eq!(r.count("takeover_watch"), 0, "the helper never starts a watch");
    assert!(!r.hub.takeover("live1", "key").await);
    r.fire("live1", "key"); // a stray line from a helper is ignored too
    sleep(Duration::from_millis(1200)).await;
    assert!(!path_exists(r.dir.path(), "fire"), "the helper sent the line");
    assert!(!r.hub.status().await["activeSession"].is_null(), "the session runs on");
    assert_eq!(r.hub.status().await["takeover"]["setting"], false);
    // Turning the setting off in the middle of a watch also stops a takeover from halting.
    r.hub.halt(Some("live1"), "test").await.unwrap();
    r.store.update_computer_settings(ComputerSettingsPatch { takeover_stop: Some(true), ..Default::default() }).unwrap();
    assert_eq!(start_live(&mut r, None).await["takeover"], "watching");
    r.store.update_computer_settings(ComputerSettingsPatch { takeover_stop: Some(false), ..Default::default() }).unwrap();
    assert!(!r.hub.takeover("live1", "key").await);
    assert!(!r.hub.status().await["activeSession"].is_null());
    shutdown(&mut r).await;
}

#[tokio::test]
async fn every_halt_of_a_live_session_asks_for_a_release_and_a_driver_fault_asks_for_all() {
    let mut r = rig("crash", true, "ok").await;
    start_live(&mut r, None).await;
    act(&r, json!({"kind":"look","app":"Fixture"})).await;
    let reply = act(&r, json!({"kind":"click","element":1})).await;
    assert_eq!(reply["decision"], "driver_failed");
    wait_command(&r, |c| c["cmd"] == "release_held_input").await;
    let first = r.helper_commands().into_iter().find(|c| c["cmd"] == "release_held_input").unwrap();
    assert_eq!(first["scope"], "all", "the driver died: the helper may have missed its events");
    // An owner halt (the chord, the Stop button, the web Halt) asks for the tracked release.
    start_live(&mut r, None).await;
    r.hub.halt(Some("live1"), "native_halt").await.unwrap();
    wait_command(&r, |c| c["cmd"] == "release_held_input" && c["scope"] == "tracked").await;
    assert_eq!(r.count("release_held_input"), 2);
    // A lost page is a halt too.
    start_live(&mut r, None).await;
    let (_client, _page) = r.hub.register_client().await;
    wait_status(&r.hub, |s| s["activeSession"].is_null()).await;
    timeout(Duration::from_secs(5), async { while r.count("release_held_input") < 3 { sleep(Duration::from_millis(10)).await } }).await.unwrap();
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_read_only_session_asks_for_no_watch_and_no_release() {
    let mut r = rig("ok", false, "ok").await;
    let hub = r.hub.clone();
    let task = tokio::spawn(async move { hub.start("live1", "read test", &[FIXTURE.to_owned()]).await });
    let card = timeout(Duration::from_secs(5), r.cards.recv()).await.unwrap().unwrap();
    r.hub.answer_host(&card, true).unwrap();
    let out = task.await.unwrap().unwrap();
    assert_eq!((out["started"].as_bool(), out["live"].as_bool()), (Some(true), Some(false)));
    assert!(out.get("takeover").is_none());
    assert!(!r.hub.takeover("live1", "key").await, "a read-only session has nothing to take over");
    r.hub.halt(Some("live1"), "native_halt").await.unwrap();
    sleep(Duration::from_millis(700)).await;
    assert_eq!((r.count("takeover_watch"), r.count("release_held_input"), r.count("agent_input")), (0, 0, 0));
    shutdown(&mut r).await;
}

#[tokio::test]
async fn a_helper_that_cannot_watch_blocks_input_and_explains_the_missing_permission() {
    let mut r = rig("ok", true, "missing").await;
    let error = r.hub.start_for_chat(None, "live1", "takeover test", &[FIXTURE.to_owned()]).await.unwrap_err();
    assert_eq!(error.code, "TAKEOVER_UNAVAILABLE");
    assert!(error.message.contains("Input Monitoring"));
    assert!(r.hub.status().await["activeSession"].is_null());
    assert_eq!(r.count("agent_input"), 0);
    assert!(!r.hub.takeover("live1", "key").await, "no watch, so no takeover");
    shutdown(&mut r).await;
}

#[tokio::test]
async fn each_agent_input_is_noted_to_the_helper_before_and_after_it() {
    let mut r = rig("ok", true, "ok").await;
    start_live(&mut r, None).await;
    act(&r, json!({"kind":"look","app":"Fixture"})).await;
    let before = r.count("agent_input");
    let reply = act(&r, json!({"kind":"click","element":1})).await;
    assert_eq!(reply["decision"], "allowed");
    timeout(Duration::from_secs(5), async { while r.count("agent_input") < before + 2 { sleep(Duration::from_millis(10)).await } }).await.unwrap();
    shutdown(&mut r).await;
}
