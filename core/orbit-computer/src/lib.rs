//! Computer control, stage 1 (ADR-036): the pure core. Rust decides, a driver acts, the owner answers.
//!
//! This crate has no code that can post input to the Mac itself and no async runtime. The drivers are `FakeDriver`
//! (scripted), `DryRun` (records, posts nothing) and, since stage 5 (ADR-053), `CuaDriver`. `CuaDriver` sends input only through
//! the pinned external driver, only for the 8 allowed tools, only from a validated `Action`. A test fails if a forbidden input API
//! name appears in the sources.
pub mod action;
pub mod audit;
pub mod cua_allow;
pub mod cua_args;
pub mod cua_driver;
pub mod cua_env;
pub(crate) mod cua_expect;
#[cfg(unix)]
pub mod cua_install;
#[cfg(unix)]
pub mod cua_install_sys;
pub mod cua_launch;
pub(crate) mod cua_link;
pub mod cua_live;
pub mod cua_manifest;
pub(crate) mod cua_parse;
pub mod cua_probe;
pub mod cua_text;
pub mod cua_warm;
pub mod driver;
pub mod policy;
pub mod progress_guard;
pub mod reflex;
pub mod root_guard;
pub mod session;
pub mod sim;

#[cfg(test)]
mod tests_cycle;
#[cfg(test)]
mod tests_cua_install;
#[cfg(test)]
mod tests_batch;
#[cfg(test)]
mod tests_fresh;
#[cfg(test)]
mod tests_cua_live;
#[cfg(test)]
mod tests_cua_probe;
#[cfg(test)]
mod tests_policy;
#[cfg(test)]
mod tests_root_guard;
#[cfg(test)]
mod tests_session;
