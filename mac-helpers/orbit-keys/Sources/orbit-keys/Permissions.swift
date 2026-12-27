import AppKit
import ApplicationServices
import CoreGraphics

enum Permissions {
    static let inputMonitoringPane = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ListenEvent"
    static let accessibilityPane = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility"

    /// Read-only: neither call shows a prompt.
    static func read() -> (inputMonitoring: Bool, accessibility: Bool) {
        (CGPreflightListenEventAccess(), AXIsProcessTrusted())
    }

    /// Shows the system prompts. Only called on the explicit `requestPermissions` command.
    /// macOS shows each prompt once. When a request returns false, System Settings opens on the first missing pane
    /// (Input Monitoring first), so the person always has a place to click (ADR-039).
    static func request() {
        let listen = CGRequestListenEventAccess()
        // The value of kAXTrustedCheckOptionPrompt, which Swift refuses to read as a global.
        let accessibility = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
        if !listen { open(inputMonitoringPane) } else if !accessibility { open(accessibilityPane) }
    }

    private static func open(_ pane: String) {
        guard let url = URL(string: pane) else { return }
        NSWorkspace.shared.open(url)
    }
}
