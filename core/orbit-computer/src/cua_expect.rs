//! ADR-056: what Orbit checks after a `type_text` or a `set_value` that the driver left unverified. Pure compare, no I/O.
use crate::action::Action;
use crate::cua_args::WindowCtx;
use crate::driver::Effect;

/// What Orbit checks after a `type_text` or a `set_value` that the driver left unverified: the text of one element.
pub(crate) struct Expect {
    pub(crate) id: u32,
    pub(crate) before: String,
    pub(crate) text: String,
    /// `set_value` must leave exactly this text. `type_text` must leave a changed value that holds the typed text.
    pub(crate) exact: bool,
}

impl Expect {
    pub(crate) fn of(action: &Action, ctx: &WindowCtx) -> Option<Self> {
        let (id, text, exact) = match action {
            Action::Type { element, text } => (element.or(ctx.focused)?, text, false),
            Action::SetValue { element, value } => (*element, value, true),
            _ => return None,
        };
        Some(Self { id, before: ctx.values.get(&id).cloned().unwrap_or_default(), text: text.clone(), exact })
    }

    /// `after` is the value that the new snapshot shows for the element. `None` means the value is not readable.
    /// Only a match is `Confirmed`. An unchanged value is `SuspectedNoop`. Everything else stays `Unverifiable`.
    pub(crate) fn judge(&self, after: Option<&str>) -> Effect {
        let Some(after) = after.filter(|_| !self.text.is_empty()) else { return Effect::Unverifiable };
        let hit = if self.exact { after == self.text } else { after != self.before && after.contains(self.text.as_str()) };
        if hit {
            Effect::Confirmed
        } else if after == self.before {
            Effect::SuspectedNoop
        } else {
            Effect::Unverifiable
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_read_back_judges_only_a_match_as_confirmed() {
        let typed = Expect { id: 2, before: "ab".into(), text: "hi".into(), exact: false };
        assert_eq!(typed.judge(Some("abhi")), Effect::Confirmed);
        assert_eq!(typed.judge(Some("ab")), Effect::SuspectedNoop);
        assert_eq!(typed.judge(Some("xyz")), Effect::Unverifiable);
        assert_eq!(typed.judge(None), Effect::Unverifiable);
        let set = Expect { id: 2, before: String::new(), text: "v".into(), exact: true };
        assert_eq!(set.judge(Some("v")), Effect::Confirmed);
        assert_eq!(set.judge(Some("vv")), Effect::Unverifiable);
        let empty = Expect { id: 2, before: String::new(), text: String::new(), exact: true };
        assert_eq!(empty.judge(Some("")), Effect::Unverifiable, "nothing typed is no evidence");
    }
}
