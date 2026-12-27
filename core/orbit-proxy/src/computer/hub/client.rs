//! The one page (client) of the hub: register it and unregister it. A second `impl ComputerHub` block.
use super::*;

impl ComputerHub {
    /// Register the one page. A page that was there before is lost: its open cards are `NoAnswer` and a session halts.
    /// The first frame is the status.
    pub async fn register_client(&self) -> (u64, mpsc::Receiver<String>) {
        self.cancel_live(None); // the old page is lost: a live session ends
        let (tx, rx) = mpsc::channel(CLIENT_QUEUE);
        let (id, rows) = {
            let mut g = self.lock();
            let s = &mut *g;
            s.client = None; // the old page gets no frame
            let rows = lose_channel(s);
            s.next_client += 1;
            let id = s.next_client;
            self.0.client_id.store(id, Ordering::SeqCst);
            let _ = tx.try_send(
                json!({"type": "status", "status": status_value(s.last_enabled, s)}).to_string(),
            );
            if !rows.is_empty() {
                let _ =
                    tx.try_send(json!({"type": "halted", "reason": "channel_lost"}).to_string());
            }
            s.client = Some(Client { id, tx });
            (id, rows)
        };
        self.persist(rows).await;
        (id, rx)
    }

    /// The page is gone. A session halts. A different page that registered later is not touched.
    pub async fn unregister_client(&self, id: u64) {
        if self.0.client_id.load(Ordering::SeqCst) == id {
            self.cancel_live(None);
        }
        let rows = {
            let mut g = self.lock();
            let s = &mut *g;
            if s.client.as_ref().is_none_or(|c| c.id != id) {
                return;
            }
            s.client = None;
            self.0.client_id.store(0, Ordering::SeqCst);
            lose_channel(s)
        };
        self.persist(rows).await;
    }
}
