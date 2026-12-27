import XCTest
@testable import OrbitKeysCore

/// Simulated events, one second apart in `run` and `echo` (so every press is a hold, not a tap).
/// Key codes: 54 right cmd, 55 left cmd, 61 right opt, 58 left opt, 59 left ctrl, 63 fn, 49 space, 6 z.
/// Capture modes and taps: `CaptureV2Tests`.
final class ChordRecorderTests: XCTestCase {
    private func flags(_ code: UInt16, _ mods: Modifiers) -> KeyInput { .flagsChanged(keyCode: code, modifiers: mods) }
    private func run(_ inputs: [KeyInput]) -> [CaptureOutcome] {
        var r = ChordRecorder(startedAt: 0)
        return inputs.enumerated().compactMap { r.handle($1, at: Double($0)) }
    }

    func testModifierOnlyHoldCapturesOnRelease() {
        let out = run([flags(54, .command), flags(61, [.command, .option]), flags(61, .command), flags(54, [])])
        XCTAssertEqual(out, [.captured("rightOpt+rightCmd")])
    }

    func testLeftSidesAndOrderAreStable() {
        let out = run([flags(58, .option), flags(59, [.option, .control]), flags(59, .option), flags(58, [])])
        XCTAssertEqual(out, [.captured("leftCtrl+leftOpt")])
    }

    func testBothSidesMeanEitherSide() {
        let out = run([flags(55, .command), flags(54, .command), flags(54, .command), flags(55, [])])
        XCTAssertEqual(out, [.captured("cmd")])
    }

    func testFnAloneHasNoSide() {
        XCTAssertEqual(run([flags(63, .function), flags(63, [])]), [.captured("fn")])
    }

    func testKeyedChordEndsOnKeyUp() {
        let out = run([flags(59, .control), flags(58, [.control, .option]),
                       .keyDown(keyCode: 49, modifiers: [.control, .option], isRepeat: false), .keyUp(keyCode: 49)])
        XCTAssertEqual(out, [.captured("leftCtrl+leftOpt+space")])
    }

    func testKeyedChordEndsWhenLastModifierGoesFirst() {
        let out = run([flags(55, .command), .keyDown(keyCode: 6, modifiers: .command, isRepeat: false), flags(55, []), .keyUp(keyCode: 6)])
        XCTAssertEqual(out, [.captured("leftCmd+z")])
    }

    func testPlainKeyWithNoModifierIsAHoldNow() {
        XCTAssertEqual(run([.keyDown(keyCode: 6, modifiers: [], isRepeat: false), .keyUp(keyCode: 6)]), [.captured("z")])
    }

    func testRepeatsAreIgnoredAndASecondKeyJoinsTheChord() {
        let out = run([flags(55, .command), .keyDown(keyCode: 6, modifiers: .command, isRepeat: false),
                       .keyDown(keyCode: 6, modifiers: .command, isRepeat: true),
                       .keyDown(keyCode: 49, modifiers: .command, isRepeat: false), .keyUp(keyCode: 49), .keyUp(keyCode: 6)])
        XCTAssertEqual(out, [.captured("leftCmd+space+z")], "any number of keys, ends on the first release")
    }

    func testEscCancels() {
        XCTAssertEqual(run([flags(55, .command), .keyDown(keyCode: KeyCodes.escape, modifiers: .command, isRepeat: false)]), [.cancelled])
    }

    func testTimeoutCancelsAfter15Seconds() {
        var r = ChordRecorder(startedAt: 100)
        XCTAssertNil(r.tick(at: 114.9))
        XCTAssertEqual(r.tick(at: 115), .cancelled)
        XCTAssertEqual(r.deadline, 115)
    }

    func testResetForgetsHeldKeys() {
        var r = ChordRecorder(startedAt: 0)
        XCTAssertNil(r.handle(flags(55, .command), at: 0))
        XCTAssertNil(r.handle(.reset, at: 1))
        XCTAssertNil(r.handle(flags(55, []), at: 2), "a stray release after a reset captures nothing")
    }

    func testStaleReleaseBeforeAnyPressIsIgnored() {
        XCTAssertEqual(run([flags(55, []), flags(54, .command), flags(54, [])]), [.captured("rightCmd")])
    }

    func testEveryCapturedChordParses() throws {
        let streams: [[KeyInput]] = [
            [flags(54, .command), flags(61, [.command, .option]), flags(61, .command), flags(54, [])],
            [flags(63, .function), flags(63, [])],
            [flags(59, .control), flags(58, [.control, .option]), .keyDown(keyCode: 49, modifiers: [.control, .option], isRepeat: false), .keyUp(keyCode: 49)],
        ]
        for stream in streams {
            guard case .captured(let chord) = try XCTUnwrap(run(stream).first) else { return XCTFail() }
            XCTAssertNoThrow(try ChordParser.parse(chord), chord)
        }
    }

    func testCodecForCaptureCommandsAndEvents() throws {
        XCTAssertEqual(try Codec.decode(#"{"cmd":"captureChord"}"#).get(), .captureChord(mode: .auto))
        XCTAssertEqual(try Codec.decode(#"{"cmd":"cancelCapture"}"#).get(), .cancelCapture)
        XCTAssertEqual(Codec.encode(.captured(chord: "rightCmd+rightOpt")), #"{"chord":"rightCmd+rightOpt","event":"captured"}"#)
        XCTAssertEqual(Codec.encode(.captureCancelled), #"{"event":"captureCancelled"}"#)
    }

    // MARK: - Live echo (ADR-039)

    private func echo(_ inputs: [KeyInput]) -> [[String]] {
        var r = ChordRecorder(startedAt: 0)
        return inputs.enumerated().map { i, input in _ = r.handle(input, at: Double(i)); return r.pressed }
    }

    func testPressedEchoFollowsHeldKeysInCanonicalOrder() {
        let steps = echo([flags(54, .command), flags(61, [.command, .option]), flags(61, .command), flags(54, [])])
        XCTAssertEqual(steps, [["rightCmd"], ["rightOpt", "rightCmd"], [], []], "the capture ends on the first release")
    }

    func testPressedEchoShowsTheKeyWhileItIsDown() {
        let steps = echo([flags(59, .control), flags(58, [.control, .option]),
                          .keyDown(keyCode: 49, modifiers: [.control, .option], isRepeat: false), .keyUp(keyCode: 49)])
        XCTAssertEqual(steps, [["leftCtrl"], ["leftCtrl", "leftOpt"], ["leftCtrl", "leftOpt", "space"], []])
    }

    func testBothSidesEchoWithoutSide() {
        XCTAssertEqual(echo([flags(55, .command), flags(54, .command)]), [["leftCmd"], ["cmd"]])
    }

    func testFnIsKeptWhenAKeyIsInTheChord() {
        // Fn comes from flags events only, so `fn` in a chord with a key means Fn really was held (ADR-041).
        let stream: [KeyInput] = [flags(63, .function), flags(59, [.function, .control]),
                                  .keyDown(keyCode: 123, modifiers: [.function, .control], isRepeat: false), .keyUp(keyCode: 123)]
        XCTAssertEqual(run(stream), [.captured("leftCtrl+fn+left")])
        XCTAssertEqual(echo(Array(stream.prefix(3))), [["fn"], ["leftCtrl", "fn"], ["leftCtrl", "fn", "left"]])
    }

    func testFnPlusKeyIsCapturedWithFnHeld() {
        XCTAssertEqual(run([flags(63, .function), .keyDown(keyCode: 96, modifiers: .function, isRepeat: false), .keyUp(keyCode: 96), flags(63, [])]),
                       [.captured("fn+f5")])
    }

    func testAnArrowKeyAloneIsNotFn() {
        // The arrow key event carries the Fn bit but there is no flags event: no fn in the chord.
        XCTAssertEqual(run([.keyDown(keyCode: 123, modifiers: .function, isRepeat: false), .keyUp(keyCode: 123)]), [.captured("left")])
    }

    func testNewEventsEncode() {
        XCTAssertEqual(Codec.encode(.captureReady), #"{"event":"captureReady"}"#)
        XCTAssertEqual(Codec.encode(.capturePressed(keys: ["rightOpt", "rightCmd"])), #"{"event":"capturePressed","keys":["rightOpt","rightCmd"]}"#)
        XCTAssertEqual(Codec.encode(.capturePressed(keys: [])), #"{"event":"capturePressed","keys":[]}"#)
    }

    // MARK: - Throttle

    func testThrottleSendsChangesAtMost60PerSecondAndKeepsTheLast() {
        var t = PressedThrottle()
        XCTAssertNil(t.offer([], at: 0), "nothing held at the start is not news")
        XCTAssertEqual(t.offer(["cmd"], at: 1.0), ["cmd"])
        XCTAssertNil(t.offer(["cmd"], at: 1.001), "same keys")
        XCTAssertNil(t.offer(["cmd", "opt"], at: 1.002), "too soon")
        XCTAssertEqual(t.pending, ["cmd", "opt"])
        XCTAssertNil(t.flush(at: 1.005))
        XCTAssertEqual(t.pendingDeadline!, 1.0 + PressedThrottle.minGap, accuracy: 1e-9)
        XCTAssertEqual(t.flush(at: 1.02), ["cmd", "opt"])
        XCTAssertNil(t.pending)
    }

    func testThrottleDropsAPendingChangeThatReturnsToTheSentValue() {
        var t = PressedThrottle()
        XCTAssertEqual(t.offer(["cmd"], at: 1.0), ["cmd"])
        XCTAssertNil(t.offer(["cmd", "opt"], at: 1.001))
        XCTAssertNil(t.offer(["cmd"], at: 1.002))
        XCTAssertNil(t.flush(at: 1.03), "the person is back where the page already is")
    }
}
