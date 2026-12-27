use crate::{
    api::ApiState,
    computer::ComputerHub,
    enter::Enter,
    handler::Handlers,
    native::{NativeHub, SessionCache},
    upstream::Upstream,
    usage::UsageObserver,
};
use axum::body::Body;
use http_body_util::Limited;
use hyper_util::{client::legacy::Client, client::legacy::connect::HttpConnector, rt::TokioExecutor};
use std::sync::Arc;

pub type HttpClient = Client<HttpConnector, Limited<Body>>;

/// Shared by every request. Cheap to clone.
#[derive(Clone)]
pub struct ProxyState {
    pub(crate) phone: Option<crate::phone::Phone>,
    pub upstream: Upstream,
    pub client: HttpClient,
    pub handlers: Arc<Handlers>,
    /// Set in embedded mode only: the automatic sign-in route.
    pub enter: Option<Arc<Enter>>,
    /// The bridge to the native key helper (`/__orbit/native`).
    pub native: NativeHub,
    /// The Orbit data routes (`/orbit/api`). Without a store they answer 503.
    pub api: ApiState,
    /// Counts token use from the frames that the relay forwards (ADR-030). `None` until [`ProxyState::with_usage`].
    pub usage: Option<UsageObserver>,
    /// Computer control (ADR-037): the session, the approval cards and the dry-run backend.
    pub computer: ComputerHub,
    /// Short-TTL positive cache for `/api/auth/session` so burst `/orbit/api/*` reads do not re-hit the sidecar N times.
    pub sessions: SessionCache,
    /// Notifies long-lived connections (WebSocket bridges) when the HTTP server starts shutting down.
    pub shutdown: Option<tokio::sync::watch::Receiver<bool>>,
    /// The git block of Home, stale-while-revalidate (`api/git_cache.rs`).
    pub git_cache: crate::api::git_cache::GitCache,
}

impl ProxyState {
    /// M0 passes an empty `handlers` list.
    pub fn new(upstream: Upstream, handlers: Handlers) -> Self {
        let client = Client::builder(TokioExecutor::new()).build_http();
        Self {
            upstream,
            client,
            handlers: Arc::new(handlers),
            phone: None,
            enter: None,
            native: NativeHub::new(),
            api: ApiState::unavailable(),
            usage: None,
            computer: ComputerHub::new(),
            sessions: SessionCache::new(),
            shutdown: None,
            git_cache: Default::default(),
        }
    }
}

impl ProxyState {
    pub fn with_api(mut self, api: ApiState) -> Self {
        self.api = api;
        self.computer.set_skill_home(self.api.home.clone());
        if let Some(store) = self.api.store() {
            self.computer.attach_store(store.clone());
        }
        self
    }

    /// Use a hub that the caller made (the socket needs it before the state exists). The hub gets the store of the API.
    pub fn with_computer(mut self, computer: ComputerHub) -> Self {
        if let Some(store) = self.api.store() {
            computer.attach_store(store.clone());
        }
        computer.set_skill_home(self.api.home.clone());
        self.computer = computer;
        self
    }

    /// Start the usage observer into the open store. Needs a tokio runtime. Without a store it does nothing: nothing to
    /// write to means nothing is counted, and the dashboard says "not connected yet".
    pub fn with_usage(mut self) -> Self {
        self.usage = self.api.store().cloned().map(UsageObserver::start);
        self
    }

    /// Use an observer that the caller built (see [`UsageObserver::start_with`]). For tests.
    pub fn with_observer(mut self, observer: UsageObserver) -> Self {
        self.usage = Some(observer);
        self
    }

    pub fn with_enter(mut self, enter: Arc<Enter>) -> Self {
        self.enter = Some(enter);
        self
    }
}
