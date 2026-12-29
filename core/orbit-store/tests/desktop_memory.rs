use orbit_store::{NewNote, Store, WriteMemory};
use serde_json::json;
use std::sync::Arc;

fn request(value: serde_json::Value) -> WriteMemory {
    serde_json::from_value(value).unwrap()
}

#[test]
fn merge_replay_restore_and_stale_writes_survive_restart() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    let title = "Product code lookup";
    let body = "Keyword search can match a rare product code exactly, while vector search may give the code too little weight and return similar products with different codes [M1].";
    let original = store
        .create_note(NewNote {
            title: title.into(),
            body: body.into(),
        })
        .unwrap();
    let neighbor = store
        .create_note(NewNote {
            title: "Vector search".into(),
            body: "[[Product code lookup]]".into(),
        })
        .unwrap();
    let baseline = serde_json::to_value(store.memory_history(&original.id).unwrap()).unwrap();
    let event = json!({"title":title,"body":format!("{body}\n\nZX-0042 [M2]\n\n[[Vector search]]"),"event":"sku-turn","neighbors":[neighbor.id]});
    let merged = store.write_memory(request(event.clone())).unwrap();
    assert_eq!(merged.id, original.id);
    assert_eq!(merged.body.matches("[M1]").count(), 1);
    assert!(merged.body.contains("ZX-0042 [M2]"));
    assert_eq!(store.brain_graph().unwrap().edges.len(), 2);
    drop(store);
    let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    assert_eq!(store.write_memory(request(event)).unwrap(), merged);
    let history = serde_json::to_value(store.memory_history(&original.id).unwrap()).unwrap();
    assert_eq!(history.as_array().unwrap().len(), 2);
    assert!(
        store
            .write_memory(request(
                json!({"id":original.id,"title":title,"body":"overwrite","base":[title,body]})
            ))
            .is_err()
    );
    let restore = json!({"id":original.id,"title":title,"body":"","restore":baseline[0]["revision"],"head":history[0]["revision"]});
    assert_eq!(
        store.write_memory(request(restore.clone())).unwrap().body,
        body
    );
    assert!(store.write_memory(request(restore)).is_err());
    assert_eq!(store.memory_links().unwrap()["links"], json!([]));
    assert_eq!(store.memory_history(&original.id).unwrap().len(), 3);
    assert_eq!(store.brain_graph().unwrap().edges.len(), 1);
    store.delete_note(&original.id).unwrap();
    assert!(store.memory_history(&original.id).unwrap().is_empty());
}

#[test]
fn recall_exclusion_is_durable_and_blocks_research_updates() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    let note = s
        .create_note(NewNote {
            title: "RAG".into(),
            body: "Embedding".into(),
        })
        .unwrap();
    let history = serde_json::to_value(s.memory_history(&note.id).unwrap()).unwrap();
    s.write_memory(request(
        json!({"id":note.id,"title":"RAG","body":"","head":history[0]["revision"],"private":true}),
    ))
    .unwrap();
    drop(s);
    let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    assert_eq!(s.memory_links().unwrap()["private"], json!([note.id]));
    assert!(s.write_memory(request(json!({"id":note.id,"title":"RAG","body":"Embedding follow-up","expected":"Embedding","event":"new-turn"}))).is_err());
    assert_eq!(s.memory_history(&note.id).unwrap().len(), 1);
}

#[test]
fn source_batches_are_atomic_idempotent_and_versioned() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    let part = json!({"title":"A","body":"Source · a.md\n\nA","origin":"a.md · 1/1"});
    let mut invalid = part.clone();
    invalid["title"] = json!("");
    let import = |parts| store.import_chunks(serde_json::from_value(parts).unwrap());
    assert!(import(json!([part, invalid])).is_err());
    assert!(store.brain_graph().unwrap().nodes.is_empty());
    assert_eq!(import(json!([part, part])).unwrap(), 1);
    assert_eq!(import(json!([part])).unwrap(), 0);
    let graph = store.brain_graph().unwrap();
    assert_eq!(graph.nodes.len(), 1);
    let history = store.memory_history(&graph.nodes[0].id).unwrap();
    assert_eq!(serde_json::to_value(history).unwrap()[0]["origin"], part["origin"]);
}
