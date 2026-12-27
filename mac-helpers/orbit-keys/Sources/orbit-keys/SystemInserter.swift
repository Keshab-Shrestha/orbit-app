import AppKit
import ApplicationServices
import OrbitKeysCore

/// The real system behind `InsertPlanner`: Accessibility, the pasteboard, Cmd+V. Never logs the text.
/// Runs on a background queue: waiting for the modifiers can take up to 0.8 s and must not stall the event tap.
final class SystemInserter: InsertEnvironment {
    private static let modifierMask: CGEventFlags = [.maskCommand, .maskAlternate, .maskControl, .maskShift]
    private static let concealed = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")
    private static let transient = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")

    var accessibilityTrusted: Bool { AXIsProcessTrusted() }

    func focusedField() -> FocusedField? {
        guard let element = focusedElement() else { return nil }
        return FocusedField(role: string(kAXRoleAttribute, of: element), subrole: string(kAXSubroleAttribute, of: element))
    }

    func waitForModifiersUp() -> Bool {
        let deadline = Date().addingTimeInterval(0.8)
        while !CGEventSource.flagsState(.combinedSessionState).intersection(Self.modifierMask).isEmpty {
            if Date() > deadline { return false }
            Thread.sleep(forTimeInterval: 0.015)
        }
        return true
    }

    func setSelectedText(_ text: String) -> Bool {
        guard let element = focusedElement(), let before = string(kAXValueAttribute, of: element) else { return false }
        guard AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, text as CFTypeRef) == .success else { return false }
        // Some apps (browsers, Electron) accept the call and do nothing: check the value changed.
        return string(kAXValueAttribute, of: element) != before
    }

    func paste(_ text: String) -> Bool {
        let board = NSPasteboard.general
        let saved = Self.snapshot(board)
        // A concealed clipboard (a copied secret) is cleared afterwards, not restored: restoring it would be a new change.
        let heldSecret = saved.contains { $0[Self.concealed] != nil }
        board.clearContents()
        board.setString(text, forType: .string)
        board.setData(Data(), forType: Self.transient)
        board.setData(Data(), forType: Self.concealed)
        let ours = board.changeCount
        guard Self.pressCommandV() else {
            Self.restore(saved, to: board, clearInstead: heldSecret)
            return false
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.5) {
            guard board.changeCount == ours else { return } // something else changed it: leave it
            Self.restore(saved, to: board, clearInstead: heldSecret)
        }
        return true
    }

    func copyToClipboard(_ text: String) {
        let board = NSPasteboard.general
        board.clearContents()
        board.setString(text, forType: .string)
    }

    // MARK: - Accessibility helpers

    private func focusedElement() -> AXUIElement? {
        var value: CFTypeRef?
        let system = AXUIElementCreateSystemWide()
        guard AXUIElementCopyAttributeValue(system, kAXFocusedUIElementAttribute as CFString, &value) == .success,
              let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement) // checked by CFGetTypeID above
    }

    private func string(_ attribute: String, of element: AXUIElement) -> String? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else { return nil }
        return value as? String
    }

    // MARK: - Pasteboard helpers

    private static func pressCommandV() -> Bool {
        let source = CGEventSource(stateID: .hidSystemState)
        let vKey: CGKeyCode = 9
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: source, virtualKey: vKey, keyDown: down) else { return false }
            event.flags = .maskCommand
            event.post(tap: .cghidEventTap)
        }
        return true
    }

    private static func snapshot(_ board: NSPasteboard) -> [[NSPasteboard.PasteboardType: Data]] {
        (board.pasteboardItems ?? []).map { item in
            var contents: [NSPasteboard.PasteboardType: Data] = [:]
            for type in item.types { if let data = item.data(forType: type) { contents[type] = data } }
            return contents
        }
    }

    private static func restore(_ items: [[NSPasteboard.PasteboardType: Data]], to board: NSPasteboard, clearInstead: Bool) {
        board.clearContents()
        guard !clearInstead, !items.isEmpty else { return }
        board.writeObjects(items.map { contents -> NSPasteboardItem in
            let item = NSPasteboardItem()
            for (type, data) in contents { item.setData(data, forType: type) }
            return item
        })
    }
}
