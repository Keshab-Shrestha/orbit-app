import XCTest
@testable import OrbitKeysCore

private final class FakeEnv: InsertEnvironment {
    var accessibilityTrusted = true
    var fields: [FocusedField?] = [FocusedField(role: "AXTextArea", subrole: nil)]
    var modifiersUp = true
    var axWorks = true
    var pasteWorks = true
    var calls: [String] = []
    var clipboard: String?
    private var focusReads = 0

    func focusedField() -> FocusedField? {
        defer { focusReads += 1 }
        return fields[min(focusReads, fields.count - 1)]
    }
    func waitForModifiersUp() -> Bool { calls.append("wait"); return modifiersUp }
    func setSelectedText(_ text: String) -> Bool { calls.append("ax"); return axWorks }
    func paste(_ text: String) -> Bool { calls.append("paste"); return pasteWorks }
    func copyToClipboard(_ text: String) { calls.append("copy"); clipboard = text }
}

final class InsertPlannerTests: XCTestCase {
    func testAccessibilityFirst() {
        let env = FakeEnv()
        XCTAssertEqual(InsertPlanner.run("hi", in: env), InsertOutcome(ok: true, method: .accessibility, reason: nil))
        XCTAssertEqual(env.calls, ["wait", "ax"])
    }

    func testPasteWhenAccessibilityDoesNotChangeTheField() {
        let env = FakeEnv()
        env.axWorks = false
        XCTAssertEqual(InsertPlanner.run("hi", in: env), InsertOutcome(ok: true, method: .paste, reason: nil))
        XCTAssertEqual(env.calls, ["wait", "ax", "paste"])
    }

    func testPasteWhenNoFieldOrNonTextRole() {
        let env = FakeEnv()
        env.fields = [nil]
        XCTAssertEqual(InsertPlanner.run("hi", in: env).method, .paste)
        let web = FakeEnv()
        web.fields = [FocusedField(role: "AXWebArea", subrole: nil)]
        XCTAssertEqual(InsertPlanner.run("hi", in: web).method, .paste)
        XCTAssertFalse(web.calls.contains("ax"))
    }

    func testSecureFieldIsRefusedBeforeAnythingIsTyped() {
        for field in [FocusedField(role: "AXTextField", subrole: "AXSecureTextField"), FocusedField(role: "AXSecureTextField", subrole: nil)] {
            let env = FakeEnv()
            env.fields = [field]
            XCTAssertEqual(InsertPlanner.run("secret?", in: env), InsertOutcome(ok: false, method: .clipboard, reason: "secure_field"))
            XCTAssertEqual(env.calls, ["copy"])
        }
    }

    func testSecureFieldThatTakesFocusWhileWaitingIsRefused() {
        let env = FakeEnv()
        env.fields = [FocusedField(role: "AXTextField", subrole: nil), FocusedField(role: "AXTextField", subrole: "AXSecureTextField")]
        XCTAssertEqual(InsertPlanner.run("x", in: env).reason, "secure_field")
        XCTAssertFalse(env.calls.contains("ax"))
        XCTAssertFalse(env.calls.contains("paste"))
    }

    func testNoAccessibilityCopies() {
        let env = FakeEnv()
        env.accessibilityTrusted = false
        XCTAssertEqual(InsertPlanner.run("hi", in: env), InsertOutcome(ok: false, method: .clipboard, reason: "no_accessibility"))
        XCTAssertEqual(env.clipboard, "hi")
        XCTAssertEqual(env.calls, ["copy"])
    }

    func testHeldModifiersAndFailedPasteFallBackToClipboard() {
        let held = FakeEnv()
        held.modifiersUp = false
        XCTAssertEqual(InsertPlanner.run("hi", in: held).reason, "modifiers_held")
        XCTAssertEqual(held.calls, ["wait", "copy"])
        let broken = FakeEnv()
        broken.axWorks = false
        broken.pasteWorks = false
        XCTAssertEqual(InsertPlanner.run("hi", in: broken), InsertOutcome(ok: false, method: .clipboard, reason: "paste_failed"))
        XCTAssertEqual(broken.clipboard, "hi")
    }

    func testEmptyTextDoesNothing() {
        let env = FakeEnv()
        XCTAssertEqual(InsertPlanner.run("", in: env).reason, "empty_text")
        XCTAssertTrue(env.calls.isEmpty)
    }
}
