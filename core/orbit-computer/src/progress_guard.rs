//! ADR-063: the repeating-cycle guard. A model may loop through 2 to 4 inputs (click A, click B, click A, click B, ...) and
//! change nothing. `REPEAT_STOP` only sees the same refusal or the same no-effect result twice in a row. This pure guard sees
//! the longer cycle.
//!
//! It keeps the last 24 input steps as content-free fingerprints: numbers only, no text. A cycle is a block of `L` steps
//! (L = 2, 3 or 4) that repeats 3 times in a row, where each repeat gives the same fingerprint and the same window-state hash.
//! If the window state changes between repeats, there is no cycle. A step with no fresh window state never counts.
//! Looks never enter the window. A look only ends a stop that is already in force.
use crate::driver::WindowSnapshot;
use std::collections::VecDeque;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

/// Steps kept.
pub const WINDOW_STEPS: usize = 24;
pub const MIN_CYCLE: usize = 2;
pub const MAX_CYCLE: usize = 4;
/// A cycle must run this many times.
pub const REPEATS: usize = 3;
/// The third refused input after a detection ends the session (the model repeated the cycle 2 more times).
pub const ENDING_STRIKE: u32 = 3;
pub const CYCLE_TEXT: &str = "You are repeating the same steps without progress. Look at the window, change your approach, or stop.";

/// One input step. A hash of the action words, and a hash of the window state after the step. Numbers only: it is `Copy`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fingerprint {
    action: u64,
    state: Option<u64>,
}

fn hash_of(parts: impl FnOnce(&mut DefaultHasher)) -> u64 {
    let mut h = DefaultHasher::new(); // fixed keys: same input, same hash. Not a MAC.
    parts(&mut h);
    h.finish()
}

impl Fingerprint {
    /// `kind` and `effect` are fixed words. `label` is only hashed and never stored.
    pub fn new(kind: &str, element: Option<u32>, label: Option<&str>, window_id: Option<u32>, effect: &str, state: Option<u64>) -> Self {
        Self { action: hash_of(|h| (kind, element, label, window_id, effect).hash(h)), state }
    }
}

/// A hash of what the window shows now. Window id, title, elements, focus and text rows go into the hash. None is kept.
pub fn state_hash(s: &WindowSnapshot) -> u64 {
    hash_of(|h| {
        (s.window_id, &s.title, s.focused).hash(h);
        for e in &s.elements {
            (e.id, &e.role, &e.label).hash(h);
        }
        for t in &s.texts {
            (&t.label, &t.value).hash(h);
        }
    })
}

#[derive(Debug, Default, Clone)]
pub struct ProgressGuard {
    steps: VecDeque<Fingerprint>,
    tripped: bool,
    strikes: u32,
}

impl ProgressGuard {
    /// An input step ran. Keep it, then test for a cycle.
    pub fn record(&mut self, fp: Fingerprint) {
        self.steps.push_back(fp);
        while self.steps.len() > WINDOW_STEPS {
            self.steps.pop_front();
        }
        if !self.tripped && self.cycle().is_some() {
            self.tripped = true;
        }
    }

    /// While true, the next input is refused with `CYCLE_STOP`.
    pub fn is_tripped(&self) -> bool {
        self.tripped
    }

    /// A refused input while tripped. True from the third one on: the session must end.
    pub fn strike(&mut self) -> bool {
        self.strikes += 1;
        self.strikes >= ENDING_STRIKE
    }

    /// A look ended the stop. The old steps go, so a new cycle needs 3 new repeats. A look when no stop is in force changes nothing.
    pub fn acknowledge_look(&mut self) {
        if self.tripped {
            self.tripped = false;
            self.steps.clear();
        }
    }

    /// The length of the cycle at the end of the window, if any.
    pub fn cycle(&self) -> Option<usize> {
        (MIN_CYCLE..=MAX_CYCLE).find(|&len| self.repeats_at_end(len))
    }

    fn repeats_at_end(&self, len: usize) -> bool {
        let need = len * REPEATS;
        if self.steps.len() < need {
            return false;
        }
        let tail: Vec<&Fingerprint> = self.steps.iter().skip(self.steps.len() - need).collect();
        let periodic = |p: usize, n: usize| (p..n).all(|i| tail[i] == tail[i - p]);
        // Every step needs a fresh state hash. A block that is itself a shorter cycle is that shorter cycle, not this one.
        tail.iter().all(|f| f.state.is_some())
            && periodic(len, need)
            && !(1..len).any(|p| len.is_multiple_of(p) && periodic(p, len))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(element: u32, state: u64) -> Fingerprint {
        Fingerprint::new("click", Some(element), Some("Button"), Some(1), "confirmed", Some(state))
    }

    /// Feed `block` (element, state) `times` times.
    fn feed(g: &mut ProgressGuard, block: &[(u32, u64)], times: usize) {
        for _ in 0..times {
            for &(e, s) in block {
                g.record(step(e, s));
            }
        }
    }

    #[test]
    fn cycle_of_2_3_and_4_fires_after_three_repeats() {
        for len in 2..=4u32 {
            let block: Vec<(u32, u64)> = (0..len).map(|i| (i + 1, u64::from(i))).collect();
            let mut g = ProgressGuard::default();
            feed(&mut g, &block, 2);
            assert!(!g.is_tripped(), "2 repeats of {len} do not fire");
            feed(&mut g, &block, 1);
            assert!(g.is_tripped(), "3 repeats of {len} fire");
            assert_eq!(g.cycle(), Some(len as usize));
        }
    }

    #[test]
    fn fewer_than_three_repeats_never_fire() {
        let mut g = ProgressGuard::default();
        feed(&mut g, &[(1, 0), (2, 1)], 2);
        feed(&mut g, &[(3, 5)], 1);
        assert!(!g.is_tripped());
    }

    #[test]
    fn a_changing_window_state_is_progress() {
        let mut g = ProgressGuard::default();
        for page in 0..10 {
            g.record(step(7, page)); // ten clicks on Next that change the page
            g.record(step(8, page));
        }
        assert!(!g.is_tripped());
    }

    #[test]
    fn same_state_at_the_same_place_in_each_repeat_is_a_cycle_but_a_changed_state_in_one_repeat_is_not() {
        let mut g = ProgressGuard::default();
        feed(&mut g, &[(1, 10), (2, 11)], 2);
        feed(&mut g, &[(1, 10), (2, 99)], 1); // the last repeat ends in a new state
        assert!(!g.is_tripped());
    }

    #[test]
    fn no_fresh_state_never_fires() {
        let mut g = ProgressGuard::default();
        for _ in 0..6 {
            g.record(Fingerprint::new("click", Some(1), None, Some(1), "confirmed", None));
            g.record(Fingerprint::new("click", Some(2), None, Some(1), "confirmed", None));
        }
        assert!(!g.is_tripped());
    }

    #[test]
    fn one_action_repeated_is_not_a_cycle_here() {
        let mut g = ProgressGuard::default();
        feed(&mut g, &[(1, 0)], 12);
        assert!(!g.is_tripped(), "the same-result guard owns the length 1 case");
    }

    #[test]
    fn a_look_changes_nothing_until_a_stop_is_in_force() {
        let mut g = ProgressGuard::default();
        feed(&mut g, &[(1, 0), (2, 1)], 2);
        g.acknowledge_look();
        g.record(step(1, 0));
        g.record(step(2, 1));
        assert!(g.is_tripped(), "a look between steps does not hide the cycle");
    }

    #[test]
    fn a_look_ends_a_stop_and_clears_the_steps() {
        let mut g = ProgressGuard::default();
        feed(&mut g, &[(1, 0), (2, 1)], 3);
        assert!(g.is_tripped());
        g.acknowledge_look();
        assert!(!g.is_tripped());
        feed(&mut g, &[(1, 0), (2, 1)], 2);
        assert!(!g.is_tripped(), "a new cycle needs 3 new repeats");
        feed(&mut g, &[(1, 0), (2, 1)], 1);
        assert!(g.is_tripped());
    }

    #[test]
    fn the_window_slides_and_old_steps_fall_out() {
        let mut g = ProgressGuard::default();
        feed(&mut g, &[(1, 0), (2, 1)], 2);
        for i in 0..30u32 {
            g.record(step(100 + i, u64::from(i))); // 30 different steps push the old ones out
        }
        assert_eq!(g.steps.len(), WINDOW_STEPS);
        feed(&mut g, &[(1, 0), (2, 1)], 1);
        assert!(!g.is_tripped(), "2 old repeats are gone, so 1 new repeat is not a cycle");
    }

    #[test]
    fn the_third_refusal_ends_the_session() {
        let mut g = ProgressGuard::default();
        assert!(!g.strike());
        assert!(!g.strike());
        assert!(g.strike());
    }

    #[test]
    fn a_fingerprint_holds_no_text() {
        fn is_copy<T: Copy>() {}
        is_copy::<Fingerprint>(); // a String field would not be Copy
        assert_eq!(std::mem::size_of::<Fingerprint>(), 24);
        let a = Fingerprint::new("type", Some(1), Some("Search"), Some(1), "confirmed", Some(5));
        assert!(!format!("{a:?}").contains("Search"));
    }
}
