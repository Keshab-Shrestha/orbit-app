//! Orbit counts its own usage (M2, ADR-030). The proxy sits in the middle of the sidecar WebSocket. It already relays
//! every frame. The observer takes a look at the frames that come from the sidecar and keeps only token counts.
//!
//! - [`extract`] finds the counts in a frame. A pure module with its own tests.
//! - [`observer`] moves frames to the extractor and facts to the store, off the forwarding path.
//!
//! The one rule above all: the observer never alters, delays, drops or reorders a frame. See `observer.rs`.
pub mod extract;
pub mod observer;

pub use observer::{ConnObserver, Prune, Sink, UsageObserver, UsageStatus};
