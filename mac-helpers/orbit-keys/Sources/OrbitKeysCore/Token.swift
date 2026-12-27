/// One part of a chord: a modifier (with an optional side) or a key. Pure value, no Core Graphics.

public struct Modifiers: OptionSet, Hashable, Sendable {
    public let rawValue: UInt8
    public init(rawValue: UInt8) { self.rawValue = rawValue }
    public static let control = Modifiers(rawValue: 1 << 0)
    public static let option = Modifiers(rawValue: 1 << 1)
    public static let shift = Modifiers(rawValue: 1 << 2)
    public static let command = Modifiers(rawValue: 1 << 3)
    public static let function = Modifiers(rawValue: 1 << 4)
}

public enum Side: Hashable, Sendable { case any, left, right }

public struct Token: Hashable, Sendable {
    public enum Kind: Hashable, Sendable { case modifier(Modifiers, Side), key(UInt16) }
    public let kind: Kind

    /// Canonical modifier order (ADR-039): ctrl, opt, shift, cmd, fn.
    static let modifierOrder: [(Modifiers, String)] = [
        (.control, "Ctrl"), (.option, "Opt"), (.shift, "Shift"), (.command, "Cmd"), (.function, "Fn"),
    ]

    /// `fn` never has a side.
    public static func modifier(_ modifier: Modifiers, _ side: Side = .any) -> Token {
        Token(kind: .modifier(modifier, modifier == .function ? .any : side))
    }

    /// nil when the grammar has no name for the key.
    public static func key(_ code: UInt16) -> Token? { KeyCodes.name(of: code) == nil ? nil : Token(kind: .key(code)) }

    /// The token a physical key press stands for (a modifier key keeps its side), or nil.
    public static func physical(_ code: UInt16) -> Token? {
        if let (modifier, side) = KeyCodes.modifierKeys[code] { return .modifier(modifier, side) }
        return key(code)
    }

    public var isModifier: Bool { if case .modifier = kind { true } else { false } }
    public var modifier: Modifiers? { if case .modifier(let m, _) = kind { m } else { nil } }
    public var side: Side { if case .modifier(_, let s) = kind { s } else { .any } }
    public var keyCode: UInt16? { if case .key(let c) = kind { c } else { nil } }

    /// Canonical spelling: `ctrl`, `rightOpt`, `fn`, `space`.
    public var name: String {
        switch kind {
        case .key(let code): return KeyCodes.name(of: code) ?? "?"
        case .modifier(let m, let side):
            let base = Self.modifierOrder.first { $0.0 == m }?.1 ?? "?"
            switch side {
            case .any: return base.lowercased()
            case .left: return "left" + base
            case .right: return "right" + base
            }
        }
    }

    /// Canonical position: modifiers by family order, then keys by name.
    var sortKey: (Int, String) {
        switch kind {
        case .modifier(let m, _): return (Self.modifierOrder.firstIndex { $0.0 == m } ?? 9, "")
        case .key: return (100, name)
        }
    }

    /// Same family, or the same key. A sideless modifier matches either side.
    func matches(_ other: Token) -> Bool {
        switch (kind, other.kind) {
        case (.key(let a), .key(let b)): return a == b
        case (.modifier(let m1, let s1), .modifier(let m2, let s2)): return m1 == m2 && (s1 == .any || s2 == .any || s1 == s2)
        default: return false
        }
    }
}
