/// Which physical keys are down, from the event stream only. Fn comes from `flagsChanged` events alone:
/// macOS sets the Fn bit on arrow and F key events by itself, so the key events never tell us about Fn (ADR-041).
struct KeyState: Sendable {
    /// A modifier key went down or up.
    struct Change: Equatable, Sendable {
        let modifier: Modifiers
        let side: Side
        let down: Bool
    }

    /// Physical modifier keys held (left and right are separate codes).
    var modifierKeys: Set<UInt16> = []
    /// Non-modifier keys held.
    var keys: Set<UInt16> = []

    mutating func clear() { modifierKeys = []; keys = [] }

    /// Applies a `flagsChanged` event. nil when the key is not a modifier key.
    mutating func apply(keyCode: UInt16, modifiers new: Modifiers) -> Change? {
        defer {
            modifierKeys = modifierKeys.filter { key in KeyCodes.modifierKeys[key].map { new.contains($0.0) } ?? false }
        }
        guard let (modifier, side) = KeyCodes.modifierKeys[keyCode] else { return nil }
        if !new.contains(modifier) {
            let wasDown = modifierKeys.contains { KeyCodes.modifierKeys[$0]?.0 == modifier }
            return wasDown ? Change(modifier: modifier, side: side, down: false) : nil
        }
        if modifierKeys.contains(keyCode) {
            modifierKeys.remove(keyCode) // one side let go while the other is still down
            return Change(modifier: modifier, side: side, down: false)
        }
        modifierKeys.insert(keyCode)
        return Change(modifier: modifier, side: side, down: true)
    }

    /// A key event proves which modifiers are down, except Fn. Forget any other modifier that the event says is up.
    mutating func dropStale(flags: Modifiers) {
        modifierKeys = modifierKeys.filter { key in
            guard let (modifier, _) = KeyCodes.modifierKeys[key] else { return false }
            return modifier == .function || flags.contains(modifier)
        }
    }

    /// The modifier families that are down.
    var modifiers: Modifiers {
        modifierKeys.reduce(into: []) { if let m = KeyCodes.modifierKeys[$1]?.0 { $0.insert(m) } }
    }

    /// Every sided modifier of `chord` is held on the required side, and not on the other.
    func sidesMatch(_ chord: Chord) -> Bool {
        for token in chord.tokens {
            guard case .modifier(let modifier, let side) = token.kind, side != .any else { continue }
            let held = modifierKeys.compactMap { KeyCodes.modifierKeys[$0] }.filter { $0.0 == modifier }.map(\.1)
            if !held.contains(side) || held.contains(side == .left ? .right : .left) { return false }
        }
        return true
    }
}
