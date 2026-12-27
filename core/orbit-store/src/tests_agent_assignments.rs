use super::*;
use std::{fs, path::Path, sync::Arc};
use tempfile::tempdir;

fn agent(store: &Store, name: &str) -> Agent {
    store
        .create_agent(NewAgent {
            name: name.into(),
            role: "Tester".into(),
            soul: Some("Test edge cases.".into()),
            department: Some("QA".into()),
            reports_to: None,
            tier: None,
            max_runs: Some(3),
        })
        .unwrap()
}

fn assign(store: &Store, key: &str, specialist: &Agent, busy: bool, root: &Path) -> Result<(Task, Agent)> {
    store.prepare_agent_assignment(
        key,
        &specialist.id,
        busy,
        Some(root),
        NewTask {
            title: "Test expiry".into(),
            detail: None,
            agent_id: None,
            labels: None,
            parent_id: None,
        },
    )
}

#[test]
fn busy_specialist_creates_one_persistent_independent_copy_with_project_grants() {
    let tmp = tempdir().unwrap();
    let store = Store::open(tmp.path(), Arc::new(|_| {})).unwrap();
    let source = agent(&store, "Test agent");
    let root = tmp.path().join("Orbit");
    let fixtures = root.join("fixtures");
    let mobile = tmp.path().join("Mobile");
    fs::create_dir_all(&fixtures).unwrap();
    fs::create_dir(&mobile).unwrap();
    let outside_link = root.join("mobile-link");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&mobile, &outside_link).unwrap();
    let source = store
        .update_agent(
            &source.id,
            AgentPatch {
                model: Some(Some("test-model".into())),
                browser: Some(true),
                folder_grants: Some(vec![
                    fixtures.display().to_string(),
                    mobile.display().to_string(),
                    outside_link.display().to_string(),
                ]),
                skill_ids: Some(vec!["qa-tests".into()]),
                ..AgentPatch::default()
            },
        )
        .unwrap();
    let key = new_id();
    let (task, copy) = assign(&store, &key, &source, true, &root).unwrap();
    assert_ne!(source.id, copy.id);
    assert_eq!(task.agent_id.as_deref(), Some(copy.id.as_str()));
    assert_eq!(copy.soul, source.soul);
    assert_eq!(copy.skill_ids, source.skill_ids);
    assert_eq!(copy.model, source.model);
    assert_eq!(
        copy.folder_grants,
        vec![fixtures.canonicalize().unwrap().display().to_string()]
    );
    drop(store);

    let store = Store::open(tmp.path(), Arc::new(|_| {})).unwrap();
    let (replayed_task, replayed_agent) = assign(&store, &key, &source, false, &root).unwrap();
    assert_eq!(
        (replayed_task.id, replayed_agent.id),
        (task.id.clone(), copy.id.clone())
    );
    assert_eq!(store.list_agents().unwrap().len(), 2);
    assert_eq!(store.list_tasks().unwrap().len(), 1);
    store
        .update_agent(
            &copy.id,
            AgentPatch {
                model: Some(Some("mobile-tests".into())),
                ..AgentPatch::default()
            },
        )
        .unwrap();
    assert_eq!(store.get_agent(&source.id).unwrap().model, source.model);
    assert_eq!(assign(&store, &new_id(), &copy, false, &root).unwrap().1.id, copy.id);
    store
        .update_task(
            &task.id,
            TaskPatch {
                agent_id: Some(Some(source.id.clone())),
                ..TaskPatch::default()
            },
        )
        .unwrap();
    assert!(assign(&store, &key, &source, true, &root).is_err());
    store.delete_task(&task.id).unwrap();
    assert!(assign(&store, &key, &source, true, &root).is_err());
    assert_eq!(store.list_agents().unwrap().len(), 2);
}

#[test]
fn a_parent_folder_grant_is_narrowed_to_the_project_and_failed_tasks_leave_no_copy() {
    let tmp = tempdir().unwrap();
    let store = Store::open(tmp.path(), Arc::new(|_| {})).unwrap();
    let source = agent(&store, "Scout");
    let root = tmp.path().join("project");
    fs::create_dir(&root).unwrap();
    let source = store
        .update_agent(
            &source.id,
            AgentPatch {
                folder_grants: Some(vec![tmp.path().display().to_string()]),
                ..AgentPatch::default()
            },
        )
        .unwrap();
    let (_, copy) = assign(&store, &new_id(), &source, true, &root).unwrap();
    assert_eq!(
        copy.folder_grants,
        vec![root.canonicalize().unwrap().display().to_string()]
    );
    assert!(
        store
            .prepare_agent_assignment(
                &new_id(),
                &source.id,
                true,
                Some(&root),
                NewTask {
                    title: "".into(),
                    detail: None,
                    agent_id: None,
                    labels: None,
                    parent_id: None,
                }
            )
            .is_err()
    );
    assert_eq!(store.list_agents().unwrap().len(), 2);
}

#[test]
fn concurrent_requests_with_the_same_identity_create_a_single_copy() {
    let tmp = tempdir().unwrap();
    let store = Store::open(tmp.path(), Arc::new(|_| {})).unwrap();
    let source = agent(&store, "Writer");
    let key = new_id();
    let ready = std::sync::Barrier::new(4);
    std::thread::scope(|scope| {
        let calls: Vec<_> = (0..4)
            .map(|_| {
                scope.spawn(|| {
                    ready.wait();
                    let (task, agent) = assign(&store, &key, &source, true, tmp.path()).unwrap();
                    (task.id, agent.id)
                })
            })
            .collect();
        let receipts: std::collections::HashSet<_> = calls.into_iter().map(|call| call.join().unwrap()).collect();
        assert_eq!(receipts.len(), 1);
    });
    assert_eq!(store.list_tasks().unwrap().len(), 1);
    assert_eq!(store.list_agents().unwrap().len(), 2);
}
