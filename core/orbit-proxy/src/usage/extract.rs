//! Find usage facts in the frames that the proxy already forwards (ADR-030). A pure module: text in, facts out.
//!
//! Where the numbers are (read from `packages/contracts`, not guessed). The sidecar streams thread events over the
//! Effect RPC call `orchestration.subscribeThread`. Each stream message is
//! `{"_tag":"Chunk","requestId":"..","values":[ item, ... ]}`. An item with `"kind":"event"` holds
//! `event: {type, threadId, driver?, providerInstanceId?, occurredAt, payload}`. The event
//! `provider-turn.updated` carries the whole provider turn in `payload`: `id`, `providerThreadId`, `status`, `model?`
//! and `turnTokenUsage?` (`inputTokens`, `outputTokens`, `cachedInputTokens?`, `cacheCreationTokens?`, ...). The event
//! `provider-thread.updated` maps a provider thread to its `driver`.
//!
//! Rules:
//! - Only the fields above are read. A prompt, an answer, a path or a tool argument is never copied, because no struct
//!   below has a field for it. The JSON parser skips what no struct names.
//! - A turn counts once, when its `status` is `completed`, `failed`, `cancelled` or `interrupted`. A running update
//!   carries no final total. The store keeps one row for each (thread, turn).
//! - `turnTokenUsage` is the per-turn count. `tokenUsage` (a thread level snapshot) is not used. A turn without
//!   counts, or one that ran a local command, is skipped without an error.
//! - A frame can arrive in parts: each part but the last starts with U+001E (`packages/shared/src/socketFrameParts.ts`).
//!   The extractor joins them.
//! - Anything that does not fit is a parse failure: counted, never fatal, never logged with content.
use orbit_store::{UsageFact, time::parse_iso};
use serde::Deserialize;
use serde_json::value::RawValue;
use std::collections::HashMap;

/// The first character of every part of a split frame but the last.
const PART_PREFIX: char = '\u{1e}';
/// The largest frame (joined) that the extractor reads. A bigger one is a snapshot or a bulk read, not a usage event.
pub const MAX_FRAME: usize = 4 * 1024 * 1024;
/// A frame with more facts than this is cut. A real chunk holds a few.
const MAX_FACTS_PER_FRAME: usize = 256;
/// Provider threads whose driver is remembered. At the cap the memory is cleared (a cheap bound, not an LRU).
const MAX_DRIVERS: usize = 2048;
const UNKNOWN: &str = "unknown";
const NEEDLES: [&str; 2] = ["provider-turn.updated", "provider-thread.updated"];

/// What one frame gave.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Extracted {
    pub facts: Vec<UsageFact>,
    /// Candidate items or frames that did not parse or did not fit. Counted by the caller.
    pub failures: u32,
}

/// One per WebSocket connection: it joins the parts of a frame and remembers which driver a provider thread uses.
#[derive(Default)]
pub struct Extractor {
    pending: String,
    /// The current split frame is too big: drop its parts until the last one.
    discarding: bool,
    drivers: HashMap<String, String>,
}

#[derive(Deserialize)]
struct Message {
    #[serde(default)]
    values: Option<Vec<Box<RawValue>>>,
}

#[derive(Deserialize)]
struct Item {
    kind: Option<String>,
    event: Option<Event>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    #[serde(rename = "type")]
    kind: Option<String>,
    thread_id: Option<String>,
    driver: Option<String>,
    provider_instance_id: Option<String>,
    occurred_at: Option<String>,
    /// Parsed only for the two event types that are read: another event can hold anything here.
    payload: Option<Box<RawValue>>,
}

/// The union of the two payloads that are read. Every field is optional: the event type says which are needed.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Payload {
    id: Option<String>,
    provider_thread_id: Option<String>,
    status: Option<String>,
    model: Option<String>,
    driver: Option<String>,
    turn_token_usage: Option<TurnUsage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TurnUsage {
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cached_input_tokens: Option<u64>,
    cache_creation_tokens: Option<u64>,
    local_command: Option<bool>,
    models: Option<Vec<String>>,
}

impl Extractor {
    /// Feed one text frame as it came from the sidecar. `now` (epoch ms) stands in for a missing or wrong time.
    pub fn feed(&mut self, frame: &str, now: i64) -> Extracted {
        let mut out = Extracted::default();
        let Some(whole) = self.join(frame, &mut out) else { return out };
        let text = whole.as_deref().unwrap_or(frame);
        if !NEEDLES.iter().any(|n| text.contains(n)) {
            return out; // not a candidate: not an error
        }
        self.read(text, now, &mut out);
        out
    }

    /// `Some(None)`: use `frame` as it is. `Some(Some(text))`: use the joined text. `None`: wait for more parts.
    fn join(&mut self, frame: &str, out: &mut Extracted) -> Option<Option<String>> {
        if let Some(part) = frame.strip_prefix(PART_PREFIX) {
            if !self.discarding && self.pending.len() + part.len() > MAX_FRAME {
                self.pending = String::new();
                self.discarding = true;
                out.failures += 1;
            }
            if !self.discarding {
                self.pending.push_str(part);
            }
            return None;
        }
        if self.discarding {
            self.discarding = false;
            return None; // the last part of a frame that was too big
        }
        if self.pending.is_empty() {
            return Some(None);
        }
        let mut whole = std::mem::take(&mut self.pending);
        if whole.len() + frame.len() > MAX_FRAME {
            out.failures += 1;
            return None;
        }
        whole.push_str(frame);
        Some(Some(whole))
    }

    fn read(&mut self, text: &str, now: i64, out: &mut Extracted) {
        // One message, or an array of messages (the JSON serialization allows both).
        let messages: Result<Vec<Message>, _> = match text.trim_start().as_bytes().first() {
            Some(b'[') => serde_json::from_str(text),
            Some(b'{') => serde_json::from_str::<Message>(text).map(|m| vec![m]),
            _ => {
                out.failures += 1;
                return;
            }
        };
        let Ok(messages) = messages else {
            out.failures += 1;
            return;
        };
        for item in messages.into_iter().filter_map(|m| m.values).flatten() {
            if out.facts.len() >= MAX_FACTS_PER_FRAME {
                out.failures += 1;
                return;
            }
            self.item(item.get(), now, out);
        }
    }

    fn item(&mut self, raw: &str, now: i64, out: &mut Extracted) {
        if !NEEDLES.iter().any(|n| raw.contains(n)) {
            return;
        }
        let Ok(item) = serde_json::from_str::<Item>(raw) else {
            out.failures += 1;
            return;
        };
        let (Some("event"), Some(event)) = (item.kind.as_deref(), item.event) else { return };
        match event.kind.as_deref() {
            Some("provider-thread.updated") => self.remember_driver(&event),
            Some("provider-turn.updated") => match self.turn_fact(event, now) {
                Turn::Fact(fact) => out.facts.push(fact),
                Turn::Skip => {}
                Turn::Failure => out.failures += 1,
            },
            _ => {}
        }
    }

    fn remember_driver(&mut self, event: &Event) {
        let Some(Ok(Payload { id: Some(id), driver, .. })) = event.payload.as_ref().map(|p| serde_json::from_str::<Payload>(p.get())) else { return };
        let Some(driver) = driver.as_ref().or(event.driver.as_ref()) else { return };
        if self.drivers.len() >= MAX_DRIVERS {
            self.drivers.clear();
        }
        self.drivers.insert(id.clone(), driver.clone());
    }

    fn turn_fact(&self, event: Event, now: i64) -> Turn {
        let Event { thread_id, driver, provider_instance_id, occurred_at, payload, .. } = event;
        let (Some(thread_id), Some(payload)) = (thread_id, payload) else { return Turn::Failure };
        let Ok(payload) = serde_json::from_str::<Payload>(payload.get()) else { return Turn::Failure };
        let (Some(turn_id), Some(status)) = (payload.id, payload.status) else { return Turn::Failure };
        // Not final yet: nothing to count. An unknown status is also skipped, not guessed.
        let ok = match status.as_str() {
            "completed" => true,
            "failed" | "cancelled" | "interrupted" => false,
            _ => return Turn::Skip,
        };
        let Some(usage) = payload.turn_token_usage else { return Turn::Skip };
        if usage.local_command == Some(true) || (usage.input_tokens.is_none() && usage.output_tokens.is_none()) {
            return Turn::Skip;
        }
        let provider = driver
            .or_else(|| payload.provider_thread_id.as_ref().and_then(|id| self.drivers.get(id).cloned()))
            .or(provider_instance_id)
            .unwrap_or_else(|| UNKNOWN.to_owned());
        let model = payload.model.or_else(|| usage.models.and_then(|m| m.into_iter().next())).unwrap_or_else(|| UNKNOWN.to_owned());
        Turn::Fact(UsageFact {
            at: occurred_at.as_deref().and_then(parse_iso).unwrap_or(now),
            provider,
            model,
            thread_id,
            turn_id,
            input_tokens: usage.input_tokens.unwrap_or(0),
            output_tokens: usage.output_tokens.unwrap_or(0),
            cache_read_tokens: usage.cached_input_tokens.unwrap_or(0),
            cache_write_tokens: usage.cache_creation_tokens.unwrap_or(0),
            ok,
        })
    }
}

enum Turn {
    Fact(UsageFact),
    Skip,
    Failure,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const NOW: i64 = 1_794_646_800_000;

    /// The shape of `OrchestrationV2ThreadStreamItem` for `provider-turn.updated`, as `Schema.toCodecJson` writes it.
    fn turn_event(turn: &str, status: &str, usage: Value) -> Value {
        json!({
            "kind": "event", "sequence": 41,
            "event": {
                "id": "evt-1", "type": "provider-turn.updated", "threadId": "thr-1", "runId": "run-1", "nodeId": "node-1",
                "driver": "codex", "providerInstanceId": "codex", "occurredAt": "2026-11-14T09:00:00.250Z",
                "payload": {
                    "id": turn, "providerThreadId": "pt-1", "nodeId": "node-1", "runAttemptId": "att-1", "nativeTurnRef": null,
                    "ordinal": 3, "status": status, "startedAt": "2026-11-14T08:59:00.000Z", "completedAt": "2026-11-14T09:00:00.000Z",
                    "model": "gpt-5.6-sol",
                    "tokenUsage": {"usedTokens": 91_000, "inputTokens": 777_777, "outputTokens": 777_777, "updatedAt": "2026-11-14T09:00:00.000Z"},
                    "turnTokenUsage": usage
                }
            }
        })
    }

    fn complete() -> Value {
        json!({"usageScope": "main_agent", "usageStatus": "complete", "hasSubagents": false, "inputTokens": 1200, "outputTokens": 340, "cachedInputTokens": 800, "cacheCreationTokens": 50, "reasoningTokens": 100, "models": ["gpt-5.6-sol"]})
    }

    fn chunk(values: &[Value]) -> String {
        json!({"_tag": "Chunk", "requestId": "7", "values": values}).to_string()
    }

    #[test]
    fn a_completed_turn_gives_one_fact_from_the_turn_counts_and_not_the_thread_snapshot() {
        let mut x = Extractor::default();
        let got = x.feed(&chunk(&[turn_event("turn-9", "completed", complete())]), NOW);
        assert_eq!(got.failures, 0);
        assert_eq!(
            got.facts,
            [UsageFact {
                at: 1_794_646_800_250,
                provider: "codex".into(),
                model: "gpt-5.6-sol".into(),
                thread_id: "thr-1".into(),
                turn_id: "turn-9".into(),
                input_tokens: 1200,
                output_tokens: 340,
                cache_read_tokens: 800,
                cache_write_tokens: 50,
                ok: true,
            }]
        );
    }

    #[test]
    fn failed_cancelled_and_interrupted_turns_count_as_not_ok_and_running_turns_do_not_count() {
        let mut x = Extractor::default();
        for (status, counts, ok) in [("failed", true, false), ("cancelled", true, false), ("interrupted", true, false), ("running", false, false), ("pending", false, false), ("future-status", false, false)] {
            let got = x.feed(&chunk(&[turn_event("t", status, complete())]), NOW);
            assert_eq!(got.failures, 0, "{status}");
            assert_eq!(got.facts.len(), usize::from(counts), "{status}");
            if counts {
                assert_eq!(got.facts[0].ok, ok, "{status}");
            }
        }
    }

    #[test]
    fn partial_usage_keeps_what_is_known_and_unavailable_or_local_command_turns_are_skipped() {
        let mut x = Extractor::default();
        let partial = json!({"usageScope": "main_agent", "usageStatus": "partial", "hasSubagents": true, "outputTokens": 9});
        let got = x.feed(&chunk(&[turn_event("t", "completed", partial)]), NOW);
        assert_eq!((got.facts[0].input_tokens, got.facts[0].output_tokens, got.facts[0].cache_read_tokens), (0, 9, 0));
        let unavailable = json!({"usageScope": "main_agent", "usageStatus": "unavailable", "hasSubagents": false});
        let local = json!({"usageScope": "main_agent", "usageStatus": "complete", "hasSubagents": false, "inputTokens": 5, "outputTokens": 5, "localCommand": true});
        for usage in [unavailable, local] {
            let got = x.feed(&chunk(&[turn_event("t2", "completed", usage)]), NOW);
            assert_eq!((got.facts.len(), got.failures), (0, 0));
        }
        let mut no_usage = turn_event("turn-three", "completed", Value::Null);
        no_usage["event"]["payload"].as_object_mut().unwrap().remove("turnTokenUsage");
        assert_eq!(x.feed(&chunk(&[no_usage]), NOW), Extracted::default());
    }

    #[test]
    fn the_provider_comes_from_the_event_then_the_remembered_thread_then_the_instance() {
        let mut x = Extractor::default();
        let mut event = turn_event("t", "completed", complete());
        event["event"].as_object_mut().unwrap().remove("driver");
        // Without a driver, the instance id is the provider.
        assert_eq!(x.feed(&chunk(&[event.clone()]), NOW).facts[0].provider, "codex");
        // A `provider-thread.updated` event teaches the driver of the provider thread.
        let thread = json!({"kind": "event", "sequence": 40, "event": {"id": "e0", "type": "provider-thread.updated", "threadId": "thr-1", "occurredAt": "2026-11-14T08:00:00.000Z",
            "payload": {"id": "pt-1", "driver": "claude", "providerInstanceId": "claude-work", "status": "active"}}});
        assert_eq!(x.feed(&chunk(&[thread]), NOW).facts.len(), 0);
        assert_eq!(x.feed(&chunk(&[event.clone()]), NOW).facts[0].provider, "claude");
        // Nothing known at all: "unknown". No model: "unknown".
        let mut bare = event;
        bare["event"].as_object_mut().unwrap().remove("providerInstanceId");
        bare["event"]["payload"].as_object_mut().unwrap().remove("model");
        bare["event"]["payload"]["providerThreadId"] = json!("pt-other");
        bare["event"]["payload"]["turnTokenUsage"].as_object_mut().unwrap().remove("models");
        let got = x.feed(&chunk(&[bare]), NOW).facts.remove(0);
        assert_eq!((got.provider.as_str(), got.model.as_str()), ("unknown", "unknown"));
    }

    #[test]
    fn the_model_falls_back_to_the_first_reported_model_and_a_bad_time_to_now() {
        let mut x = Extractor::default();
        let mut event = turn_event("t", "completed", complete());
        event["event"]["payload"].as_object_mut().unwrap().remove("model");
        event["event"]["occurredAt"] = json!("yesterday");
        let got = x.feed(&chunk(&[event]), NOW).facts.remove(0);
        assert_eq!((got.model.as_str(), got.at), ("gpt-5.6-sol", NOW));
    }

    #[test]
    fn unknown_other_and_broken_frames_never_panic_and_only_candidates_count_as_failures() {
        let mut x = Extractor::default();
        let silent = [
            r#"{"_tag":"Ping"}"#.to_owned(),
            r#"{"_tag":"Pong"}"#.to_owned(),
            r#"{"_tag":"Exit","requestId":"1","exit":{"_tag":"Success","value":{"x":1}}}"#.to_owned(),
            chunk(&[json!({"kind": "synchronized"}), json!({"kind": "unknown-event", "sequence": 5, "eventType": "x"})]),
            chunk(&[json!({"kind": "event", "sequence": 1, "event": {"type": "message.updated", "threadId": "t", "payload": {"text": "provider-turn.updated"}}})]),
            "not json at all".to_owned(),
            String::new(),
        ];
        for frame in &silent {
            assert_eq!(x.feed(frame, NOW), Extracted::default(), "{frame}");
        }
        // Candidates that are broken are counted. Nothing else happens.
        let broken = [
            r#"{"_tag":"Chunk","values":[{"kind":"event","event":{"type":"provider-turn.updated"#.to_owned(), // cut off
            "provider-turn.updated".to_owned(),                                                              // not JSON
            chunk(&[json!({"kind": "event", "event": {"type": "provider-turn.updated", "payload": {"id": "t", "status": "completed"}}})]), // no threadId
            chunk(&[json!({"kind": "event", "event": {"type": "provider-turn.updated", "threadId": "x"}})]),  // no payload
            chunk(&[turn_event("t", "completed", json!({"inputTokens": -5, "outputTokens": 1}))]),           // negative count
            chunk(&[turn_event("t", "completed", json!({"inputTokens": "many", "outputTokens": 1}))]),       // wrong type
            chunk(&[turn_event("t", "completed", json!({"inputTokens": 1.5, "outputTokens": 1}))]),          // not an integer
        ];
        for frame in &broken {
            let got = x.feed(frame, NOW);
            assert_eq!((got.facts.len(), got.failures), (0, 1), "{frame}");
        }
        // One bad item does not hide a good one in the same chunk.
        let mixed = x.feed(&chunk(&[turn_event("t", "completed", json!({"inputTokens": -1})), turn_event("good", "completed", complete())]), NOW);
        assert_eq!((mixed.facts.len(), mixed.failures, mixed.facts[0].turn_id.as_str()), (1, 1, "good"));
    }

    #[test]
    fn an_array_of_messages_and_extra_unknown_fields_are_fine() {
        let mut x = Extractor::default();
        let mut event = turn_event("a", "completed", complete());
        event["event"]["payload"]["somethingNew"] = json!({"deep": [1, 2, 3]});
        event["futureField"] = json!(true);
        let two = format!("[{},{}]", chunk(&[event]), chunk(&[turn_event("b", "failed", complete())]));
        let got = x.feed(&two, NOW);
        assert_eq!((got.facts.iter().map(|f| f.turn_id.as_str()).collect::<Vec<_>>(), got.failures), (vec!["a", "b"], 0));
    }

    #[test]
    fn a_replay_gives_the_same_fact_again_and_the_store_makes_it_one_row() {
        let mut x = Extractor::default();
        let frame = chunk(&[turn_event("same", "completed", complete())]);
        assert_eq!(x.feed(&frame, NOW).facts, x.feed(&frame, NOW + 99).facts, "the time comes from the event, so a replay is identical");
    }

    #[test]
    fn a_split_frame_is_joined_and_a_part_alone_gives_nothing() {
        let mut x = Extractor::default();
        let frame = chunk(&[turn_event("split", "completed", complete())]);
        let (a, rest) = frame.split_at(60);
        let (b, c) = rest.split_at(100);
        assert_eq!(x.feed(&format!("\u{1e}{a}"), NOW), Extracted::default());
        assert_eq!(x.feed(&format!("\u{1e}{b}"), NOW), Extracted::default());
        let got = x.feed(c, NOW);
        assert_eq!((got.facts.len(), got.failures, got.facts[0].turn_id.as_str()), (1, 0, "split"));
        // A plain frame after that is read on its own: the join state is clean.
        assert_eq!(x.feed(&frame, NOW).facts.len(), 1);
    }

    #[test]
    fn a_huge_frame_is_not_read_and_the_next_frame_still_is() {
        let mut x = Extractor::default();
        // Parts that add up to more than the cap: one failure, the rest of the parts are dropped, the last part ends it.
        let part = "x".repeat(MAX_FRAME / 2 + 1);
        assert_eq!(x.feed(&format!("\u{1e}{part}"), NOW).failures, 0);
        assert_eq!(x.feed(&format!("\u{1e}{part}"), NOW).failures, 1);
        assert_eq!(x.feed(&format!("\u{1e}{part}"), NOW).failures, 0, "one failure for one frame");
        assert_eq!(x.feed("tail provider-turn.updated", NOW), Extracted::default(), "the end of the dropped frame");
        let frame = chunk(&[turn_event("after", "completed", complete())]);
        assert_eq!(x.feed(&frame, NOW).facts.len(), 1);
        // A frame full of events is cut at the fact cap.
        let many: Vec<Value> = (0..MAX_FACTS_PER_FRAME + 10).map(|i| turn_event(&format!("t{i}"), "completed", complete())).collect();
        let got = x.feed(&chunk(&many), NOW);
        assert_eq!((got.facts.len(), got.failures), (MAX_FACTS_PER_FRAME, 1));
    }

    #[test]
    fn no_content_field_reaches_a_fact() {
        // A turn event that also holds text, a path and a tool argument somewhere inside. The fact has none of it.
        let mut event = turn_event("t", "completed", complete());
        event["event"]["payload"]["prompt"] = json!("SECRET PROMPT /Users/me/secret.txt");
        event["event"]["payload"]["toolArguments"] = json!({"path": "/etc/passwd"});
        let got = Extractor::default().feed(&chunk(&[event]), NOW);
        let shown = format!("{:?}", got.facts);
        assert!(!shown.contains("SECRET") && !shown.contains("/etc") && !shown.contains("/Users"), "{shown}");
    }
}
