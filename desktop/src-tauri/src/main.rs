//! Orbit native desktop entry point.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

#[cfg(any(not(target_os = "macos"), feature = "portable-shell"))]
mod http_smoke;
#[cfg(any(not(target_os = "macos"), feature = "portable-shell"))]
mod portable;

#[cfg(any(not(target_os = "macos"), feature = "portable-shell"))]
fn main() -> std::process::ExitCode {
    portable::main()
}

#[cfg(all(target_os = "macos", not(feature = "portable-shell")))]
fn main() -> std::process::ExitCode {
    orbit_desktop::main()
}

// Retain the compatibility marker even in stripped distribution builds.
#[used]
#[unsafe(link_section = "__TEXT,__orbit_abi")]
#[cfg(target_os = "macos")]
static STORAGE_ABI: [u8; 64] = *include_bytes!(concat!(env!("OUT_DIR"), "/orbit-abi"));
