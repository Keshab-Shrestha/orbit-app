/// How two chords relate when the person uses them (ADR-041). Side-aware: a sideless modifier matches either side.
public enum ChordConflict: String, Equatable, Sendable {
    /// Using one uses the other. The helper and the page refuse the pair.
    case same
    /// Holding the bigger chord also holds the smaller one (hold sets), or a shorter tap on the same token comes first. Warn.
    case shadowed
    /// A tap and a hold use the same token. Warn.
    case overlap
    case none
}

extension Chord {
    /// Symmetric. A modifier-only hold and a hold with a key do not conflict: another key cancels the modifier-only hold.
    public func conflicts(with other: Chord) -> ChordConflict {
        switch (isTap, other.isTap) {
        case (true, true):
            guard let a = tokens.first, let b = other.tokens.first, a.matches(b) else { return .none }
            return tapCount == other.tapCount ? .same : .shadowed
        case (false, false):
            guard isModifierOnly == other.isModifierOnly else { return .none }
            let inside = covers(other.tokens, tokens)
            let outside = covers(tokens, other.tokens)
            if inside && outside && tokens.count == other.tokens.count { return .same }
            return inside || outside ? .shadowed : .none
        case (true, false):
            return other.tokens.contains { tokens[0].matches($0) } ? .overlap : .none
        case (false, true):
            return other.conflicts(with: self)
        }
    }

    /// Every token of `small` matches a token of `big`.
    private func covers(_ big: [Token], _ small: [Token]) -> Bool {
        small.allSatisfy { s in big.contains { $0.matches(s) } }
    }
}
