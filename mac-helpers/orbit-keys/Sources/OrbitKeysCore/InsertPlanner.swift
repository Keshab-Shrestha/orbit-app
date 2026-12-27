/// Decides how to put text into the front app. The system calls sit behind `InsertEnvironment`, so the
/// decision logic is tested with a fake. Rules (ADR-041 of the old app):
/// 1. No Accessibility: the text goes to the clipboard, reason `no_accessibility`.
/// 2. A secure (password) field is focused: refuse. The text goes to the clipboard, reason `secure_field`.
/// 3. Wait for the chord's own modifiers to be released. If they stay down: clipboard, reason `modifiers_held`.
/// 4. Write through Accessibility (selected text) in a normal text field, and check the field changed.
/// 5. Else paste: save the clipboard, put the text on it as transient and concealed, press Cmd+V, restore later.
/// 6. If the paste could not be posted: clipboard, reason `paste_failed`.
/// The text is never logged.

public struct FocusedField: Equatable, Sendable {
    public var role: String?
    public var subrole: String?
    public init(role: String?, subrole: String?) { self.role = role; self.subrole = subrole }

    public var isSecure: Bool { subrole == "AXSecureTextField" || role == "AXSecureTextField" }
    public var isEditableText: Bool {
        guard let role else { return false }
        return ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role)
    }
}

public protocol InsertEnvironment {
    var accessibilityTrusted: Bool { get }
    /// The focused UI element of the front app, nil if there is none or the app does not say.
    func focusedField() -> FocusedField?
    /// Blocks until Cmd, Opt, Ctrl and Shift are up, at most the limit. False if one is still down.
    func waitForModifiersUp() -> Bool
    /// Writes through the Accessibility selected-text attribute; true only if the field value really changed.
    func setSelectedText(_ text: String) -> Bool
    /// Pastes with a Cmd+V event, then restores the old clipboard later. False if the event could not be posted.
    func paste(_ text: String) -> Bool
    func copyToClipboard(_ text: String)
}

public struct InsertOutcome: Equatable, Sendable {
    public let ok: Bool
    public let method: InsertMethod
    public let reason: String?
}

public enum InsertPlanner {
    public static func run(_ text: String, in env: InsertEnvironment) -> InsertOutcome {
        if text.isEmpty { return InsertOutcome(ok: false, method: .clipboard, reason: "empty_text") }
        guard env.accessibilityTrusted else {
            env.copyToClipboard(text)
            return InsertOutcome(ok: false, method: .clipboard, reason: "no_accessibility")
        }
        let field = env.focusedField()
        if field?.isSecure == true {
            env.copyToClipboard(text)
            return InsertOutcome(ok: false, method: .clipboard, reason: "secure_field")
        }
        guard env.waitForModifiersUp() else {
            env.copyToClipboard(text)
            return InsertOutcome(ok: false, method: .clipboard, reason: "modifiers_held")
        }
        // The focus can move while we waited: look again, and refuse a secure field that took the focus.
        let current = env.focusedField()
        if current?.isSecure == true {
            env.copyToClipboard(text)
            return InsertOutcome(ok: false, method: .clipboard, reason: "secure_field")
        }
        if current?.isEditableText == true, env.setSelectedText(text) {
            return InsertOutcome(ok: true, method: .accessibility, reason: nil)
        }
        if env.paste(text) { return InsertOutcome(ok: true, method: .paste, reason: nil) }
        env.copyToClipboard(text)
        return InsertOutcome(ok: false, method: .clipboard, reason: "paste_failed")
    }
}
