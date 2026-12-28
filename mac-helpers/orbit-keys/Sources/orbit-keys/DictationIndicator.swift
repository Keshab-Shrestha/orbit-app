import AppKit
import OrbitKeysCore

/// The dictation state, on top of the app in front. It draws only: it takes no focus and no click,
/// and it never shows dictated text. All calls come from the main thread.
final class DictationIndicator {
    /// A result stays this long. A live state ends after the longest dictation, so a lost page cannot leave it on.
    private static let resultSeconds = 4.0
    private static let liveSeconds = 150.0
    private static let height: CGFloat = 34

    private lazy var panel = makePanel()
    private let label = NSTextField(labelWithString: "")
    private let dot = NSView()
    private var shown = IndicatorPhase.hidden
    private var generation = 0

    func show(_ phase: IndicatorPhase) {
        // A result hides itself: the page goes idle right after it.
        if phase == .hidden, shown.isResult { return }
        generation += 1
        // Orbit shows its own voice pill when it is in front.
        let orbitInFront = NSWorkspace.shared.frontmostApplication?.processIdentifier == getppid()
        guard let text = phase.text, !orbitInFront else { return hide() }
        shown = phase
        label.stringValue = text
        place() // makes the panel, and with it the dot's layer, on first use
        dot.layer?.backgroundColor = color(of: phase).cgColor
        panel.orderFrontRegardless()
        NSAccessibility.post(element: panel, notification: .announcementRequested, userInfo: [
            .announcement: text, .priority: NSAccessibilityPriorityLevel.medium.rawValue,
        ])
        let mine = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + (phase.isResult ? Self.resultSeconds : Self.liveSeconds)) { [weak self] in
            if self?.generation == mine { self?.hide() }
        }
    }

    func hide() {
        generation += 1
        guard shown != .hidden else { return }
        shown = .hidden
        panel.orderOut(nil)
    }

    private func color(of phase: IndicatorPhase) -> NSColor {
        switch phase {
        case .listening: return .systemRed
        case .copied, .unheard, .failed: return .systemOrange
        case .preparing, .transcribing, .hidden: return .systemBlue
        }
    }

    /// Bottom center of the screen that has the keyboard focus.
    private func place() {
        label.sizeToFit()
        let width = ceil(label.frame.width) + 46
        dot.frame = NSRect(x: 16, y: (Self.height - 8) / 2, width: 8, height: 8)
        label.setFrameOrigin(NSPoint(x: 32, y: (Self.height - label.frame.height) / 2))
        guard let area = (NSScreen.main ?? NSScreen.screens.first)?.visibleFrame else { return }
        panel.setFrame(NSRect(x: area.midX - width / 2, y: area.minY + 24, width: width, height: Self.height), display: true)
    }

    private func makePanel() -> NSPanel {
        let panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = .statusBar
        panel.ignoresMouseEvents = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        let pill = NSView()
        pill.wantsLayer = true
        pill.layer?.cornerRadius = Self.height / 2
        pill.layer?.backgroundColor = NSColor(white: 0.09, alpha: 0.96).cgColor
        pill.layer?.borderColor = NSColor(white: 1, alpha: 0.16).cgColor
        pill.layer?.borderWidth = 1
        dot.wantsLayer = true
        dot.layer?.cornerRadius = 4
        label.font = .systemFont(ofSize: 13, weight: .medium)
        label.textColor = .white
        pill.addSubview(dot)
        pill.addSubview(label)
        panel.contentView = pill
        return panel
    }
}
