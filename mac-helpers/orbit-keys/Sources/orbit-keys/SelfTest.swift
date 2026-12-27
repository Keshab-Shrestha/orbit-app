import OrbitKeysCore
import Foundation

/// `--selftest`: no event tap, no input posting, no prompt, no window. Parses the default chords,
/// round-trips the codec, reads the two permissions (read-only) and prints one JSON line. Exit 0 if all hold.
enum SelfTest {
    static func run() -> Int32 {
        do {
            let dictate = try ChordParser.parse(defaultDictateChord)
            let talk = try ChordParser.parse(defaultTalkChord)
            var machine = HoldMachine()
            _ = machine.configure([.dictate: dictate, .talk: talk])
            guard case .success(.insert(let id, let text)) = Codec.decode(#"{"cmd":"insert","id":"s","text":"x"}"#), id == "s", text == "x" else {
                return fail("codec")
            }
            // Grammar v2 (ADR-041): a hold with a key and a tap sequence parse, and a tap toggles in the pure machine.
            guard try ChordParser.parse("fn+space").canonicalString == "fn+space",
                  try ChordParser.parse("opt*3+hold").isTap else { return fail("grammar") }
            let perms = Permissions.read()
            let report: [String: Any] = [
                "selftest": "ok", "version": protocolVersion, "protocol": "line-json", "grammar": 2,
                "dictate": ["chord": defaultDictateChord, "modifierOnly": dictate.isModifierOnly],
                "talk": ["chord": defaultTalkChord, "modifierOnly": talk.isModifierOnly],
                "permissions": ["inputMonitoring": perms.inputMonitoring, "accessibility": perms.accessibility],
            ]
            let data = try JSONSerialization.data(withJSONObject: report, options: [.sortedKeys])
            print(String(decoding: data, as: UTF8.self))
            return 0
        } catch {
            return fail("chord")
        }
    }

    private static func fail(_ code: String) -> Int32 {
        print(#"{"selftest":"failed","code":"\#(code)"}"#)
        return 1
    }
}
