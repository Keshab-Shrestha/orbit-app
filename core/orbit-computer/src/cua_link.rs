//! ADR-060: where a `CuaDriver` sends its calls: one owned client (it ends with the driver) or the shared warm pool.
use crate::cua_args::ToolCall;
use crate::cua_live::{LiveClient, Reply};
use crate::cua_warm::WarmPool;
use crate::driver::{Cancel, DriverError};

/// The driver child. `Owned` is one client that ends with the driver. `Pool` is the shared warm child (ADR-060).
pub(crate) enum Link {
    Owned(LiveClient),
    Pool(WarmPool),
}

impl Link {
    pub(crate) fn call(&mut self, call: &ToolCall, cancel: &Cancel, pin: Option<u64>) -> Result<Reply, DriverError> {
        match self {
            Self::Owned(c) => c.call(call, cancel),
            Self::Pool(p) => p.call_pinned(call, cancel, pin),
        }
    }

    pub(crate) fn kill(&mut self) {
        match self {
            Self::Owned(c) => c.kill(),
            Self::Pool(p) => p.kill(),
        }
    }

    pub(crate) fn is_alive(&self) -> bool {
        match self {
            Self::Owned(c) => c.is_alive(),
            Self::Pool(p) => p.is_running(),
        }
    }

    /// Counts each start and stop of a pooled child. An owned client never changes.
    pub(crate) fn epoch(&self) -> u64 {
        match self {
            Self::Owned(_) => 0,
            Self::Pool(p) => p.epoch(),
        }
    }
}
