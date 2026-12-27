//! Computer control, stages 2–3 (ADR-037, ADR-046): Rust policy, native read-only helper and host approvals.
//!
//! - [`hub::ComputerHub`] owns the session (from `orbit-computer`) and a dry-run or cached read-only driver. Nothing here posts input to the Mac by itself. The live backend (ADR-053, [`gates`], `hub/live.rs`) runs only when every gate holds and sends input only to the fixture, through the pinned driver.
//! - [`socket`] is how the sidecar reaches the hub: a private Unix socket and a launch token.
//! - [`web`] is the Orbit window's channel. It observes cards and accepts halt only. The native host answers cards in-process.
//! - The REST routes are in `api/computer.rs`.
pub mod demo;
pub mod gates;
pub mod hub;
pub mod screen;
#[cfg(unix)]
pub mod socket;
pub mod web;

pub use gates::{Backend, LiveGates};
pub use hub::{CARD_TIMEOUT, ComputerHub, DriverFactory, HubError, LiveSpec};
#[cfg(unix)]
pub use socket::ComputerSocket;
#[cfg(not(unix))]
pub enum ComputerSocket {}
pub use web::COMPUTER_PATH;
