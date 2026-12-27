import XCTest
@testable import OrbitKeysCore

/// Holds with a key, in any order, and the swallow decisions (ADR-041).
/// Key codes: 63 fn, 59 left ctrl, 58 left opt, 55 left cmd, 56 left shift, 49 space, 40 k, 38 j, 123 left arrow, 96 f5, 0 a.
final class KeyedHoldTests: XCTestCase {
    private func machine(_ chords: [HoldID: String]) throws -> HoldMachine {
        var m = HoldMachine()
        _ = m.configure(try chords.mapValues { try ChordParser.parse($0) })
        return m
    }
    private func flags(_ code: UInt16, _ mods: Modifiers) -> KeyInput { .flagsChanged(keyCode: code, modifiers: mods) }
    private func down(_ code: UInt16, _ mods: Modifiers = [], repeat r: Bool = false) -> KeyInput { .keyDown(keyCode: code, modifiers: mods, isRepeat: r) }
    private let dictateDown = [HoldEvent(.dictate, .down)]
    private let dictateUp = [HoldEvent(.dictate, .up)]

    func testFnPlusSpaceUsesFnFromFlagsEventsOnly() throws {
        var m = try machine([.dictate: "fn+space"])
        // Space with the Fn bit on the key event but no Fn flags event: Fn is not held.
        var d = m.process(down(49, .function), at: 0)
        XCTAssertEqual(d, HoldDecision(events: [], swallow: false))
        _ = m.process(.keyUp(keyCode: 49), at: 0.1)
        // Now Fn really goes down.
        XCTAssertEqual(m.process(flags(63, .function), at: 1), HoldDecision(events: [], swallow: false))
        d = m.process(down(49, .function), at: 1.1)
        XCTAssertEqual(d, HoldDecision(events: dictateDown, swallow: true), "Fn+Space swallows the Space")
        XCTAssertEqual(m.process(down(49, .function, repeat: true), at: 1.2), HoldDecision(events: [], swallow: true), "auto-repeat is swallowed")
        XCTAssertEqual(m.process(.keyUp(keyCode: 49), at: 2), HoldDecision(events: dictateUp, swallow: true), "the key up follows the key down")
        XCTAssertEqual(m.process(.keyUp(keyCode: 49), at: 2.1), HoldDecision(events: [], swallow: false), "only once")
    }

    func testKeyOrderDoesNotMatterSpaceThenFn() throws {
        var m = try machine([.dictate: "fn+space"])
        XCTAssertEqual(m.process(down(49), at: 0), HoldDecision(events: [], swallow: false), "Space first types")
        XCTAssertEqual(m.handle(flags(63, .function), at: 0.1), dictateDown, "Fn completes the chord")
        XCTAssertEqual(m.process(down(49, .function, repeat: true), at: 0.2), HoldDecision(events: [], swallow: true), "repeats are swallowed")
        XCTAssertEqual(m.process(.keyUp(keyCode: 49), at: 0.5), HoldDecision(events: dictateUp, swallow: false), "its down was not swallowed: the up passes")
    }

    func testFnReleaseEndsAndRepeatsStaySwallowed() throws {
        var m = try machine([.dictate: "fn+space"])
        _ = m.handle(flags(63, .function), at: 0)
        _ = m.handle(down(49, .function), at: 0.1)
        XCTAssertEqual(m.handle(flags(63, []), at: 0.5), dictateUp, "up on any release")
        XCTAssertEqual(m.process(down(49, [], repeat: true), at: 0.6), HoldDecision(events: [], swallow: true), "no stray spaces after Fn goes")
        XCTAssertEqual(m.process(.keyUp(keyCode: 49), at: 0.7), HoldDecision(events: [], swallow: true))
    }

    func testArrowAloneIsNotFn() throws {
        var m = try machine([.dictate: "fn+left"])
        // macOS puts the Fn bit on arrow key events: no flagsChanged, so no chord.
        XCTAssertEqual(m.process(down(123, .function), at: 0), HoldDecision(events: [], swallow: false))
        _ = m.process(.keyUp(keyCode: 123), at: 0.1)
        _ = m.handle(flags(63, .function), at: 1)
        XCTAssertEqual(m.process(down(123, .function), at: 1.1), HoldDecision(events: dictateDown, swallow: true), "Fn really held")
    }

    func testTwoKeysWithNoModifierOnlyTheCompletingKeySwallows() throws {
        var m = try machine([.dictate: "space+k"])
        XCTAssertEqual(m.process(down(49), at: 0), HoldDecision(events: [], swallow: false), "the first key types")
        XCTAssertEqual(m.process(down(40), at: 0.05), HoldDecision(events: dictateDown, swallow: true), "the second key completes it")
        XCTAssertEqual(m.process(down(49, [], repeat: true), at: 0.1), HoldDecision(events: [], swallow: true), "active: repeats of its keys are swallowed")
        XCTAssertEqual(m.process(.keyUp(keyCode: 49), at: 0.5), HoldDecision(events: dictateUp, swallow: false), "up on any release")
        XCTAssertEqual(m.process(.keyUp(keyCode: 40), at: 0.6), HoldDecision(events: [], swallow: true))
        // Either order works.
        XCTAssertEqual(m.process(down(40), at: 1), HoldDecision(events: [], swallow: false))
        XCTAssertEqual(m.process(down(49), at: 1.05), HoldDecision(events: dictateDown, swallow: true))
    }

    func testSingleKeyHoldSwallowsItself() throws {
        var m = try machine([.talk: "f5"])
        XCTAssertEqual(m.process(down(96), at: 0), HoldDecision(events: [HoldEvent(.talk, .down)], swallow: true))
        XCTAssertEqual(m.process(.keyUp(keyCode: 96), at: 1), HoldDecision(events: [HoldEvent(.talk, .up)], swallow: true))
    }

    func testAnyNumberOfKeysAndModifiersInAnyOrder() throws {
        var m = try machine([.dictate: "ctrl+opt+shift+space"])
        for (code, mods) in [(UInt16(56), Modifiers.shift), (58, [.shift, .option]), (59, [.shift, .option, .control])] {
            XCTAssertEqual(m.handle(flags(code, mods), at: 0), [])
        }
        XCTAssertEqual(m.handle(down(49, [.control, .option, .shift]), at: 0.1), dictateDown)
        var k = try machine([.dictate: "a+k+j+space"])
        for code: UInt16 in [49, 38, 0] { XCTAssertEqual(k.handle(down(code), at: 0), []) }
        XCTAssertEqual(k.handle(down(40), at: 0.1), dictateDown)
        XCTAssertEqual(k.handle(.keyUp(keyCode: 0), at: 1), dictateUp)
    }

    func testExtraModifierPassesTheKey() throws {
        // Cmd+Space is Spotlight: with an extra modifier down the chord does not match and nothing is swallowed.
        var m = try machine([.dictate: "space+k"])
        _ = m.handle(flags(55, .command), at: 0)
        XCTAssertEqual(m.process(down(49, .command), at: 0.1), HoldDecision(events: [], swallow: false))
        XCTAssertEqual(m.process(down(40, .command), at: 0.2), HoldDecision(events: [], swallow: false))
        var f = try machine([.dictate: "fn+space"])
        _ = f.handle(flags(63, .function), at: 0)
        _ = f.handle(flags(55, [.function, .command]), at: 0.1)
        XCTAssertEqual(f.process(down(49, [.function, .command]), at: 0.2), HoldDecision(events: [], swallow: false))
    }

    func testSidedModifierTokenNeedsItsSide() throws {
        var m = try machine([.dictate: "rightCmd+space"])
        _ = m.handle(flags(55, .command), at: 0) // left cmd
        XCTAssertEqual(m.process(down(49, .command), at: 0.1), HoldDecision(events: [], swallow: false))
        _ = m.process(.keyUp(keyCode: 49), at: 0.2)
        _ = m.handle(flags(55, []), at: 0.3)
        _ = m.handle(flags(54, .command), at: 1)
        XCTAssertEqual(m.process(down(49, .command), at: 1.1), HoldDecision(events: dictateDown, swallow: true))
    }

    func testModifiersDownSwallowsAKeyOfAChordEvenBeforeItIsComplete() throws {
        var m = try machine([.dictate: "ctrl+j+k"])
        _ = m.handle(flags(59, .control), at: 0)
        XCTAssertEqual(m.process(down(38, .control), at: 0.1), HoldDecision(events: [], swallow: true), "rule (a): the modifier is down")
        XCTAssertEqual(m.process(down(40, .control), at: 0.2), HoldDecision(events: dictateDown, swallow: true))
        XCTAssertEqual(m.process(.keyUp(keyCode: 38), at: 0.3), HoldDecision(events: dictateUp, swallow: true))
    }

    func testSwallowIsOffWhenTheTapCannotSwallow() throws {
        var m = try machine([.dictate: "fn+space"])
        m.swallowEnabled = false
        _ = m.handle(flags(63, .function), at: 0)
        XCTAssertEqual(m.process(down(49), at: 0.1), HoldDecision(events: dictateDown, swallow: false), "the chord still works")
        XCTAssertEqual(m.process(down(49, [], repeat: true), at: 0.2), HoldDecision(events: [], swallow: false))
        XCTAssertEqual(m.process(.keyUp(keyCode: 49), at: 0.3), HoldDecision(events: dictateUp, swallow: false))
        m.swallowEnabled = true
        _ = m.process(down(49), at: 1)
        m.swallowEnabled = false // secure input started mid-press
        XCTAssertEqual(m.process(.keyUp(keyCode: 49), at: 1.1).swallow, false)
    }

    func testOtherKeysNeverSwallowedAndNeverCancelAKeyedHold() throws {
        var m = try machine([.dictate: "fn+space"])
        _ = m.handle(flags(63, .function), at: 0)
        _ = m.handle(down(49), at: 0.1)
        XCTAssertEqual(m.process(down(0), at: 0.2), HoldDecision(events: [], swallow: false), "an unrelated key types and does not cancel")
        XCTAssertTrue(m.isHolding)
        XCTAssertEqual(m.process(.keyUp(keyCode: 0), at: 0.3), HoldDecision(events: [], swallow: false))
    }

    func testEscCancelsAndIsNeverSwallowed() throws {
        var m = try machine([.dictate: "space+k"])
        _ = m.handle(down(49), at: 0)
        _ = m.handle(down(40), at: 0.1)
        XCTAssertEqual(m.process(down(KeyCodes.escape), at: 0.2), HoldDecision(events: [HoldEvent(.dictate, .cancel)], swallow: false))
        XCTAssertEqual(m.process(.keyUp(keyCode: 40), at: 0.3), HoldDecision(events: [], swallow: true), "the swallowed key still balances")
    }

    func testResetForgetsSwallowedKeysAndCancels() throws {
        var m = try machine([.dictate: "space+k"])
        _ = m.handle(down(49), at: 0)
        _ = m.handle(down(40), at: 0.1)
        XCTAssertEqual(m.handle(.reset, at: 0.2), [HoldEvent(.dictate, .cancel)])
        XCTAssertEqual(m.process(.keyUp(keyCode: 40), at: 0.3), HoldDecision(events: [], swallow: false))
        XCTAssertEqual(m.process(down(49), at: 1), HoldDecision(events: [], swallow: false), "held keys were forgotten")
    }

    func testAKeyedChordCancelsAModifierOnlyHoldOnTheSameModifier() throws {
        var m = try machine([.dictate: "fn+space", .talk: "fn"])
        _ = m.handle(flags(63, .function), at: 0)
        XCTAssertEqual(m.tick(at: 0.3), [HoldEvent(.talk, .down)])
        XCTAssertEqual(m.handle(down(49), at: 0.4), [HoldEvent(.talk, .cancel), HoldEvent(.dictate, .down)])
    }

    func testKeyedChordBeforeTheArmDelayStopsTheModifierHold() throws {
        var m = try machine([.dictate: "fn+space", .talk: "fn"])
        _ = m.handle(flags(63, .function), at: 0)
        XCTAssertNotNil(m.nextDeadline)
        XCTAssertEqual(m.handle(down(49), at: 0.05), dictateDown)
        XCTAssertNil(m.nextDeadline)
        XCTAssertEqual(m.tick(at: 1), [])
    }

    func testReconfigureCancelsAChangedKeyedHold() throws {
        var m = try machine([.dictate: "space+k"])
        _ = m.handle(down(49), at: 0)
        _ = m.handle(down(40), at: 0.1)
        XCTAssertEqual(m.configure([.dictate: try ChordParser.parse("space+j")]), [HoldEvent(.dictate, .cancel)])
        XCTAssertFalse(m.isHolding)
    }

    func testStaleModifierIsDroppedWhenAKeyEventProvesItIsUp() throws {
        var m = try machine([.dictate: "ctrl+space"])
        _ = m.handle(flags(59, .control), at: 0)
        // The key event says Ctrl is not down (a missed release): the chord must not start.
        XCTAssertEqual(m.process(down(49, []), at: 0.1), HoldDecision(events: [], swallow: false))
    }
}
