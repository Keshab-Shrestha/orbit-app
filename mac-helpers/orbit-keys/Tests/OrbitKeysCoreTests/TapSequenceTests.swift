import XCTest
@testable import OrbitKeysCore

/// Tap sequences (`opt*3`, `opt*3+hold`) with timing edges (ADR-041).
/// A press is short under 300 ms; the gap before the next press is under 350 ms. Key codes: 58 left opt, 61 right opt,
/// 55 left cmd, 49 space, 40 k.
final class TapSequenceTests: XCTestCase {
    private func machine(_ chords: [HoldID: String]) throws -> HoldMachine {
        var m = HoldMachine()
        _ = m.configure(try chords.mapValues { try ChordParser.parse($0) })
        return m
    }
    private let optDown = KeyInput.flagsChanged(keyCode: 58, modifiers: .option)
    private let optUp = KeyInput.flagsChanged(keyCode: 58, modifiers: [])
    private func key(_ code: UInt16) -> KeyInput { .keyDown(keyCode: code, modifiers: [], isRepeat: false) }
    private let talkDown = [HoldEvent(.talk, .down)]
    private let talkUp = [HoldEvent(.talk, .up)]

    /// Taps `count` times starting at `t`: each press lasts `press`, the next one comes `gap` after the release.
    @discardableResult
    private func taps(_ m: inout HoldMachine, _ count: Int, from t: Double, press: Double = 0.1, gap: Double = 0.1,
                      down: KeyInput? = nil, up: KeyInput? = nil) -> (events: [[HoldEvent]], end: Double) {
        var events: [[HoldEvent]] = []
        var now = t
        for _ in 0..<count {
            events.append(m.handle(down ?? optDown, at: now))
            now += press
            events.append(m.handle(up ?? optUp, at: now))
            now += gap
        }
        return (events, now - gap)
    }

    func testThreeTapsToggleOnThenOff() throws {
        var m = try machine([.talk: "opt*3"])
        let first = taps(&m, 3, from: 0)
        XCTAssertEqual(first.events.flatMap { $0 }, talkDown, "down at the 3rd release")
        XCTAssertEqual(first.events.dropLast().flatMap { $0 }, [], "nothing before the 3rd release")
        XCTAssertTrue(m.isHolding, "latched: nothing more is sent while it stays on")
        XCTAssertEqual(taps(&m, 3, from: 5).events.flatMap { $0 }, talkUp, "the next full sequence turns it off")
        XCTAssertFalse(m.isHolding)
        XCTAssertEqual(taps(&m, 3, from: 10).events.flatMap { $0 }, talkDown, "and on again")
    }

    func testTwoTapsAreNotEnough() throws {
        var m = try machine([.talk: "opt*3"])
        XCTAssertEqual(taps(&m, 2, from: 0).events.flatMap { $0 }, [])
        XCTAssertFalse(m.isHolding)
    }

    func testPressEdge299And300() throws {
        var m = try machine([.talk: "opt*2"])
        _ = taps(&m, 1, from: 0, press: 0.299)
        XCTAssertEqual(taps(&m, 1, from: 0.4, press: 0.299).events.flatMap { $0 }, talkDown, "299 ms is a tap")
        var n = try machine([.talk: "opt*2"])
        _ = taps(&n, 1, from: 0, press: 0.1)
        XCTAssertEqual(taps(&n, 1, from: 0.3, press: 0.3).events.flatMap { $0 }, [], "300 ms is not a tap")
        XCTAssertEqual(taps(&n, 1, from: 1, press: 0.1).events.flatMap { $0 }, [], "and it reset the count: one tap is not enough")
    }

    func testGapEdge349And350() throws {
        var m = try machine([.talk: "opt*2"])
        _ = m.handle(optDown, at: 1.0)
        _ = m.handle(optUp, at: 1.1)
        XCTAssertEqual(m.handle(optDown, at: 1.1 + 0.349), [])
        XCTAssertEqual(m.handle(optUp, at: 1.1 + 0.349 + 0.1), talkDown, "a 349 ms gap continues the count")
        var n = try machine([.talk: "opt*2"])
        _ = n.handle(optDown, at: 1.0)
        _ = n.handle(optUp, at: 1.1)
        _ = n.handle(optDown, at: 1.1 + 0.35)
        XCTAssertEqual(n.handle(optUp, at: 1.1 + 0.35 + 0.1), [], "a 350 ms gap starts the count again")
        _ = n.handle(optDown, at: 1.65)
        XCTAssertEqual(n.handle(optUp, at: 1.75), talkDown, "the late press counted as the first one of a new run")
    }

    func testAnotherKeyBetweenTapsResetsTheCount() throws {
        var m = try machine([.talk: "opt*3"])
        _ = taps(&m, 2, from: 0)
        _ = m.handle(key(0), at: 0.5)
        _ = m.handle(.keyUp(keyCode: 0), at: 0.55)
        XCTAssertEqual(taps(&m, 1, from: 0.6).events.flatMap { $0 }, [], "count was reset")
        XCTAssertEqual(taps(&m, 2, from: 1.0).events.flatMap { $0 }, talkDown, "3 taps after the reset")
    }

    func testAnotherModifierBetweenTapsResetsTheCount() throws {
        var m = try machine([.talk: "opt*3"])
        _ = taps(&m, 2, from: 0)
        _ = m.handle(.flagsChanged(keyCode: 55, modifiers: .command), at: 0.5)
        _ = m.handle(.flagsChanged(keyCode: 55, modifiers: []), at: 0.55)
        XCTAssertEqual(taps(&m, 1, from: 0.6).events.flatMap { $0 }, [])
    }

    func testTapWithAnotherModifierHeldDoesNotCount() throws {
        var m = try machine([.talk: "opt*2"])
        _ = m.handle(.flagsChanged(keyCode: 55, modifiers: .command), at: 0)
        _ = m.handle(.flagsChanged(keyCode: 58, modifiers: [.command, .option]), at: 0.1)
        _ = m.handle(.flagsChanged(keyCode: 58, modifiers: .command), at: 0.2)
        _ = m.handle(.flagsChanged(keyCode: 58, modifiers: [.command, .option]), at: 0.3)
        XCTAssertEqual(m.handle(.flagsChanged(keyCode: 58, modifiers: .command), at: 0.4), [], "Cmd+Opt taps are a shortcut, not a sequence")
    }

    func testSidedTapIgnoresTheOtherSide() throws {
        var m = try machine([.talk: "rightOpt*2"])
        let rightDown = KeyInput.flagsChanged(keyCode: 61, modifiers: .option)
        let rightUp = KeyInput.flagsChanged(keyCode: 61, modifiers: [])
        _ = taps(&m, 1, from: 0) // left option
        _ = m.handle(rightDown, at: 1)
        _ = m.handle(rightUp, at: 1.1)
        XCTAssertEqual(m.handle(rightDown, at: 1.2), [])
        XCTAssertEqual(m.handle(rightUp, at: 1.3), talkDown)
    }

    func testSidelessTapCountsEitherSide() throws {
        var m = try machine([.talk: "opt*2"])
        _ = m.handle(optDown, at: 0)
        _ = m.handle(optUp, at: 0.1)
        _ = m.handle(.flagsChanged(keyCode: 61, modifiers: .option), at: 0.2)
        XCTAssertEqual(m.handle(.flagsChanged(keyCode: 61, modifiers: []), at: 0.3), talkDown)
    }

    func testEscCancelsTheLatch() throws {
        var m = try machine([.talk: "opt*2"])
        _ = taps(&m, 2, from: 0)
        XCTAssertTrue(m.isHolding)
        XCTAssertEqual(m.handle(key(KeyCodes.escape), at: 1), [HoldEvent(.talk, .cancel)])
        XCTAssertFalse(m.isHolding)
        XCTAssertEqual(taps(&m, 2, from: 2).events.flatMap { $0 }, talkDown, "a new sequence starts it again")
    }

    func testResetAndReconfigureCancelTheLatch() throws {
        var m = try machine([.talk: "opt*2"])
        _ = taps(&m, 2, from: 0)
        XCTAssertEqual(m.handle(.reset, at: 1), [HoldEvent(.talk, .cancel)])
        _ = taps(&m, 2, from: 2)
        XCTAssertEqual(m.configure([:]), [HoldEvent(.talk, .cancel)])
    }

    func testTapHoldDownAtTheNthPressAndUpAtItsRelease() throws {
        var m = try machine([.talk: "opt*3+hold"])
        XCTAssertEqual(taps(&m, 2, from: 0).events.flatMap { $0 }, [])
        XCTAssertEqual(m.handle(optDown, at: 0.5), talkDown, "down at the 3rd key down")
        XCTAssertTrue(m.isHolding)
        XCTAssertEqual(m.handle(optUp, at: 3), talkUp, "up at its release, any length")
        XCTAssertFalse(m.isHolding)
        // Two taps and a long first press do not start it.
        var n = try machine([.talk: "opt*3+hold"])
        _ = taps(&n, 1, from: 0)
        _ = taps(&n, 1, from: 0.4, press: 0.5)
        XCTAssertEqual(n.handle(optDown, at: 1.5), [], "the long press reset the count")
    }

    func testTapHoldEscCancelsAndOtherKeysDoNot() throws {
        var m = try machine([.talk: "opt*2+hold"])
        _ = taps(&m, 1, from: 0)
        _ = m.handle(optDown, at: 0.3)
        XCTAssertEqual(m.handle(key(0), at: 0.5), [], "another key does not cancel a push-to-talk hold")
        XCTAssertEqual(m.handle(key(KeyCodes.escape), at: 0.6), [HoldEvent(.talk, .cancel)])
        XCTAssertEqual(m.handle(optUp, at: 0.7), [])
    }

    func testKeyTapSwallowsOnlyTheCompletingPress() throws {
        var m = try machine([.talk: "space*3"])
        var results: [HoldDecision] = []
        var now = 0.0
        for _ in 0..<3 {
            results.append(m.process(key(49), at: now))
            now += 0.1
            results.append(m.process(.keyUp(keyCode: 49), at: now))
            now += 0.1
        }
        XCTAssertEqual(results.map(\.swallow), [false, false, false, false, true, true], "the first taps type, the 3rd does not")
        XCTAssertEqual(results.flatMap(\.events), talkDown, "down when the 3rd tap ends")
        XCTAssertEqual(m.process(key(49, repeat: true), at: 5).swallow, false, "no repeat to swallow after the key went up")
    }

    func testKeyTapHoldSwallowsNthPressRepeatsAndRelease() throws {
        var m = try machine([.talk: "space*2+hold"])
        XCTAssertEqual(m.process(key(49), at: 0), HoldDecision(events: [], swallow: false))
        _ = m.process(.keyUp(keyCode: 49), at: 0.1)
        XCTAssertEqual(m.process(key(49), at: 0.2), HoldDecision(events: talkDown, swallow: true))
        XCTAssertEqual(m.process(key(49, repeat: true), at: 0.4), HoldDecision(events: [], swallow: true))
        XCTAssertEqual(m.process(.keyUp(keyCode: 49), at: 1), HoldDecision(events: talkUp, swallow: true))
    }

    func testModifierTapsSwallowNothing() throws {
        var m = try machine([.talk: "opt*2+hold"])
        for input in [optDown, optUp, optDown, optUp] {
            XCTAssertFalse(m.process(input, at: 0.1).swallow)
        }
    }

    func testKeyTapIsResetByAnotherKeyAndByAModifier() throws {
        var m = try machine([.talk: "space*2"])
        _ = m.process(key(49), at: 0)
        _ = m.process(.keyUp(keyCode: 49), at: 0.1)
        _ = m.process(key(40), at: 0.15)
        _ = m.process(.keyUp(keyCode: 40), at: 0.18)
        _ = m.process(key(49), at: 0.2)
        XCTAssertEqual(m.process(.keyUp(keyCode: 49), at: 0.25).events, [], "reset by k")
        _ = m.process(.flagsChanged(keyCode: 55, modifiers: .command), at: 0.3)
        _ = m.process(.flagsChanged(keyCode: 55, modifiers: []), at: 0.31)
        _ = m.process(key(49), at: 0.35)
        XCTAssertEqual(m.process(.keyUp(keyCode: 49), at: 0.4).events, [], "reset by a modifier")
    }

    func testTwoChordsOneActiveAtATime() throws {
        var m = try machine([.dictate: "opt*2", .talk: "cmd*2"])
        _ = taps(&m, 2, from: 0)
        XCTAssertTrue(m.isHolding)
        let cmdDown = KeyInput.flagsChanged(keyCode: 55, modifiers: .command)
        let cmdUp = KeyInput.flagsChanged(keyCode: 55, modifiers: [])
        var out: [HoldEvent] = []
        for (i, input) in [cmdDown, cmdUp, cmdDown, cmdUp].enumerated() { out += m.handle(input, at: 1 + Double(i) * 0.1) }
        XCTAssertEqual(out, [], "a second chord waits while the first one is on")
    }

    private func key(_ code: UInt16, repeat r: Bool) -> KeyInput { .keyDown(keyCode: code, modifiers: [], isRepeat: r) }
}
