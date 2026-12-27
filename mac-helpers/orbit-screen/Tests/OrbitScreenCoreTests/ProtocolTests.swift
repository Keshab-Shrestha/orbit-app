import XCTest

@testable import OrbitScreenCore

final class ProtocolTests: XCTestCase {
  func testReadOnlyAllowlist() throws {
    for name in ["status", "heartbeat", "requestPermissions", "disarm", "quit"] {
      XCTAssertEqual(try Command(line: "{\"id\":\"r1\",\"cmd\":\"\(name)\"}").name, name)
    }
    for name in ["click", "type", "paste", "scroll", "press", "open", "performAXAction"] {
      XCTAssertThrowsError(try Command(line: "{\"id\":\"r1\",\"cmd\":\"\(name)\"}"))
    }
  }
  func testRejectsExtraFieldsAndInvalidIdentity() throws {
    for line in [
      #"{"id":"a","cmd":"look","pid":true,"bundle_id":"test"}"#,
      #"{"id":"a","cmd":"look","pid":1.5,"bundle_id":"test"}"#,
      #"{"id":"a","cmd":"look","pid":-1,"bundle_id":"test"}"#,
      #"{"id":"a","cmd":"look","pid":42,"bundle_id":"test","window_id":false}"#,
      #"{"id":"a","cmd":"capture","pid":42,"bundle_id":"test"}"#,
      #"{"id":"a","cmd":"status","text":"secret"}"#,
      #"{"id":"a\nb","cmd":"status"}"#,
    ] { XCTAssertThrowsError(try Command(line: line), line) }
    XCTAssertThrowsError(try Command(line: String(repeating: "a", count: 8193)))
    XCTAssertEqual(
      try Command(line: #"{"id":"a","cmd":"capture","pid":42,"bundle_id":"test","window_id":1}"#)
        .name, "capture")
  }
  func testSecureSubrolesAndMetadataPreventValueReads() {
    XCTAssertTrue(
      ReadPrivacy.isSecret(role: "AXTextField", subrole: "AXSecureTextField", metadata: ""))
    XCTAssertTrue(ReadPrivacy.isSecret(role: "AXTextArea", subrole: "", metadata: "ＰＡＳＳＷＯＲＤ"))
    XCTAssertTrue(ReadPrivacy.isSecret(role: "AXTextArea", subrole: "", metadata: "API key"))
    XCTAssertFalse(ReadPrivacy.isSecret(role: "AXTextArea", subrole: "", metadata: "Document body"))
    XCTAssertTrue(ReadPrivacy.readsValue(role: "AXTextArea"))
    XCTAssertFalse(ReadPrivacy.readsValue(role: "AXTextField"))
    XCTAssertFalse(ReadPrivacy.readsValue(role: "AXSecureTextField"))
  }
  func testHaltChordCannotSilentlyChange() throws {
    let chord = try HaltChord("ctrl+opt+esc")
    XCTAssertEqual(chord.keyCode, 53)
    XCTAssertEqual(chord.modifiers, 6144)
    for bad in [
      "esc", "fn+esc", "rightOpt+esc", "ctrl+ctrl+esc", "ctrl++esc", "cmd+unknown",
      "ctrl+opt+shift+cmd+esc",
    ] { XCTAssertThrowsError(try HaltChord(bad), bad) }
  }
  func testHaltExpiryAndNewSessionRejectLateResults() {
    var lease = ReadLease()
    lease.arm("first", now: 100)
    let first = lease.epoch
    XCTAssertTrue(lease.accepts(epoch: first, now: 102.9))
    XCTAssertTrue(lease.heartbeat(now: 102.9))
    XCTAssertTrue(lease.accepts(epoch: first, now: 105))
    XCTAssertFalse(lease.accepts(epoch: first, now: 106))
    XCTAssertFalse(lease.heartbeat(now: 106))
    XCTAssertFalse(lease.accepts(epoch: first, now: 106))
    lease.halt()
    XCTAssertFalse(lease.accepts(epoch: first, now: 104))
    lease.arm("second", now: 105)
    XCTAssertFalse(lease.accepts(epoch: first, now: 105))
    XCTAssertTrue(lease.accepts(epoch: lease.epoch, now: 105))
  }
  func testOutputBoundsAndLabelSanitizing() {
    XCTAssertEqual(Bounds.image(width: 2560, height: 1600).0, 1280)
    XCTAssertEqual(Bounds.image(width: 400, height: 800).1, 800)
    XCTAssertEqual(Bounds.image(width: 0, height: 100).0, 0)
    XCTAssertEqual(Bounds.label("hi\n\u{202e}there"), "hithere")
    XCTAssertEqual(Bounds.label(String(repeating: "x", count: 500)).count, 200)
  }
}
