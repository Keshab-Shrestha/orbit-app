//! Native-only computer approval. No Tauri command, HTTP route or page message can answer it.
use orbit_proxy::computer::{ComputerHub, hub::HostCard};
use serde_json::Value;
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

pub fn start(app: AppHandle, hub: ComputerHub) {
    let mut cards = hub.attach_approver();
    tauri::async_runtime::spawn(async move {
        while let Some(card) = cards.recv().await {
            if !hub.card_pending(card.client, &card.card_id) {
                continue;
            }
            let body = description(&card);
            let spec = dialog_spec(&card.frame);
            let allow_label = spec.allow;
            let reply_hub = hub.clone();
            let (done, wait) = tokio::sync::oneshot::channel();
            app.dialog()
                .message(body)
                .title(spec.title)
                .kind(spec.kind)
                // Two buttons. The first one, the refusal, is the default: Enter, Escape and closing all refuse.
                .buttons(MessageDialogButtons::OkCancelCustom(spec.refuse.into(), allow_label.into()))
                .show_with_result(move |result| {
                    let allowed = matches!(result, MessageDialogResult::Custom(ref label) if label == allow_label);
                    // Used, expired, halted and disconnected cards cannot be answered.
                    let _ = reply_hub.answer_host(&card, allowed);
                    let _ = done.send(());
                });
            // One native dialog at a time. A late click on an expired dialog has no effect.
            let _ = wait.await;
        }
    });
}

/// Title, icon and the two buttons of one dialog. Each kind of question has its own title and its own button words,
/// so the owner can tell them apart at a glance. `refuse` is the first and default button.
struct DialogSpec {
    title: &'static str,
    kind: MessageDialogKind,
    allow: &'static str,
    refuse: &'static str,
}

fn dialog_spec(card: &Value) -> DialogSpec {
    let is_live = card["backend"] == "live" || card["live"] == true;
    let is_start = card["kind"] == "start";
    match (is_live, is_start, card["resume"] == true) {
        // A halt stopped this chat. This is the only live question left.
        (true, true, true) => DialogSpec { title: "Orbit — You stopped this chat", kind: MessageDialogKind::Info, allow: "Continue", refuse: "Keep stopped" },
        (true, true, false) => DialogSpec { title: "Orbit — Control apps in this chat", kind: MessageDialogKind::Warning, allow: "Allow", refuse: "Don't allow" },
        (true, false, _) => DialogSpec { title: "Orbit — Approve one action", kind: MessageDialogKind::Warning, allow: "Allow once", refuse: "Decline" },
        (false, true, _) => DialogSpec { title: "Orbit — Start a computer session", kind: MessageDialogKind::Warning, allow: "Start", refuse: "Don't start" },
        (false, false, _) => DialogSpec { title: "Orbit — Approve one action", kind: MessageDialogKind::Warning, allow: "Allow once", refuse: "Decline" },
    }
}

fn app_list(card: &Value) -> String {
    card["apps"].as_array().map(|a| a.iter().map(text).collect::<Vec<_>>().join(", ")).unwrap_or_default()
}

fn text(value: &Value) -> String {
    value
        .as_str()
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control() && !matches!(*c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        .take(2000)
        .collect()
}

fn description(card: &HostCard) -> String {
    let v = &card.frame;
    let is_live = v["backend"] == "live" || v["live"] == true;
    if is_live {
        // The owner sees a plain question. No reason code, no backend line, no timer text.
        return if v["kind"] == "start" && v["resume"] == true {
            // ADR-059: only a chat that a halt stopped gets a dialog. The text is plain and has no owner data.
            "You stopped Orbit in this chat. Allow it to control apps again?".to_owned()
        } else if v["kind"] == "start" {
            "Allow Orbit to control apps on your Mac in this chat?\n\nOrbit can click and type in any app until you press Halt (Control + Option + Esc). Orbit never uses password fields or system folders.".to_owned()
        } else {
            format!("Allow this action?\n\n{}", text(&v["summary"]))
        };
    }
    let action = if v["kind"] == "start" {
        let apps = app_list(v);
        format!(
            "Start computer session?\n\nAgent-provided goal:\n{}\n\nApps: {}\n{}",
            text(&v["goal"]),
            apps,
            limits_text(v)
        )
    } else {
        format!("Allow this computer action?\n\nAction details (data):\n{}", text(&v["summary"]))
    };
    let mode = mode_text(v);
    format!(
        "{}\n\nReason: {}.\n{}\nThis request expires after {} seconds. Late answers are ignored.",
        action,
        text(&v["code"]),
        mode,
        v["expires_in_s"]
    )
}

/// ADR-058: 0 steps and 0 minutes mean no limit. A nonzero value is a cap that the owner set by hand.
fn limits_text(card: &serde_json::Value) -> String {
    let n = |k: &str| card[k].as_u64().unwrap_or(0);
    match (n("max_steps"), n("max_minutes")) {
        (0, 0) => "No step or time limit.".to_owned(),
        (s, 0) => format!("Limits: {s} steps, no time limit."),
        (0, m) => format!("Limits: no step limit, {m} minutes."),
        (s, m) => format!("Limits: {s} steps, {m} minutes."),
    }
}

/// What the dialog tells the owner about the backend. The card says which one runs; an old card falls back to the flags.
fn mode_text(card: &Value) -> &'static str {
    const LIVE: &str = "LIVE: Orbit sends real clicks and typing to your Mac.";
    const READ_ONLY: &str = "Read-only: app window text may be returned to the agent. Clicking and typing are disabled.";
    const DRY_RUN: &str = "Dry run: nothing is sent to your Mac.";
    match card["backend"].as_str() {
        Some("live") => LIVE,
        Some("read_only") => READ_ONLY,
        Some("dry_run") => DRY_RUN,
        _ if card["live"] == true => LIVE,
        _ if card["read_only"] == true => READ_ONLY,
        _ => DRY_RUN,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_limits_read_as_no_limit() {
        assert_eq!(limits_text(&serde_json::json!({"max_steps": 0, "max_minutes": 0})), "No step or time limit.");
        assert_eq!(limits_text(&serde_json::json!({"max_steps": 40, "max_minutes": 10})), "Limits: 40 steps, 10 minutes.");
        assert_eq!(limits_text(&serde_json::json!({})), "No step or time limit.");
    }

    #[test]
    fn each_kind_of_dialog_has_its_own_title_and_the_refusal_is_the_first_button() {
        let specs = [
            dialog_spec(&serde_json::json!({"kind": "start", "backend": "live", "resume": true})),
            dialog_spec(&serde_json::json!({"kind": "start", "backend": "live"})),
            dialog_spec(&serde_json::json!({"kind": "action", "backend": "live"})),
            dialog_spec(&serde_json::json!({"kind": "start", "backend": "read_only"})),
            dialog_spec(&serde_json::json!({"kind": "action", "backend": "dry_run"})),
        ];
        let titles: Vec<&str> = specs.iter().map(|s| s.title).collect();
        // The two action dialogs share one title on purpose. Every other kind differs.
        assert_eq!(titles[0], "Orbit — You stopped this chat");
        assert_eq!(titles[1], "Orbit — Control apps in this chat");
        assert_eq!(titles[3], "Orbit — Start a computer session");
        assert_eq!(titles[2], titles[4]);
        let mut distinct = vec![titles[0], titles[1], titles[2], titles[3]];
        distinct.sort_unstable();
        distinct.dedup();
        assert_eq!(distinct.len(), 4);
        assert!(specs.iter().all(|s| s.allow != s.refuse && !s.refuse.eq_ignore_ascii_case("allow")));
    }

    #[test]
    fn the_dialog_names_the_backend_that_runs() {
        assert!(mode_text(&serde_json::json!({"backend": "live"})).starts_with("LIVE"));
        assert!(mode_text(&serde_json::json!({"backend": "read_only"})).starts_with("Read-only"));
        assert!(mode_text(&serde_json::json!({"backend": "dry_run"})).starts_with("Dry run"));
        assert!(mode_text(&serde_json::json!({"read_only": true})).starts_with("Read-only"));
        assert!(mode_text(&serde_json::json!({"live": true})).starts_with("LIVE"));
    }

    #[test]
    fn a_live_start_card_asks_about_the_chat_and_a_read_only_one_does_not() {
        let card = |backend: &str| HostCard {
            client: 1,
            card_id: "c".into(),
            frame: serde_json::json!({"kind": "start", "backend": backend, "goal": "g", "apps": ["a.b"], "max_steps": 40, "max_minutes": 10, "code": "SESSION_START", "expires_in_s": 60}),
        };
        let live = description(&card("live"));
        assert!(live.starts_with("Allow Orbit to control apps on your Mac in this chat?"));
        assert!(live.contains("Orbit never uses password fields or system folders."));
        assert!(live.contains("Control + Option + Esc"));
        assert!(!live.contains("Reason:") && !live.contains("Dry run") && !live.contains("Read-only"));
        let mut resumed = card("live");
        resumed.frame["resume"] = true.into();
        assert_eq!(description(&resumed), "You stopped Orbit in this chat. Allow it to control apps again?");
        let read_only = description(&card("read_only"));
        assert!(read_only.starts_with("Start computer session?") && !read_only.contains("this chat"));
    }

    #[test]
    fn dialog_text_strips_controls_and_bounds_untrusted_text() {
        assert_eq!(text(&serde_json::json!("goal\u{202e}\ntext")), "goaltext");
        assert_eq!(text(&serde_json::json!("x".repeat(3000))).len(), 2000);
    }
}
