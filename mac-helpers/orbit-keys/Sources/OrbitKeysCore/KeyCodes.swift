/// macOS virtual key codes and the names the chord grammar uses for them (ADR-039, ADR-041).
public enum KeyCodes {
    public static let escape: UInt16 = 53
    /// Modifier key codes: (modifier, side). `fn` has no side.
    static let modifierKeys: [UInt16: (Modifiers, Side)] = [
        55: (.command, .left), 54: (.command, .right),
        56: (.shift, .left), 60: (.shift, .right),
        58: (.option, .left), 61: (.option, .right),
        59: (.control, .left), 62: (.control, .right),
        63: (.function, .any), 179: (.function, .any),
    ]
    /// Name of a key code in the chord grammar (`space`, `f5`), or nil.
    public static func name(of code: UInt16) -> String? { names[code] }
    /// True when a key can type text (letters, digits, space, punctuation, return, tab, delete). F keys and arrows cannot.
    public static func typesText(_ code: UInt16) -> Bool { code != escape && names[code].map { !nonText.contains($0) } ?? false }

    private static let nonText: Set<String> = ["left", "right", "up", "down",
                                              "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12"]

    static let named: [String: UInt16] = {
        var m: [String: UInt16] = [
            "a": 0, "b": 11, "c": 8, "d": 2, "e": 14, "f": 3, "g": 5, "h": 4, "i": 34, "j": 38, "k": 40, "l": 37, "m": 46,
            "n": 45, "o": 31, "p": 35, "q": 12, "r": 15, "s": 1, "t": 17, "u": 32, "v": 9, "w": 13, "x": 7, "y": 16, "z": 6,
            "0": 29, "1": 18, "2": 19, "3": 20, "4": 21, "5": 23, "6": 22, "7": 26, "8": 28, "9": 25,
            "space": 49, "return": 36, "tab": 48, "delete": 51, "left": 123, "right": 124, "down": 125, "up": 126,
            "minus": 27, "equals": 24, "comma": 43, "period": 47, "slash": 44, "semicolon": 41, "quote": 39,
            "backslash": 42, "bracketleft": 33, "bracketright": 30, "grave": 50,
        ]
        let f: [(String, UInt16)] = [("f1", 122), ("f2", 120), ("f3", 99), ("f4", 118), ("f5", 96), ("f6", 97), ("f7", 98),
                                     ("f8", 100), ("f9", 101), ("f10", 109), ("f11", 103), ("f12", 111)]
        for (k, v) in f { m[k] = v }
        return m
    }()
    private static let names: [UInt16: String] = Dictionary(uniqueKeysWithValues: named.map { ($1, $0) })
}
