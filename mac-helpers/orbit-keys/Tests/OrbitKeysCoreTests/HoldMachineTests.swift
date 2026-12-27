import XCTest
@testable import OrbitKeysCore

/// Simulated event streams. Key codes: 54 right cmd, 55 left cmd, 61 right opt, 58 left opt, 59 left ctrl, 63 fn.
final class HoldMachineTests: XCTestCase {
    private func machine(dictate: String? = "rightCmd+rightOpt", talk: String? = "ctrl+opt") throws -> HoldMachine {
        var m = HoldMachine()
        var chords: [HoldID: Chord] = [:]
        if let dictate { chords[.dictate] = try ChordParser.parse(dictate) }
        if let talk { chords[.talk] = try ChordParser.parse(talk) }
        _ = m.configure(chords)
        return m
    }

    private func flags(_ code: UInt16, _ mods: Modifiers) -> KeyInput { .flagsChanged(keyCode: code, modifiers: mods) }

    func testDictateArmsAfter80msAndEndsOnRelease() throws {
        var m = try machine()
        XCTAssertEqual(m.handle(flags(54, .command), at: 0), [])
        XCTAssertEqual(m.handle(flags(61, [.command, .option]), at: 0.01), [])
        XCTAssertEqual(try XCTUnwrap(m.nextDeadline), 0.09, accuracy: 1e-9)
        XCTAssertEqual(m.tick(at: 0.05), [])
        XCTAssertEqual(m.tick(at: 0.09), [HoldEvent(.dictate, .down)])
        XCTAssertNil(m.nextDeadline)
        XCTAssertEqual(m.handle(flags(61, .command), at: 1), [HoldEvent(.dictate, .up)])
        XCTAssertEqual(m.handle(flags(54, []), at: 1.1), [])
    }

    func testTalkArmsAfter200ms() throws {
        var m = try machine()
        _ = m.handle(flags(59, .control), at: 0)
        _ = m.handle(flags(58, [.control, .option]), at: 0)
        XCTAssertEqual(m.tick(at: 0.19), [])
        XCTAssertEqual(m.tick(at: 0.2), [HoldEvent(.talk, .down)])
        XCTAssertEqual(m.handle(flags(58, .control), at: 2), [HoldEvent(.talk, .up)])
    }

    func testReleaseBeforeArmingSendsNothing() throws {
        var m = try machine()
        _ = m.handle(flags(54, .command), at: 0)
        _ = m.handle(flags(61, [.command, .option]), at: 0)
        XCTAssertEqual(m.handle(flags(61, .command), at: 0.03), [])
        XCTAssertNil(m.nextDeadline)
        XCTAssertEqual(m.tick(at: 1), [])
    }

    func testLeftOptionDoesNotArmRightSideChord() throws {
        var m = try machine()
        _ = m.handle(flags(55, .command), at: 0) // left cmd
        _ = m.handle(flags(58, [.command, .option]), at: 0) // left opt
        XCTAssertNil(m.nextDeadline)
        XCTAssertEqual(m.tick(at: 1), [])
    }

    func testOtherKeyCancelsAnActiveHold() throws {
        var m = try machine()
        _ = m.handle(flags(59, .control), at: 0)
        _ = m.handle(flags(58, [.control, .option]), at: 0)
        XCTAssertEqual(m.tick(at: 0.3), [HoldEvent(.talk, .down)])
        XCTAssertEqual(m.handle(.keyDown(keyCode: 0, modifiers: [.control, .option], isRepeat: false), at: 0.5), [HoldEvent(.talk, .cancel)])
        // Releasing afterwards sends nothing, and the same hold cannot restart until all modifiers are up.
        XCTAssertEqual(m.handle(flags(58, .control), at: 0.6), [])
        XCTAssertEqual(m.handle(flags(58, [.control, .option]), at: 0.7), [])
        XCTAssertEqual(m.tick(at: 2), [])
        _ = m.handle(flags(58, []), at: 3)
        _ = m.handle(flags(59, .control), at: 3)
        _ = m.handle(flags(58, [.control, .option]), at: 3)
        XCTAssertEqual(m.tick(at: 3.3), [HoldEvent(.talk, .down)])
    }

    func testOtherKeyBeforeArmingPreventsTheHold() throws {
        var m = try machine()
        _ = m.handle(flags(59, .control), at: 0)
        _ = m.handle(flags(58, [.control, .option]), at: 0)
        XCTAssertEqual(m.handle(.keyDown(keyCode: 6, modifiers: [.control, .option], isRepeat: false), at: 0.05), [])
        XCTAssertEqual(m.tick(at: 1), [])
    }

    func testEscapeCancelsAnActiveHold() throws {
        var m = try machine()
        _ = m.handle(flags(54, .command), at: 0)
        _ = m.handle(flags(61, [.command, .option]), at: 0)
        XCTAssertEqual(m.tick(at: 0.1), [HoldEvent(.dictate, .down)])
        XCTAssertEqual(m.handle(.keyDown(keyCode: KeyCodes.escape, modifiers: [.command, .option], isRepeat: false), at: 0.2), [HoldEvent(.dictate, .cancel)])
        XCTAssertEqual(m.handle(flags(61, .command), at: 0.3), [])
        XCTAssertEqual(m.handle(flags(54, []), at: 0.4), [])
    }

    func testAnotherModifierJoiningCancels() throws {
        var m = try machine()
        _ = m.handle(flags(59, .control), at: 0)
        _ = m.handle(flags(58, [.control, .option]), at: 0)
        XCTAssertEqual(m.tick(at: 0.3), [HoldEvent(.talk, .down)])
        XCTAssertEqual(m.handle(flags(56, [.control, .option, .shift]), at: 0.4), [HoldEvent(.talk, .cancel)])
    }

    func testRepeatedKeyDownIsIgnoredAndResetCancels() throws {
        var m = try machine(dictate: "fn", talk: nil)
        _ = m.handle(flags(63, .function), at: 0)
        XCTAssertEqual(m.tick(at: 0.1), [HoldEvent(.dictate, .down)])
        XCTAssertEqual(m.handle(.keyDown(keyCode: 0, modifiers: .function, isRepeat: true), at: 0.2), [])
        XCTAssertTrue(m.isHolding)
        XCTAssertEqual(m.handle(.reset, at: 0.3), [HoldEvent(.dictate, .cancel)])
        XCTAssertFalse(m.isHolding)
    }

    func testReconfigureCancelsAChangedHoldAndDisableClearsPending() throws {
        var m = try machine()
        _ = m.handle(flags(59, .control), at: 0)
        _ = m.handle(flags(58, [.control, .option]), at: 0)
        XCTAssertEqual(m.tick(at: 0.3), [HoldEvent(.talk, .down)])
        XCTAssertEqual(m.configure([.dictate: try ChordParser.parse("rightCmd+rightOpt")]), [HoldEvent(.talk, .cancel)])
        XCTAssertEqual(m.configure([:]), [])
    }

    func testKeyedChordWithModifiersThroughTheTap() throws {
        // The old Carbon hot key path is gone: every keyed chord comes from the event tap (ADR-041).
        var m = try machine(dictate: nil, talk: "ctrl+opt+space")
        _ = m.handle(flags(59, .control), at: 0)
        _ = m.handle(flags(58, [.control, .option]), at: 0)
        XCTAssertEqual(m.handle(.keyDown(keyCode: 49, modifiers: [.control, .option], isRepeat: false), at: 0.1), [HoldEvent(.talk, .down)])
        XCTAssertEqual(m.handle(.keyDown(keyCode: 49, modifiers: [.control, .option], isRepeat: true), at: 0.2), [])
        XCTAssertEqual(m.handle(.keyUp(keyCode: 49), at: 1), [HoldEvent(.talk, .up)])
        // Esc cancels a keyed hold too.
        _ = m.handle(.keyDown(keyCode: 49, modifiers: [.control, .option], isRepeat: false), at: 2)
        XCTAssertEqual(m.handle(.keyDown(keyCode: KeyCodes.escape, modifiers: [], isRepeat: false), at: 2.1), [HoldEvent(.talk, .cancel)])
        XCTAssertEqual(m.handle(.keyUp(keyCode: 49), at: 2.2), [])
    }

    func testFnKeyedChordThroughTap() throws {
        var m = try machine(dictate: "fn+space", talk: nil)
        _ = m.handle(flags(63, .function), at: 0)
        XCTAssertEqual(m.handle(.keyDown(keyCode: 49, modifiers: .function, isRepeat: false), at: 0.1), [HoldEvent(.dictate, .down)])
        XCTAssertEqual(m.handle(.keyUp(keyCode: 49), at: 1), [HoldEvent(.dictate, .up)])
        _ = m.handle(flags(63, []), at: 1.5)
        XCTAssertEqual(m.handle(.keyDown(keyCode: 49, modifiers: [], isRepeat: false), at: 2), [])
    }

    func testChordOnTheWayToAnotherDoesNotStartTheFirst() throws {
        // dictate = opt, talk = ctrl+opt: ctrl then opt makes talk, not dictate.
        var m = try machine(dictate: "opt", talk: "ctrl+opt")
        _ = m.handle(flags(58, .option), at: 0)
        XCTAssertNotNil(m.nextDeadline)
        _ = m.handle(flags(59, [.control, .option]), at: 0.02)
        XCTAssertEqual(m.tick(at: 0.3), [HoldEvent(.talk, .down)])
    }
}
