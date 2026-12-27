//! Hook point: Rust can claim an Effect RPC request before it reaches the sidecar.
//!
//! M0 ships an empty registry. A frame that no handler claims is forwarded as the
//! original bytes. It is never re-serialised.
use serde::Deserialize;
use serde_json::{Value, json};

/// A parsed Effect RPC request frame: `{"_tag":"Request","id","tag","payload","headers"}`.
#[derive(Debug, Deserialize)]
pub struct RpcRequest {
    #[serde(rename = "_tag")]
    frame_tag: String,
    pub id: Value,
    pub tag: String,
    #[serde(default)]
    pub payload: Value,
}

/// Answers some RPC tags from Rust.
// ponytail: sync and unary only. Make it async or streaming when the first real handler needs it.
pub trait LocalHandler: Send + Sync {
    /// Return `Some(exit)` to claim the call; `exit` is the Effect `Exit` JSON
    /// (use [`exit_success`]). Return `None` to pass the call on to the sidecar.
    fn claim(&self, request: &RpcRequest) -> Option<Value>;
}

pub type Handlers = Vec<Box<dyn LocalHandler>>;

pub fn exit_success(value: Value) -> Value {
    json!({"_tag": "Success", "value": value})
}

/// If a handler claims this text frame, return the reply frame to send to the client.
/// Cheap rejects come first, so most frames are not parsed at all.
/// A frame that is a JSON array (batch) is never claimed.
pub fn try_claim(handlers: &Handlers, text: &str) -> Option<String> {
    if handlers.is_empty() || !text.starts_with('{') || !text.contains("\"Request\"") {
        return None;
    }
    let request: RpcRequest = serde_json::from_str(text).ok()?;
    if request.frame_tag != "Request" {
        return None;
    }
    let exit = handlers.iter().find_map(|h| h.claim(&request))?;
    Some(json!({"_tag": "Exit", "requestId": request.id, "exit": exit}).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Claims(&'static str);
    impl LocalHandler for Claims {
        fn claim(&self, r: &RpcRequest) -> Option<Value> {
            (r.tag == self.0).then(|| exit_success(json!({"from": "rust"})))
        }
    }

    #[test]
    fn claims_only_its_tag_and_echoes_the_id() {
        let hs: Handlers = vec![Box::new(Claims("demo.ping"))];
        let req = r#"{"_tag":"Request","id":"7","tag":"demo.ping","payload":{},"headers":[]}"#;
        let reply: Value = serde_json::from_str(&try_claim(&hs, req).unwrap()).unwrap();
        assert_eq!(reply["requestId"], "7");
        assert_eq!(reply["exit"]["_tag"], "Success");
        let other = r#"{"_tag":"Request","id":"8","tag":"server.getConfig","payload":{},"headers":[]}"#;
        assert!(try_claim(&hs, other).is_none());
        assert!(try_claim(&hs, r#"{"_tag":"Ping"}"#).is_none());
        assert!(try_claim(&hs, &format!("[{req}]")).is_none());
        assert!(try_claim(&Vec::new(), req).is_none());
    }
}
