//! ADR-059: the control switch or `liveInput` turned off ends a live session. This is not a Halt: no chat is marked.
use super::{ComputerHub, Backend, halt_locked};
use orbit_computer::policy::Phase;

impl ComputerHub {
    pub(super) async fn end_live_by_switch(&self) {
        if !matches!(self.lock().backend, Backend::Live) {
            return;
        }
        self.cancel_live(None);
        let row = {
            let mut s = self.lock();
            if s.backend != Backend::Live || !matches!(s.session.phase(), Phase::Active | Phase::AwaitingStart) {
                return;
            }
            s.approvals.begin_session(None); // no chat is marked halted
            halt_locked(&mut s, "switch_off")
        };
        self.persist(row.into_iter().collect()).await;
    }
}
