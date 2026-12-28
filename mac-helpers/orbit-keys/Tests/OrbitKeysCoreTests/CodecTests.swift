import XCTest
@testable import OrbitKeysCore

final class CodecTests: XCTestCase {
    private func ok(_ line: String) throws -> Command { try Codec.decode(line).get() }
    private func code(_ line: String) -> String? {
        if case .failure(let e) = Codec.decode(line) { return e.code }
        return nil
    }

    func testDecodesEveryCommand() throws {
        XCTAssertEqual(try ok(#"{"cmd":"configure","dictate":"fn","talk":"ctrl+opt","enabled":true}"#), .configure(dictate: "fn", talk: "ctrl+opt", enabled: true))
        XCTAssertEqual(try ok(#"{"cmd":"configure"}"#), .configure(dictate: defaultDictateChord, talk: defaultTalkChord, enabled: true))
        XCTAssertEqual(try ok(#"{"cmd":"insert","id":"r1","text":"héllo \"x\"\n"}"#), .insert(id: "r1", text: "héllo \"x\"\n"))
        XCTAssertEqual(try ok(#"{"cmd":"permissions"}"#), .permissions)
        XCTAssertEqual(try ok(#"{"cmd":"requestPermissions"}"#), .requestPermissions)
        XCTAssertEqual(try ok(#"{"cmd":"quit"}"#), .quit)
        for phase in IndicatorPhase.allCases {
            XCTAssertEqual(try ok(#"{"cmd":"indicate","phase":"\#(phase.rawValue)"}"#), .indicate(phase))
        }
        XCTAssertEqual(try ok(#"{"cmd":"captureChord"}"#), .captureChord(mode: .auto))
        XCTAssertEqual(try ok(#"{"cmd":"captureChord","mode":"hold"}"#), .captureChord(mode: .hold))
        XCTAssertEqual(try ok(#"{"cmd":"captureChord","mode":"tap"}"#), .captureChord(mode: .tap))
        XCTAssertEqual(try ok(#"{"cmd":"captureChord","mode":"auto"}"#), .captureChord(mode: .auto))
    }

    func testRefusesBadInputWithCodesOnly() {
        XCTAssertEqual(code("nope"), "bad_json")
        XCTAssertEqual(code("[1]"), "bad_json")
        XCTAssertEqual(code(#"{"x":1}"#), "missing_cmd")
        XCTAssertEqual(code(#"{"cmd":"boom"}"#), "unknown_cmd")
        XCTAssertEqual(code(#"{"cmd":"insert","text":"a"}"#), "bad_insert_id")
        XCTAssertEqual(code(#"{"cmd":"insert","id":"","text":"a"}"#), "bad_insert_id")
        XCTAssertEqual(code(#"{"cmd":"insert","id":"a"}"#), "bad_insert_text")
        XCTAssertEqual(code(#"{"cmd":"configure","enabled":"yes"}"#), "bad_configure")
        XCTAssertEqual(code(#"{"cmd":"captureChord","mode":"fast"}"#), "bad_capture_mode")
        XCTAssertEqual(code(#"{"cmd":"captureChord","mode":3}"#), "bad_capture_mode")
        XCTAssertEqual(code(#"{"cmd":"indicate"}"#), "bad_indicator")
        XCTAssertEqual(code(#"{"cmd":"indicate","phase":"some dictated words"}"#), "bad_indicator")
        let long = String(repeating: "a", count: maxTextCharacters + 1)
        XCTAssertEqual(code(#"{"cmd":"insert","id":"a","text":"\#(long)"}"#), "text_too_long")
        let exact = String(repeating: "a", count: maxTextCharacters)
        XCTAssertNotNil(try? ok(#"{"cmd":"insert","id":"a","text":"\#(exact)"}"#))
        XCTAssertEqual(code(String(repeating: " ", count: maxLineBytes + 1)), "line_too_long")
    }

    func testEncodesEventsAsOneLine() {
        XCTAssertEqual(Codec.encode(.ready(swallow: false)), #"{"event":"ready","swallow":false,"version":1}"#)
        XCTAssertEqual(Codec.encode(.ready(swallow: true)), #"{"event":"ready","swallow":true,"version":1}"#)
        XCTAssertEqual(Codec.encode(.hold(HoldEvent(.talk, .cancel), at: 1700000000000)), #"{"at":1700000000000,"event":"hold","id":"talk","phase":"cancel"}"#)
        XCTAssertEqual(Codec.encode(.permissions(inputMonitoring: true, accessibility: false, swallow: false)), #"{"accessibility":false,"event":"permissions","inputMonitoring":true,"swallow":false}"#)
        XCTAssertEqual(Codec.encode(.permissions(inputMonitoring: true, accessibility: true, swallow: true)), #"{"accessibility":true,"event":"permissions","inputMonitoring":true,"swallow":true}"#)
        XCTAssertEqual(Codec.encode(.captureTap(count: 2, token: "rightOpt")), #"{"count":2,"event":"captureTap","token":"rightOpt"}"#)
        XCTAssertEqual(Codec.encode(.inserted(id: "r1", ok: true, method: .paste, reason: nil)), #"{"event":"inserted","id":"r1","method":"paste","ok":true,"reason":null}"#)
        XCTAssertEqual(Codec.encode(.inserted(id: "r2", ok: false, method: .clipboard, reason: "secure_field")), #"{"event":"inserted","id":"r2","method":"clipboard","ok":false,"reason":"secure_field"}"#)
        XCTAssertEqual(Codec.encode(.error(code: "x", message: "y")), #"{"code":"x","event":"error","message":"y"}"#)
        XCTAssertFalse(Codec.encode(.inserted(id: "a\nb", ok: true, method: .paste, reason: nil)).contains("\n"))
    }
}
