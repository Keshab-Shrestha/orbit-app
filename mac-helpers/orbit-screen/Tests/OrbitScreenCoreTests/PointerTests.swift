import XCTest

@testable import OrbitScreenCore

final class PointerTests: XCTestCase {
  // Primary 1440x900 at the origin; a taller display to its left at negative x.
  private let frames = [
    PointerRect(x: 0, y: 0, width: 1440, height: 900),
    PointerRect(x: -1920, y: 0, width: 1920, height: 1080),
  ]

  func testConversionOnPrimaryAndNegativeXDisplay() {
    let a = PointerMath.place(x: 100, y: 200, frames: frames)
    XCTAssertEqual(a?.screen, 0)
    XCTAssertEqual(a?.local, PointerPoint(x: 100, y: 700))
    let b = PointerMath.place(x: -100, y: 100, frames: frames)
    XCTAssertEqual(b?.screen, 1)
    XCTAssertEqual(b?.local, PointerPoint(x: 1820, y: 800))
    // Above the primary top edge: only the taller display reaches there.
    let c = PointerMath.place(x: -100, y: -100, frames: frames)
    XCTAssertEqual(c?.screen, 1)
    XCTAssertEqual(c?.local, PointerPoint(x: 1820, y: 1000))
  }
  func testPrimaryIsTheScreenAtTheOrigin() {
    XCTAssertEqual(PointerMath.primaryHeight(Array(frames.reversed())), 900)
  }
  func testClampWithin40PointsElseRefuse() {
    let near = PointerMath.place(x: 1460, y: 450, frames: frames)  // 20 pt right of primary
    XCTAssertEqual(near?.screen, 0)
    XCTAssertEqual(near?.x, 1439)
    XCTAssertNil(PointerMath.place(x: 1500, y: 450, frames: frames))  // 60 pt away
    XCTAssertNil(PointerMath.place(x: 0, y: 0, frames: []))
  }
  func testDurationClamp() {
    XCTAssertEqual(PointerMath.flightDuration(distance: 0, reduceMotion: false), 0.18)
    XCTAssertEqual(PointerMath.flightDuration(distance: 240, reduceMotion: false), 0.28, accuracy: 1e-9)
    XCTAssertEqual(PointerMath.flightDuration(distance: 1e9, reduceMotion: false), 0.45)
  }
  func testReduceMotionGivesZeroDuration() {
    XCTAssertEqual(PointerMath.flightDuration(distance: 0, reduceMotion: true), 0)
    XCTAssertEqual(PointerMath.flightDuration(distance: 900, reduceMotion: true), 0)
  }
  func testBendClamp() {
    XCTAssertEqual(PointerMath.bend(distance: 10), 6)
    XCTAssertEqual(PointerMath.bend(distance: 1000), 28)
    XCTAssertEqual(PointerMath.bend(distance: 200), 12, accuracy: 1e-9)
  }
  func testBezierEndpointsAndBend() {
    let a = PointerPoint(x: -300, y: 40)
    let b = PointerPoint(x: 800, y: 500)
    XCTAssertEqual(PointerMath.bezier(from: a, to: b, bend: 20, t: 0), a)
    XCTAssertEqual(PointerMath.bezier(from: a, to: b, bend: 20, t: 1), b)
    XCTAssertEqual(PointerMath.bezier(from: a, to: a, bend: 20, t: 0.5), a)
    let mid = PointerMath.bezier(from: a, to: b, bend: 20, t: 0.5)
    let straight = PointerMath.bezier(from: a, to: b, bend: 0, t: 0.5)
    XCTAssertNotEqual(mid, straight)
  }
  func testEasingMonotoneZeroToOne() {
    XCTAssertEqual(PointerMath.easeOutCubic(0), 0)
    XCTAssertEqual(PointerMath.easeOutCubic(1), 1)
    var last = -1.0
    for i in 0...100 {
      let v = PointerMath.easeOutCubic(Double(i) / 100)
      XCTAssertGreaterThanOrEqual(v, last)
      XCTAssertLessThanOrEqual(v, 1)
      last = v
    }
  }
  func testLabelPlacementStaysInsideAndUsesRoomiestSide() {
    let bounds = PointerRect(x: 0, y: 0, width: 1000, height: 800)
    let nearRight = PointerRect(x: 900, y: 400, width: 60, height: 40)
    let left = PointerMath.labelOrigin(target: nearRight, width: 200, height: 30, bounds: bounds)
    XCTAssertLessThan(left.x + 200, nearRight.x)
    let nearTop = PointerRect(x: 480, y: 770, width: 40, height: 20)
    let below = PointerMath.labelOrigin(target: nearTop, width: 200, height: 30, bounds: bounds)
    XCTAssertGreaterThanOrEqual(below.y, 8)
    XCTAssertLessThanOrEqual(below.y + 30, 792)
  }

  // MARK: protocol

  func testAcceptsValidPointerLines() throws {
    for text in [
      #"{"id":"p1","cmd":"pointer","x":10,"y":20.5,"kind":"move"}"#,
      #"{"id":"p1","cmd":"pointer","x":-10,"y":20,"kind":"click","w":80,"h":24}"#,
      #"{"id":"p1","cmd":"pointer","x":1,"y":2,"kind":"type"}"#,
      #"{"id":"p1","cmd":"pointer","x":1,"y":2,"kind":"point","label":"Settings is here","shape":"box","w":40,"h":40}"#,
      #"{"id":"p1","cmd":"pointer_hide"}"#,
    ] { XCTAssertNoThrow(try Command(line: text), text) }
    let r = try PointerRequest(fields: ["x": 1, "y": 2, "kind": "point"])
    XCTAssertEqual(r.shape, .ring)
  }
  func testRefusesBadPointerLines() {
    let long = String(repeating: "a", count: 61)
    for text in [
      #"{"id":"p1","cmd":"pointer","y":2,"kind":"move"}"#,
      #"{"id":"p1","cmd":"pointer","x":"1","y":2,"kind":"move"}"#,
      #"{"id":"p1","cmd":"pointer","x":NaN,"y":2,"kind":"move"}"#,
      #"{"id":"p1","cmd":"pointer","x":1e999,"y":2,"kind":"move"}"#,
      #"{"id":"p1","cmd":"pointer","x":true,"y":2,"kind":"move"}"#,
      #"{"id":"p1","cmd":"pointer","x":1,"y":2,"kind":"drag"}"#,
      #"{"id":"p1","cmd":"pointer","x":1,"y":2}"#,
      #"{"id":"p1","cmd":"pointer","x":1,"y":2,"kind":"move","label":"hi"}"#,
      "{\"id\":\"p1\",\"cmd\":\"pointer\",\"x\":1,\"y\":2,\"kind\":\"point\",\"label\":\"\(long)\"}",
      #"{"id":"p1","cmd":"pointer","x":1,"y":2,"kind":"point","label":"a\nb"}"#,
      #"{"id":"p1","cmd":"pointer","x":1,"y":2,"kind":"point","label":""}"#,
      #"{"id":"p1","cmd":"pointer","x":1,"y":2,"kind":"move","shape":"ring"}"#,
      #"{"id":"p1","cmd":"pointer","x":1,"y":2,"kind":"point","shape":"star"}"#,
      #"{"id":"p1","cmd":"pointer","x":1,"y":2,"kind":"point","w":4001}"#,
      #"{"id":"p1","cmd":"pointer","x":1,"y":2,"kind":"point","h":-1}"#,
      #"{"id":"p1","cmd":"pointer","x":1,"y":2,"kind":"move","speed":3}"#,
      #"{"id":"p1","cmd":"pointer_hide","x":1}"#,
    ] { XCTAssertThrowsError(try Command(line: text), text) }
  }
  func testLabelBoundaryAndSelftest() {
    XCTAssertTrue(PointerMath.isValidLabel(String(repeating: "a", count: 60)))
    XCTAssertFalse(PointerMath.isValidLabel("tab\there"))
    XCTAssertTrue(pointerSelfTest())
  }
}
