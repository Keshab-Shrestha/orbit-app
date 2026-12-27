import XCTest
@testable import OrbitKeysCore

final class ChordTests: XCTestCase {
    func testDefaultsParse() throws {
        let dictate = try ChordParser.parse("rightCmd+rightOpt")
        XCTAssertEqual(dictate.modifiers, [.command, .option])
        XCTAssertEqual(dictate.side(of: .command), .right)
        XCTAssertEqual(dictate.side(of: .option), .right)
        XCTAssertTrue(dictate.isModifierOnly)
        let talk = try ChordParser.parse("ctrl+opt")
        XCTAssertEqual(talk.modifiers, [.control, .option])
        XCTAssertEqual(talk.side(of: .control), .any)
    }

    func testSingleModifiersAndFn() throws {
        XCTAssertEqual(try ChordParser.parse("fn").modifiers, .function)
        XCTAssertTrue(try ChordParser.parse("fn").usesFunction)
        let r = try ChordParser.parse("rightOpt")
        XCTAssertEqual(r.side(of: .option), .right)
        XCTAssertEqual(try ChordParser.parse(" Right-Option ").side(of: .option), .right)
    }

    func testKeyedChord() throws {
        let c = try ChordParser.parse("ctrl+opt+space")
        XCTAssertEqual(c.keyCode, 49)
        XCTAssertTrue(c.isKeyedHold)
        XCTAssertTrue(try ChordParser.parse("fn+f5").usesFunction)
        XCTAssertEqual(try ChordParser.parse("cmd+right").keyCode, 124) // the arrow key, not a side prefix
    }

    func testRefusals() {
        XCTAssertThrowsError(try ChordParser.parse("")) { XCTAssertEqual($0 as? ChordError, .empty) }
        XCTAssertThrowsError(try ChordParser.parse("+ +")) { XCTAssertEqual($0 as? ChordError, .empty) }
        XCTAssertThrowsError(try ChordParser.parse("ctrl+ctrl")) { XCTAssertEqual($0 as? ChordError, .duplicateModifier) }
        XCTAssertThrowsError(try ChordParser.parse("a+b+c+d+e")) { XCTAssertEqual($0 as? ChordError, .tooManyTokens) }
        XCTAssertThrowsError(try ChordParser.parse("opt*1")) { XCTAssertEqual($0 as? ChordError, .badTapCount) }
        XCTAssertThrowsError(try ChordParser.parse("ctrl+esc")) { XCTAssertEqual($0 as? ChordError, .reservedKey) }
        XCTAssertThrowsError(try ChordParser.parse("rightfn")) // not a modifier with sides
        XCTAssertThrowsError(try ChordParser.parse("ctrl+banana")) { XCTAssertEqual(($0 as? ChordError)?.code, "chord_unknown_token") }
    }

    func testGrammarV2Shapes() throws {
        let c = try ChordParser.parse("space+k")
        XCTAssertEqual(c.tokens.map(\.name), ["k", "space"])
        XCTAssertEqual(c.keyCodes.count, 2)
        XCTAssertTrue(c.typesText)
        XCTAssertFalse(try ChordParser.parse("ctrl+space").typesText)
        XCTAssertFalse(try ChordParser.parse("f5").typesText)
        let tap = try ChordParser.parse("rightOpt*3+hold")
        XCTAssertTrue(tap.isTap)
        XCTAssertEqual(tap.tapCount, 3)
        XCTAssertTrue(tap.holdAfterTap)
        XCTAssertEqual(tap.tokens, [.modifier(.option, .right)])
        XCTAssertEqual(try ChordParser.parse("fn+space").modifiers, .function)
    }

    func testParseResultApi() {
        XCTAssertEqual(try? Chord.parse("fn+space").get().canonicalString, "fn+space")
        if case .failure(let e) = Chord.parse("") { XCTAssertEqual(e, .empty) } else { XCTFail() }
    }
}
