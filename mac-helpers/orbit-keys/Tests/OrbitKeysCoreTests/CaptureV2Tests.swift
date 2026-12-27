import XCTest
@testable import OrbitKeysCore

/// Capture modes hold, tap and auto, with taps, notices and refusals (ADR-041).
/// Key codes: 58 left opt, 61 right opt, 55 left cmd, 54 right cmd, 56 left shift, 59 left ctrl, 63 fn, 49 space, 40 k, 38 j.
final class CaptureV2Tests: XCTestCase {
    private func flags(_ code: UInt16, _ mods: Modifiers) -> KeyInput { .flagsChanged(keyCode: code, modifiers: mods) }
    private func down(_ code: UInt16) -> KeyInput { .keyDown(keyCode: code, modifiers: [], isRepeat: false) }
    private let optDown = KeyInput.flagsChanged(keyCode: 58, modifiers: .option)
    private let optUp = KeyInput.flagsChanged(keyCode: 58, modifiers: [])

    /// Feeds (input, time) pairs; returns the final outcome (nil if none), then every notice in order.
    private func feed(_ r: inout ChordRecorder, _ steps: [(KeyInput, Double)]) -> (CaptureOutcome?, [CaptureNotice]) {
        var outcome: CaptureOutcome?
        var notices: [CaptureNotice] = []
        for (input, t) in steps {
            if let o = r.handle(input, at: t) { outcome = o }
            notices += r.takeNotices()
        }
        return (outcome, notices)
    }

    /// `count` taps of option from `t`, `press` long, `gap` apart. Returns the steps and the last release time.
    private func optTaps(_ count: Int, from t: Double, press: Double = 0.1, gap: Double = 0.1) -> ([(KeyInput, Double)], Double) {
        var steps: [(KeyInput, Double)] = []
        var now = t
        for _ in 0..<count { steps.append((optDown, now)); now += press; steps.append((optUp, now)); now += gap }
        return (steps, now - gap)
    }

    // MARK: - hold mode

    func testHoldRecordsThePeakSetAndEndsOnTheFirstRelease() {
        var r = ChordRecorder(startedAt: 0, mode: .hold)
        let (o, _) = feed(&r, [(flags(63, .function), 0), (down(49), 0.1), (down(40), 0.2), (.keyUp(keyCode: 49), 0.3), (.keyUp(keyCode: 40), 0.4)])
        XCTAssertEqual(o, .captured("fn+k+space"), "the peak, not what was left after the first release")
    }

    func testHoldKeepsTheSetInAnyPressOrder() {
        var a = ChordRecorder(startedAt: 0, mode: .hold)
        var b = ChordRecorder(startedAt: 0, mode: .hold)
        let oa = feed(&a, [(down(40), 0), (flags(54, .command), 0.1), (flags(61, [.command, .option]), 0.2), (.keyUp(keyCode: 40), 0.3)]).0
        let ob = feed(&b, [(flags(61, .option), 0), (down(40), 0.1), (flags(54, [.option, .command]), 0.2), (flags(54, .option), 0.3)]).0
        XCTAssertEqual(oa, .captured("rightOpt+rightCmd+k"))
        XCTAssertEqual(ob, oa)
    }

    func testHoldSingleQuickKeyIsRecordedAsAHold() {
        var r = ChordRecorder(startedAt: 0, mode: .hold)
        XCTAssertEqual(feed(&r, [(optDown, 0), (optUp, 0.05)]).0, .captured("leftOpt"))
    }

    func testFifthTokenIsIgnoredWithANotice() {
        var r = ChordRecorder(startedAt: 0, mode: .hold)
        let steps: [(KeyInput, Double)] = [(flags(59, .control), 0), (flags(58, [.control, .option]), 0.1), (flags(56, [.control, .option, .shift]), 0.2),
                                           (flags(55, [.control, .option, .shift, .command]), 0.3), (down(49), 0.4), (.keyUp(keyCode: 49), 0.5),
                                           (flags(55, [.control, .option, .shift]), 0.6)]
        let (o, notices) = feed(&r, steps)
        XCTAssertEqual(notices, [.tooMany])
        XCTAssertEqual(o, .captured("leftCtrl+leftOpt+leftShift+leftCmd"), "the 5th press changed nothing")
        XCTAssertEqual(ChordRecorder.maxTapCount, 6)
    }

    func testBothSidesCountAsOneTokenInTheLimit() {
        var r = ChordRecorder(startedAt: 0, mode: .hold)
        let steps: [(KeyInput, Double)] = [(flags(55, .command), 0), (flags(54, .command), 0.1), (flags(59, [.command, .control]), 0.2),
                                           (flags(58, [.command, .control, .option]), 0.3), (down(49), 0.4), (.keyUp(keyCode: 49), 0.5)]
        let (o, notices) = feed(&r, steps)
        XCTAssertEqual(notices, [])
        XCTAssertEqual(o, .captured("leftCtrl+leftOpt+cmd+space"))
    }

    func testEveryHoldResultParses() throws {
        var r = ChordRecorder(startedAt: 0, mode: .hold)
        guard case .captured(let text) = try XCTUnwrap(feed(&r, [(down(40), 0), (down(38), 0.1), (down(49), 0.2), (.keyUp(keyCode: 40), 0.3)]).0) else { return XCTFail() }
        XCTAssertEqual(text, "j+k+space")
        XCTAssertEqual(try ChordParser.parse(text).canonicalString, text)
    }

    // MARK: - tap mode

    func testTapCountsAndEndsAfter700ms() {
        var r = ChordRecorder(startedAt: 0, mode: .tap)
        let (steps, last) = optTaps(3, from: 1)
        let (o, notices) = feed(&r, steps)
        XCTAssertNil(o)
        XCTAssertEqual(notices, [.tap(count: 1, token: "leftOpt"), .tap(count: 2, token: "leftOpt"), .tap(count: 3, token: "leftOpt")])
        XCTAssertNil(r.tick(at: last + 0.699))
        XCTAssertEqual(r.tick(at: last + 0.7), .captured("leftOpt*3"))
        XCTAssertEqual(r.nextDeadline, r.deadline)
    }

    func testNextDeadlineFollowsTheTapEnd() {
        var r = ChordRecorder(startedAt: 0, mode: .tap)
        XCTAssertEqual(r.nextDeadline, 15)
        _ = feed(&r, [(optDown, 1), (optUp, 1.1)])
        XCTAssertEqual(r.nextDeadline, 1.1 + 0.7, accuracy: 1e-9)
        _ = r.handle(optDown, at: 1.5)
        XCTAssertEqual(r.nextDeadline, 15, "a new press stops the end timer")
    }

    func testLongLastPressMakesTapHold() {
        var r = ChordRecorder(startedAt: 0, mode: .tap)
        var (steps, last) = optTaps(2, from: 1)
        steps += [(optDown, last + 0.1), (optUp, last + 0.1 + 0.4)]
        let (_, notices) = feed(&r, steps)
        XCTAssertEqual(notices.last, .tap(count: 3, token: "leftOpt"))
        XCTAssertEqual(r.tick(at: last + 0.5 + 0.7), .captured("leftOpt*3+hold"))
    }

    func testLongFirstPressCountsNothing() {
        var r = ChordRecorder(startedAt: 0, mode: .tap)
        let (o, notices) = feed(&r, [(optDown, 1), (optUp, 1.5)])
        XCTAssertNil(o)
        XCTAssertEqual(notices, [])
        XCTAssertNil(r.tick(at: 5), "nothing to end, only the 15 s limit")
    }

    func testDifferentTokenResetsTheCountToZero() {
        var r = ChordRecorder(startedAt: 0, mode: .tap)
        let (steps, last) = optTaps(2, from: 1)
        let (_, notices) = feed(&r, steps + [(.flagsChanged(keyCode: 61, modifiers: .option), last + 0.1), (.flagsChanged(keyCode: 61, modifiers: []), last + 0.2)])
        XCTAssertEqual(notices, [.tap(count: 1, token: "leftOpt"), .tap(count: 2, token: "leftOpt"), .tap(count: 0, token: "rightOpt"), .tap(count: 1, token: "rightOpt")])
    }

    func testTapGapAndPressEdgesInCapture() {
        var r = ChordRecorder(startedAt: 0, mode: .tap)
        // 349 ms gap continues, 350 ms starts again.
        _ = feed(&r, [(optDown, 1), (optUp, 1.1), (optDown, 1.1 + 0.349), (optUp, 1.6)])
        XCTAssertEqual(r.tick(at: 1.6 + 0.7), .captured("leftOpt*2"))
        var s = ChordRecorder(startedAt: 0, mode: .tap)
        let (_, notices) = feed(&s, [(optDown, 1), (optUp, 1.1), (optDown, 1.1 + 0.35), (optUp, 1.6)])
        XCTAssertEqual(notices, [.tap(count: 1, token: "leftOpt"), .tap(count: 1, token: "leftOpt")])
        // A 299 ms press is a tap; a 300 ms press is a long press.
        var u = ChordRecorder(startedAt: 0, mode: .tap)
        XCTAssertEqual(feed(&u, [(optDown, 1), (optUp, 1.299)]).1, [.tap(count: 1, token: "leftOpt")])
        var v = ChordRecorder(startedAt: 0, mode: .tap)
        XCTAssertEqual(feed(&v, [(optDown, 1), (optUp, 1.3)]).1, [])
    }

    func testSingleTapIsRefusedInTapMode() {
        var r = ChordRecorder(startedAt: 0, mode: .tap)
        _ = feed(&r, [(optDown, 1), (optUp, 1.1)])
        XCTAssertEqual(r.tick(at: 1.8), .refused("capture_single_tap"))
    }

    func testSeventhTapIsIgnoredWithANotice() {
        var r = ChordRecorder(startedAt: 0, mode: .tap)
        let (steps, last) = optTaps(7, from: 1)
        let (_, notices) = feed(&r, steps)
        XCTAssertEqual(notices.suffix(1), [.tooMany])
        XCTAssertEqual(r.tick(at: last + 0.7), .captured("leftOpt*6"))
    }

    func testKeyTapCaptures() {
        var r = ChordRecorder(startedAt: 0, mode: .tap)
        _ = feed(&r, [(down(49), 1), (.keyUp(keyCode: 49), 1.1), (down(49), 1.2), (.keyUp(keyCode: 49), 1.3)])
        XCTAssertEqual(r.tick(at: 2.0), .captured("space*2"))
    }

    func testTapResultParses() throws {
        var r = ChordRecorder(startedAt: 0, mode: .tap)
        let (steps, last) = optTaps(3, from: 1)
        _ = feed(&r, steps)
        guard case .captured(let text) = try XCTUnwrap(r.tick(at: last + 0.7)) else { return XCTFail() }
        XCTAssertEqual(try ChordParser.parse(text).tapCount, 3)
    }

    // MARK: - auto mode

    func testAutoTwoTokensAtOnceIsAHold() {
        var r = ChordRecorder(startedAt: 0)
        XCTAssertEqual(feed(&r, [(flags(63, .function), 1), (down(49), 1.05), (.keyUp(keyCode: 49), 1.1)]).0, .captured("fn+space"), "even when quick")
    }

    func testAutoSingleTokenHeld300msIsAHold() {
        var r = ChordRecorder(startedAt: 0)
        XCTAssertEqual(feed(&r, [(optDown, 1), (optUp, 1.3)]).0, .captured("leftOpt"))
        var s = ChordRecorder(startedAt: 0)
        let (o, notices) = feed(&s, [(optDown, 1), (optUp, 1.299)])
        XCTAssertNil(o, "299 ms is a tap")
        XCTAssertEqual(notices, [.tap(count: 1, token: "leftOpt")])
    }

    func testAutoSwitchesToTapCountingAndEndsAsTap() {
        var r = ChordRecorder(startedAt: 0)
        let (steps, last) = optTaps(3, from: 1)
        let (o, notices) = feed(&r, steps)
        XCTAssertNil(o)
        XCTAssertEqual(notices.map { if case .tap(let c, _) = $0 { c } else { -1 } }, [1, 2, 3])
        XCTAssertEqual(r.tick(at: last + 0.7), .captured("leftOpt*3"))
    }

    func testAutoTapWithLongLastPressIsTapHold() {
        var r = ChordRecorder(startedAt: 0)
        var (steps, last) = optTaps(2, from: 1)
        steps += [(optDown, last + 0.1), (optUp, last + 0.6)]
        _ = feed(&r, steps)
        XCTAssertEqual(r.tick(at: last + 0.6 + 0.7), .captured("leftOpt*3+hold"))
    }

    func testAutoSingleTapStaysSingleIsRefused() {
        var r = ChordRecorder(startedAt: 0)
        _ = feed(&r, [(optDown, 1), (optUp, 1.1)])
        XCTAssertNil(r.tick(at: 1.79))
        XCTAssertEqual(r.tick(at: 1.8), .refused("capture_single_tap"))
        // The recorder is ready again after a refusal.
        XCTAssertEqual(feed(&r, [(optDown, 2), (optUp, 2.5)]).0, .captured("leftOpt"))
    }

    func testAutoPlainKeyTapIsRefusedUntilTappedAgain() {
        var r = ChordRecorder(startedAt: 0)
        _ = feed(&r, [(down(6), 1), (.keyUp(keyCode: 6), 1.1)])
        XCTAssertEqual(r.tick(at: 1.8), .refused("capture_single_tap"))
    }

    // MARK: - shared rules

    func testEscCancelsInEveryMode() {
        for mode in [CaptureMode.auto, .hold, .tap] {
            var r = ChordRecorder(startedAt: 0, mode: mode)
            XCTAssertEqual(feed(&r, [(optDown, 1), (down(KeyCodes.escape), 1.1)]).0, .cancelled, "\(mode)")
        }
    }

    func testTimeoutStillCancelsAfter15SecondsEvenMidTap() {
        var r = ChordRecorder(startedAt: 0, mode: .tap)
        _ = feed(&r, [(optDown, 14.8), (optUp, 14.9)])
        XCTAssertEqual(r.tick(at: 15), .cancelled)
    }

    func testResetInAutoModeForgetsTheTapCount() {
        var r = ChordRecorder(startedAt: 0)
        _ = feed(&r, [(optDown, 1), (optUp, 1.1)])
        _ = r.handle(.reset, at: 1.2)
        XCTAssertNil(r.tick(at: 2), "nothing pending after a reset")
    }

    func testEchoShowsTheTapTokenWhileHeld() {
        var r = ChordRecorder(startedAt: 0, mode: .tap)
        _ = r.handle(optDown, at: 1)
        XCTAssertEqual(r.pressed, ["leftOpt"])
        _ = r.handle(optUp, at: 1.1)
        XCTAssertEqual(r.pressed, [])
    }

    func testCaptureTapEncodesWithTokenAndCount() {
        XCTAssertEqual(Codec.encode(.captureTap(count: 0, token: "rightOpt")), #"{"count":0,"event":"captureTap","token":"rightOpt"}"#)
    }
}
