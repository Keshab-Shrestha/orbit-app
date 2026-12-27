import OrbitScreenCore
import XCTest

final class CompanionMotionTests: XCTestCase {
  func testTalkPhasesUseDistinctPoses() {
    XCTAssertEqual(CompanionVoicePhase.listening.pose(at: 0, reduceMotion: false), .listen)
    XCTAssertEqual(CompanionVoicePhase.thinking.pose(at: 0, reduceMotion: false), .think)
    XCTAssertEqual(CompanionVoicePhase.speaking.pose(at: 0, reduceMotion: false), .speak)
    XCTAssertEqual(CompanionVoicePhase.transcribing.pose(at: 0, reduceMotion: false), .stepLeft)
    XCTAssertEqual(CompanionVoicePhase.transcribing.pose(at: 0.13, reduceMotion: false), .stepRight)
  }

  func testIdleBlinkAndWalkReturnToDropPosition() {
    let idle = CompanionVoicePhase.ready
    XCTAssertEqual(idle.pose(at: 3.1, reduceMotion: false), .blink)
    XCTAssertEqual(idle.pose(at: 8.1, reduceMotion: false), .stepRight)
    XCTAssertGreaterThan(idle.offset(at: 8.5, reduceMotion: false).x, 0)
    XCTAssertTrue(idle.offset(at: 9.5, reduceMotion: false).mirrored)
    XCTAssertEqual(idle.pose(at: 10, reduceMotion: false), .idle)
    XCTAssertEqual(idle.offset(at: 10, reduceMotion: false).x, 0)
  }

  func testReduceMotionKeepsMeaningfulTalkPosesWithoutWalking() {
    XCTAssertEqual(CompanionVoicePhase.ready.pose(at: 8.1, reduceMotion: true), .idle)
    XCTAssertEqual(CompanionVoicePhase.speaking.pose(at: 0.45, reduceMotion: true), .speak)
    XCTAssertEqual(CompanionVoicePhase.transcribing.offset(at: 0.45, reduceMotion: true).x, 0)
  }

  func testButterflyFluttersAtIdleAndKeepsAListeningPose() {
    let ready = CompanionVoicePhase.ready
    XCTAssertEqual(ready.pose(at: 0, reduceMotion: false, locomotion: .flutter), .stepLeft)
    XCTAssertEqual(ready.pose(at: 0.2, reduceMotion: false, locomotion: .flutter), .stepRight)
    XCTAssertGreaterThan(ready.offset(at: 0, reduceMotion: false, locomotion: .flutter).y, 0)
    XCTAssertEqual(ready.pose(at: 0.2, reduceMotion: true, locomotion: .flutter), .idle)
    XCTAssertEqual(CompanionVoicePhase.listening.pose(at: 0.2, reduceMotion: false, locomotion: .flutter), .listen)
  }

  func testCaterpillarAlternatesInchingPosesWithoutBouncing() {
    let active = CompanionVoicePhase.transcribing
    XCTAssertEqual(active.pose(at: 0.1, reduceMotion: false, locomotion: .inch), .stepLeft)
    XCTAssertEqual(active.pose(at: 0.3, reduceMotion: false, locomotion: .inch), .stepRight)
    let offset = active.offset(at: 0.3, reduceMotion: false, locomotion: .inch)
    XCTAssertGreaterThan(offset.x, 0)
    XCTAssertEqual(offset.y, 0)
  }

  func testEveryCompanionHasItsOwnIdleGesture() {
    let signatures = CompanionGesture.allCases.map { gesture in
      [8.3, 8.9, 9.5].map { gesture.frame(phase: .ready, at: $0, reduceMotion: false) }
    }
    for (index, signature) in signatures.enumerated() {
      XCTAssertTrue(signature.allSatisfy { $0 != nil })
      XCTAssertFalse(signatures[..<index].contains(signature))
    }
  }

  func testGesturesYieldToVoiceActivityAndReduceMotion() {
    for gesture in CompanionGesture.allCases {
      XCTAssertNil(gesture.frame(phase: .ready, at: 9, reduceMotion: true))
      XCTAssertNil(gesture.frame(phase: .ready, at: 10, reduceMotion: false))
      for phase: CompanionVoicePhase in [.preparing, .listening, .transcribing, .thinking, .speaking] {
        XCTAssertNil(gesture.frame(phase: phase, at: 9, reduceMotion: false))
      }
    }
  }
}
