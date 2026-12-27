// Test window for computer control checks. It is a plain AppKit app with fake data only.
// It shows a label, a button with a counter, an ordinary text field and a secure field.
// If FIXTURE_STATE names a file, the app writes the button count and the ordinary field text there.
// The secure field value is never written.
import AppKit

final class Fixture: NSObject, NSApplicationDelegate, NSTextFieldDelegate {
    var window: NSWindow!
    var count = 0
    let counter = NSTextField(labelWithString: "Count: 0")
    let field = NSTextField(string: "")
    let secure = NSSecureTextField(string: "")

    func applicationDidFinishLaunching(_ note: Notification) {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 420, height: 300),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "Orbit Test Window"
        window.isReleasedWhenClosed = false
        let title = NSTextField(labelWithString: "Orbit test window canary")
        title.setAccessibilityLabel("Canary")
        let button = NSButton(title: "Press me", target: self, action: #selector(pressed))
        button.setAccessibilityLabel("Press me")
        field.placeholderString = "Test field"
        field.setAccessibilityLabel("Test field")
        field.delegate = self
        secure.placeholderString = "Secret field"
        secure.setAccessibilityLabel("Secret field")
        let stack = NSStackView(views: [title, button, counter, field, secure])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        window.contentView!.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: window.contentView!.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: window.contentView!.trailingAnchor, constant: -24),
            stack.topAnchor.constraint(equalTo: window.contentView!.topAnchor, constant: 24),
            field.widthAnchor.constraint(equalToConstant: 300),
            secure.widthAnchor.constraint(equalToConstant: 300),
        ])
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        writeState()
    }

    @objc func pressed() {
        count += 1
        counter.stringValue = "Count: \(count)"
        writeState()
    }

    func controlTextDidChange(_ obj: Notification) { writeState() }

    func writeState() {
        guard let path = ProcessInfo.processInfo.environment["FIXTURE_STATE"], !path.isEmpty else { return }
        let state: [String: Any] = ["count": count, "field": field.stringValue]
        if let data = try? JSONSerialization.data(withJSONObject: state) {
            try? data.write(to: URL(fileURLWithPath: path), options: .atomic)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { true }
}

let app = NSApplication.shared
let delegate = Fixture()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
