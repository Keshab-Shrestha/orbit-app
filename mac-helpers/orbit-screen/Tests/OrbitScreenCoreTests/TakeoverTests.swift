import XCTest

@testable import OrbitScreenCore

final class TakeoverTests: XCTestCase {
  private let hardware = SourceFacts(pid: 0, stateID: 1, userData: 0)

  // MARK: classifier

  func testOnlyHardwareFactsArePhysical() {
    XCTAssertTrue(TakeoverClassifier.isPhysical(hardware))
    let table: [(String, SourceFacts)] = [
      ("driver child pid", SourceFacts(pid: 4242, stateID: 1, userData: 0)),
      ("this helper's pid", SourceFacts(pid: 1, stateID: 1, userData: 0)),
      ("private source state", SourceFacts(pid: 0, stateID: -1, userData: 0)),
      ("combined session source", SourceFacts(pid: 0, stateID: 0, userData: 0)),
      ("marked by the poster", SourceFacts(pid: 0, stateID: 1, userData: 77)),
      ("every field wrong", SourceFacts(pid: 9, stateID: 0, userData: 1)),
    ]
    for (name, facts) in table { XCTAssertFalse(TakeoverClassifier.isPhysical(facts), name) }
  }

  func testCountingKinds() {
    XCTAssertEqual(TakeoverClassifier.kind(of: .keyDown), .key)
    XCTAssertEqual(TakeoverClassifier.kind(of: .flagsChanged), .key)
    XCTAssertEqual(TakeoverClassifier.kind(of: .mouseDown(.right)), .mouse)
    XCTAssertEqual(TakeoverClassifier.kind(of: .scroll), .scroll)
    XCTAssertNil(TakeoverClassifier.kind(of: .mouseUp(.left)))
    XCTAssertNil(TakeoverClassifier.kind(of: .mouseMoved))
    XCTAssertNil(TakeoverClassifier.kind(of: .other))
  }

  func testModifierMustGoDown() {
    let shift: UInt64 = 0x2_0000
    let caps: UInt64 = 0x1_0000
    XCTAssertTrue(ModifierBits.gained(from: 0, to: shift))
    XCTAssertFalse(ModifierBits.gained(from: shift, to: 0), "a release is not a takeover")
    XCTAssertFalse(ModifierBits.gained(from: 0, to: caps), "Caps Lock is left out")
    XCTAssertTrue(ModifierBits.gained(from: shift, to: shift | 0x10_0000))
  }

  // MARK: gate

  private func armed(at now: Double = 0) -> TakeoverGate {
    var gate = TakeoverGate()
    gate.arm(at: now)
    return gate
  }
  private func event(_ input: InputClass, physical: Bool = true, modifierDown: Bool = false, inOrbit: Bool = false)
    -> Observation
  { Observation(input: input, physical: physical, modifierDown: modifierDown, inOrbit: inOrbit) }

  func testNothingFiresBeforeArm() {
    var gate = TakeoverGate()
    XCTAssertNil(gate.observe(event(.keyDown), at: 5))
    gate.arm(at: 5)
    gate.disarm()
    XCTAssertNil(gate.observe(event(.keyDown), at: 9))
  }

  func testStartGraceIs300ms() {
    var gate = armed(at: 10)
    XCTAssertNil(gate.observe(event(.keyDown), at: 10.299))
    XCTAssertEqual(gate.observe(event(.keyDown), at: 10.300), .key)
  }

  func testAgentGraceIs150msAfterEachAgentInput() {
    var gate = armed()
    gate.agentInput(at: 5)
    XCTAssertNil(gate.observe(event(.mouseDown(.left)), at: 5.149))
    gate.agentInput(at: 5.2)  // each input opens a new window
    XCTAssertNil(gate.observe(event(.mouseDown(.left)), at: 5.34))
    XCTAssertEqual(gate.observe(event(.mouseDown(.left)), at: 5.36), .mouse)
  }

  func testSyntheticEventsNeverFire() {
    var gate = armed()
    for input in [InputClass.keyDown, .flagsChanged, .mouseDown(.left), .scroll] {
      XCTAssertNil(gate.observe(event(input, physical: false, modifierDown: true), at: 1))
    }
    XCTAssertFalse(gate.fired)
  }

  func testEachCountingEventGivesItsKindOnce() {
    for (input, kind) in [(InputClass.keyDown, TakeoverKind.key), (.mouseDown(.other), .mouse), (.scroll, .scroll)] {
      var gate = armed()
      XCTAssertEqual(gate.observe(event(input), at: 1), kind)
      XCTAssertNil(gate.observe(event(input), at: 2), "once")
      gate.arm(at: 3)  // a new watch can fire again
      XCTAssertEqual(gate.observe(event(input), at: 4), kind)
    }
  }

  func testKeyUpAndMouseUpDoNotCount() {
    var gate = armed()
    XCTAssertNil(gate.observe(event(.mouseUp(.left)), at: 1))
    XCTAssertNil(gate.observe(event(.other), at: 1))
    XCTAssertNil(gate.observe(event(.flagsChanged, modifierDown: false), at: 1), "a modifier release")
    XCTAssertEqual(gate.observe(event(.flagsChanged, modifierDown: true), at: 1), .key)
  }

  func testPointerMovementNeverCountsHoweverFar() {
    var gate = armed()
    for step in 0..<50 {
      XCTAssertNil(gate.observe(event(.mouseMoved), at: 1 + Double(step) * 0.01))
    }
    XCTAssertFalse(gate.fired)
  }

  func testInputInOrbitNeverCountsButTheSameInputElsewhereDoes() {
    var gate = armed()
    for input in [InputClass.keyDown, .flagsChanged, .mouseDown(.left), .scroll] {
      XCTAssertNil(gate.observe(event(input, modifierDown: true, inOrbit: true), at: 1))
    }
    XCTAssertFalse(gate.fired)
    XCTAssertEqual(gate.observe(event(.keyDown), at: 2), .key)
  }

  // MARK: held input

  func testTrackerKeepsOnlyButtonsAndModifierBits() {
    var tracker = HeldInputTracker()
    XCTAssertTrue(tracker.plan(.tracked).isEmpty)
    tracker.observe(.mouseDown(.left), flags: 0)
    tracker.observe(.mouseDown(.other), flags: 0)
    tracker.observe(.mouseUp(.other), flags: 0)
    tracker.observe(.flagsChanged, flags: 0x10_0000 | 0x1_0000)  // command and caps lock
    tracker.observe(.keyDown, flags: 0x10_0000)  // a plain key changes nothing
    XCTAssertEqual(tracker.plan(.tracked), ReleasePlan(buttons: [.left], clearModifiers: true))
    tracker.observe(.mouseUp(.left), flags: 0)
    tracker.observe(.flagsChanged, flags: 0)
    XCTAssertTrue(tracker.plan(.tracked).isEmpty, "the agent released everything itself")
  }

  func testAllScopeReleasesEverythingAndResetForgets() {
    var tracker = HeldInputTracker()
    XCTAssertEqual(
      tracker.plan(.all), ReleasePlan(buttons: [.left, .right, .other], clearModifiers: true))
    tracker.observe(.mouseDown(.right), flags: 0)
    tracker.reset()
    XCTAssertTrue(tracker.plan(.tracked).isEmpty)
  }

  // MARK: protocol and self-test

  func testNewCommandsAreAllowlistedWithStrictFields() throws {
    XCTAssertEqual(try Command(line: #"{"id":"a","cmd":"agent_input"}"#).name, "agent_input")
    XCTAssertEqual(try Command(line: #"{"id":"a","cmd":"takeover_watch","on":true}"#).name, "takeover_watch")
    XCTAssertEqual(
      try Command(line: #"{"id":"a","cmd":"release_held_input","scope":"all"}"#).name, "release_held_input")
    for line in [
      #"{"id":"a","cmd":"takeover_watch"}"#,
      #"{"id":"a","cmd":"takeover_watch","on":1}"#,
      #"{"id":"a","cmd":"release_held_input"}"#,
      #"{"id":"a","cmd":"release_held_input","scope":"every"}"#,
      #"{"id":"a","cmd":"release_held_input","scope":"all","key":53}"#,
      #"{"id":"a","cmd":"agent_input","text":"x"}"#,
    ] { XCTAssertThrowsError(try Command(line: line), line) }
  }

  func testSelfTestPasses() { XCTAssertTrue(takeoverSelfTest()) }
}
