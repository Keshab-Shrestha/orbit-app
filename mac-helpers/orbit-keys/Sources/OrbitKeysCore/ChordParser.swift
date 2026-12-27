/// Text -> `Chord` (grammar v2, ADR-041). See `Chord.swift` for the grammar.
public enum ChordParser {
    private static let modifierNames: [String: Modifiers] = [
        "ctrl": .control, "control": .control, "opt": .option, "option": .option, "alt": .option,
        "shift": .shift, "cmd": .command, "command": .command, "fn": .function,
    ]

    public static func parse(_ text: String) throws -> Chord { try result(text).get() }

    public static func result(_ text: String) -> Result<Chord, ChordError> {
        Result { try parseThrowing(text) }.mapError { $0 as? ChordError ?? .empty }
    }

    private static func parseThrowing(_ text: String) throws -> Chord {
        let parts = text.split(separator: "+", omittingEmptySubsequences: true).map { clean(String($0)) }.filter { !$0.isEmpty }
        if parts.isEmpty { throw ChordError.empty }
        if parts.contains(where: { $0.contains("*") }) { return try parseTap(parts) }
        var tokens: [Token] = []
        for part in parts {
            let token = try parseToken(part)
            if tokens.contains(where: { $0.modifier == token.modifier && $0.keyCode == token.keyCode }) {
                throw token.isModifier ? ChordError.duplicateModifier : ChordError.duplicateToken
            }
            tokens.append(token)
        }
        if tokens.count > Chord.maxHoldTokens { throw ChordError.tooManyTokens }
        return Chord(tokens: tokens)
    }

    /// `opt*3` or `opt*3+hold`. Anything else with a `*` has more than one token.
    private static func parseTap(_ parts: [String]) throws -> Chord {
        let hold = parts.count == 2 && parts[1] == "hold"
        guard parts.count == 1 || hold, parts[0].contains("*") else { throw ChordError.tapNeedsOneToken }
        let pieces = parts[0].split(separator: "*", omittingEmptySubsequences: false).map(String.init)
        guard pieces.count == 2 else { throw ChordError.badTapCount }
        let token = try parseToken(pieces[0])
        // N is one digit, 2 to 6: no sign, no leading zero, no space.
        guard pieces[1].count == 1, let n = Int(pieces[1]), Chord.tapCounts.contains(n) else { throw ChordError.badTapCount }
        return Chord(tokens: [token], tapCount: n, holdAfterTap: hold)
    }

    /// Lower case, without spaces, `-` and `_` (so ` Right-Option ` is `rightoption`). A `*` keeps what follows as typed.
    private static func clean(_ part: String) -> String {
        let lower = part.lowercased()
        guard let star = lower.firstIndex(of: "*") else { return lower.filter { $0 != " " && $0 != "-" && $0 != "_" } }
        let head = lower[..<star].filter { $0 != " " && $0 != "-" && $0 != "_" }
        return head + String(lower[star...]).filter { $0 != " " }
    }

    private static func parseToken(_ token: String) throws -> Token {
        var name = token
        var side = Side.any
        if name.hasPrefix("left") && modifierNames[String(name.dropFirst(4))] != nil {
            side = .left; name = String(name.dropFirst(4))
        } else if name.hasPrefix("right") && modifierNames[String(name.dropFirst(5))] != nil {
            side = .right; name = String(name.dropFirst(5))
        }
        if let modifier = modifierNames[name] {
            if side != .any && modifier == .function { throw ChordError.badSide(token) }
            return .modifier(modifier, side)
        }
        if let code = KeyCodes.named[name], let key = Token.key(code) { return key }
        if name == "esc" || name == "escape" { throw ChordError.reservedKey }
        if name == "capslock" { throw ChordError.unsupportedKey }
        throw ChordError.unknownToken(token)
    }
}
