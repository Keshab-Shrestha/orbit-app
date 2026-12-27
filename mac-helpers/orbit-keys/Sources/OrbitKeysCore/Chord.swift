/// Chords: what the owner holds or taps to dictate or talk. Pure model, no AppKit, no Core Graphics.
/// Grammar v2 (ADR-041). Case-insensitive. The parser lives in `ChordParser.swift`.
///
///     chord  := hold | tap
///     hold   := token ('+' token){0,3}            1 to 4 tokens, no duplicate, any mix of modifiers and keys
///     tap    := token '*' N ('+hold')?            one token, N in 2...6
///     token  := modifier | key
///     modifier := ctrl|control opt|option|alt shift cmd|command fn, each with an optional left/right prefix (not fn)
///     key    := a-z 0-9 space return tab delete left right up down f1-f12
///               minus equals comma period slash semicolon quote backslash bracketleft bracketright grave
///
/// A hold is down while all its tokens are down, in any order, and ends when one is released.
/// A tap without `+hold` is a toggle. With `+hold` the Nth press is held (push-to-talk).
/// Canonical spelling (stable, idempotent): modifiers in the order ctrl, opt, shift, cmd, fn, then keys sorted by name.
/// Every string the helper sends uses it, and the web page rewrites every chord into it.
/// The shared fixture `Tests/chord-fixtures.json` is read by the Swift and the web tests.

public struct Chord: Hashable, Sendable {
    public static let maxHoldTokens = 4
    public static let tapCounts = 2...6

    /// Canonical order.
    public let tokens: [Token]
    /// 0 for a hold, else N (2...6).
    public let tapCount: Int
    public let holdAfterTap: Bool

    /// Sorts the tokens into canonical order. No validation: `Chord.parse` validates.
    public init(tokens: [Token], tapCount: Int = 0, holdAfterTap: Bool = false) {
        self.tokens = tokens.sorted { $0.sortKey < $1.sortKey }
        self.tapCount = tapCount
        self.holdAfterTap = holdAfterTap
    }

    public static func parse(_ text: String) -> Result<Chord, ChordError> { ChordParser.result(text) }

    public var isTap: Bool { tapCount >= 2 }
    /// Union of the modifier tokens.
    public var modifiers: Modifiers { tokens.reduce(into: []) { if let m = $1.modifier { $0.insert(m) } } }
    public var keyCodes: [UInt16] { tokens.compactMap(\.keyCode) }
    /// First key, or nil for a modifier-only chord.
    public var keyCode: UInt16? { keyCodes.first }
    public var isModifierOnly: Bool { keyCodes.isEmpty }
    public var usesFunction: Bool { modifiers.contains(.function) }
    /// A hold with at least one key: no arm delay, other keys do not cancel it.
    public var isKeyedHold: Bool { !isTap && !isModifierOnly }

    /// Required side per modifier. A modifier that is not here accepts either side.
    public func side(of modifier: Modifiers) -> Side {
        tokens.first { $0.modifier == modifier }?.side ?? .any
    }

    /// True when a key of the chord also types text and no modifier turns it into a shortcut
    /// (`space+k`, `f5` does not). The page shows a warning: the keys also type.
    public var typesText: Bool {
        !tokens.contains(where: \.isModifier) && keyCodes.contains(where: KeyCodes.typesText)
    }

    /// The chord in canonical order (`rightOpt+rightCmd`, `fn+space`, `opt*3+hold`).
    public var canonicalString: String {
        let body = tokens.map(\.name).joined(separator: "+")
        return isTap ? "\(body)*\(tapCount)" + (holdAfterTap ? "+hold" : "") : body
    }
}

public enum ChordError: Error, Equatable, Sendable {
    case empty
    case unknownToken(String)
    case duplicateModifier
    case duplicateToken
    case tooManyTokens
    case reservedKey
    /// A key the grammar refuses (capslock).
    case unsupportedKey
    /// A side prefix on fn.
    case badSide(String)
    /// `opt*1`, `opt*7`, `opt*x`.
    case badTapCount
    /// A tap with a second token (`opt*3+shift`).
    case tapNeedsOneToken

    /// Stable code for the protocol and the fixtures. Never carries the user's input.
    /// Extend, never rename. `chord_two_keys` and `chord_key_needs_modifier` are retired (ADR-041).
    public var code: String {
        switch self {
        case .empty: "chord_empty"
        case .unknownToken: "chord_unknown_token"
        case .duplicateModifier: "chord_duplicate_modifier"
        case .duplicateToken: "chord_duplicate_token"
        case .tooManyTokens: "chord_too_many_tokens"
        case .reservedKey: "chord_reserved_key"
        case .unsupportedKey: "chord_unsupported_key"
        case .badSide: "chord_bad_side"
        case .badTapCount: "chord_bad_tap_count"
        case .tapNeedsOneToken: "chord_tap_one_token"
        }
    }
}
