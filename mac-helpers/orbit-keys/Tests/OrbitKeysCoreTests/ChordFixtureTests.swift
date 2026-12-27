import XCTest
@testable import OrbitKeysCore

/// Reads Tests/chord-fixtures.json. The web tests read the same file, so both parsers agree (ADR-039, ADR-041).
final class ChordFixtureTests: XCTestCase {
    private func fixtures() throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("chord-fixtures.json")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    func testValidChordsParseAndWriteCanonically() throws {
        let valid = try XCTUnwrap(fixtures()["valid"] as? [[String: Any]])
        XCTAssertGreaterThan(valid.count, 40)
        for item in valid {
            let input = item["input"] as! String
            let chord = try ChordParser.parse(input)
            XCTAssertEqual(chord.canonicalString, item["canonical"] as? String, input)
            // The canonical string is a fixed point: it parses back to the same chord.
            XCTAssertEqual(try ChordParser.parse(chord.canonicalString), chord, input)
            XCTAssertEqual(try ChordParser.parse(chord.canonicalString).canonicalString, chord.canonicalString, input)
            if let count = item["tapCount"] as? Int { XCTAssertEqual(chord.tapCount, count, input); XCTAssertTrue(chord.isTap, input) }
            else { XCTAssertFalse(chord.isTap, input) }
            if let hold = item["holdAfterTap"] as? Bool { XCTAssertEqual(chord.holdAfterTap, hold, input) }
            if let types = item["typesText"] as? Bool { XCTAssertEqual(chord.typesText, types, input) }
        }
    }

    func testInvalidChordsGiveTheStableCode() throws {
        let invalid = try XCTUnwrap(fixtures()["invalid"] as? [[String: String]])
        XCTAssertGreaterThan(invalid.count, 30)
        for item in invalid {
            XCTAssertThrowsError(try ChordParser.parse(item["input"]!), item["input"]!) {
                XCTAssertEqual(($0 as? ChordError)?.code, item["code"], item["input"]!)
            }
            guard case .failure(let error) = Chord.parse(item["input"]!) else { return XCTFail(item["input"]!) }
            XCTAssertEqual(error.code, item["code"], item["input"]!)
        }
    }

    func testConflictsInBothOrders() throws {
        let cases = try XCTUnwrap(fixtures()["conflicts"] as? [[String: String]])
        XCTAssertGreaterThan(cases.count, 20)
        for item in cases {
            let a = try ChordParser.parse(item["a"]!), b = try ChordParser.parse(item["b"]!)
            XCTAssertEqual(a.conflicts(with: b).rawValue, item["expect"], "\(item["a"]!) vs \(item["b"]!)")
            XCTAssertEqual(b.conflicts(with: a).rawValue, item["expect"], "\(item["b"]!) vs \(item["a"]!)")
        }
    }

    func testDefaultsAreCanonical() throws {
        XCTAssertEqual(try ChordParser.parse(defaultDictateChord).canonicalString, defaultDictateChord)
        XCTAssertEqual(try ChordParser.parse(defaultTalkChord).canonicalString, defaultTalkChord)
    }

    func testEveryCodeIsStableAndDistinct() {
        let all: [ChordError] = [.empty, .unknownToken("x"), .duplicateModifier, .duplicateToken, .tooManyTokens, .reservedKey,
                                 .unsupportedKey, .badSide("x"), .badTapCount, .tapNeedsOneToken]
        XCTAssertEqual(all.map(\.code), ["chord_empty", "chord_unknown_token", "chord_duplicate_modifier", "chord_duplicate_token",
                                         "chord_too_many_tokens", "chord_reserved_key", "chord_unsupported_key", "chord_bad_side",
                                         "chord_bad_tap_count", "chord_tap_one_token"])
    }
}
