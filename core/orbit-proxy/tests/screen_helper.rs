//! Host supervisor tests: fixture subprocess only, no screen access or permissions.
use orbit_proxy::{
    api::ApiState,
    computer::{ComputerHub, screen::Bridge},
};
use orbit_store::ComputerSettingsPatch;
use serde_json::{Value, json};
use std::{os::unix::fs::PermissionsExt, time::Duration};
use tokio::time::{sleep, timeout};

fn fixture(dir: &std::path::Path, mode: &str) -> std::path::PathBuf {
    let path = dir.join("screen-fixture");
    let code=r##"#!/usr/bin/env python3
import json,sys
sid=None
stalled=False
mode=MODE
state=lambda:dict(event='state',session_id=sid,haltReady=sid is not None,permissions=dict(accessibility=True,screenRecording=True))
def emit(v): print(json.dumps(v),flush=True)
emit(dict(event='ready',version=1,read_only=True))
for line in sys.stdin:
    c=json.loads(line); cmd=c['cmd']; reply=dict(id=c['id'],ok=True)
    if cmd=='quit': break
    if stalled: continue
    if cmd=='arm':
        sid=c['session_id']; reply.update(state()); reply.pop('event')
    elif cmd=='disarm': sid=None
    elif cmd=='resolve': reply['app']=dict(pid=42,bundle_id='com.apple.Notes',name='Notes')
    elif cmd=='look':
        if mode=='crash': sys.exit(7)
        if mode=='silent': stalled=True;continue
        if mode=='permissions-loss':
            s=state();s['permissions']['accessibility']=False;emit(s);continue
        if mode=='native-halt': emit(dict(event='halt',session_id=sid,reason='halt_key'));sid=None;continue
        reply['result']=dict(pid=42,bundle_id='com.apple.Notes',window_id=7,elements=[dict(id=1,role='AXStaticText',label='fixture')])
    emit(reply)
    emit(state())
"##.replace("MODE",&format!("'{mode}'"));
    std::fs::write(&path, code).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}
async fn until(hub: &ComputerHub, want: impl Fn(&Value) -> bool) {
    timeout(Duration::from_secs(5), async {
        loop {
            if want(&hub.status().await) {
                break;
            }
            sleep(Duration::from_millis(10)).await
        }
    })
    .await
    .unwrap();
}
async fn start(hub: &ComputerHub) -> tokio::sync::mpsc::Receiver<String> {
    let mut cards = hub.attach_approver();
    let (_client, _rx) = hub.register_client().await;
    let h = hub.clone();
    let task = tokio::spawn(async move { h.start("fixture", "read test", &["com.apple.Notes".into()]).await });
    let card = timeout(Duration::from_secs(5), cards.recv()).await.unwrap().unwrap();
    hub.answer_host(&card, true).unwrap();
    assert_eq!(task.await.unwrap().unwrap()["started"], true);
    // Keep the sender's page channel open for subsequent approval-free reads.
    _rx
}
#[tokio::test]
async fn supervisor_round_trip_and_clean_shutdown() {
    let dir = tempfile::tempdir().unwrap();
    let api = ApiState::open(dir.path());
    let store = api.store().unwrap().clone();
    store.update_computer_settings(ComputerSettingsPatch { enabled: Some(true), ..Default::default() }).unwrap();
    let hub = ComputerHub::new();
    hub.attach_store(store);
    let bridge = Bridge::start(hub.clone(), fixture(dir.path(), "normal"));
    until(&hub, |s| s["helper"]["available"] == true).await;
    let _page = start(&hub).await;
    let result = hub.act("fixture", &json!({"kind":"look","app":"Notes"}), false).await.unwrap();
    assert_eq!(result["elements"][0]["label"], "fixture");
    timeout(Duration::from_secs(3), bridge.shutdown()).await.unwrap();
    assert_eq!(hub.status().await["helper"]["available"], false);
    assert!(hub.status().await["activeSession"].is_null());
}
#[tokio::test]
async fn helper_crash_and_native_halt_end_sessions() {
    for mode in ["crash", "native-halt", "permissions-loss", "silent"] {
        let dir = tempfile::tempdir().unwrap();
        let api = ApiState::open(dir.path());
        let store = api.store().unwrap().clone();
        store.update_computer_settings(ComputerSettingsPatch { enabled: Some(true), ..Default::default() }).unwrap();
        let hub = ComputerHub::new();
        hub.attach_store(store);
        let bridge = Bridge::start(hub.clone(), fixture(dir.path(), mode));
        until(&hub, |s| s["helper"]["available"] == true).await;
        let _page = start(&hub).await;
        let h = hub.clone();
        let read = tokio::spawn(async move { h.act("fixture", &json!({"kind":"look","app":"Notes"}), false).await });
        until(&hub, |s| s["activeSession"].is_null()).await;
        bridge.shutdown().await;
        assert!(read.await.unwrap().is_err());
    }
}
