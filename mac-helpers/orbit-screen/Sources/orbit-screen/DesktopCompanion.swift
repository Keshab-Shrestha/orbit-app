import AppKit
import OrbitScreenCore
import QuartzCore

private final class CompanionWindow: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

private enum CompanionCharacter: String {
  case nova, relay, prism

  // Keep existing client preferences readable after retiring the sprite sheets.
  init?(preference: String) {
    switch preference {
    case "lantern", "moon", "cat", "dog": self = .nova
    case "dawn", "ember", "caterpillar": self = .relay
    case "tide", "moss", "butterfly": self = .prism
    default: return nil
    }
  }
}

private enum WorkSignal: String {
  case idle, thinking, working, approval, input, completed

  var label: String {
    switch self {
    case .idle: return ""
    case .thinking: return "Thinking"
    case .working: return "Working"
    case .approval: return "Approval"
    case .input: return "Your input"
    case .completed: return "Done"
    }
  }

  var accent: NSColor {
    switch self {
    case .approval, .input: return NSColor(srgbRed: 1, green: 0.76, blue: 0.31, alpha: 1)
    case .completed: return NSColor(srgbRed: 0.42, green: 1, blue: 0.73, alpha: 1)
    case .thinking: return NSColor(srgbRed: 0.83, green: 0.73, blue: 1, alpha: 1)
    default: return NSColor(srgbRed: 0.46, green: 0.9, blue: 1, alpha: 1)
    }
  }
}

private extension CompanionVoicePhase {
  var title: String {
    switch self {
    case .off: return "Talk off"
    case .connecting: return "Connecting"
    case .permission: return "Input Monitoring needed"
    case .setup: return "Set up voice"
    case .ready: return "Ready to talk"
    case .preparing: return "Starting microphone"
    case .listening: return "Listening"
    case .transcribing: return "Transcribing"
    case .thinking: return "Thinking"
    case .speaking: return "Speaking"
    case .error: return "Voice error"
    }
  }
}

/// A transparent view which can be dragged without activating Orbit or the app underneath it.
private final class CompanionSprite: NSView {
  private static let displayScale: CGFloat = 0.86
  private var image: NSImage
  private let directory: URL
  private var character = CompanionCharacter.nova
  private var work = WorkSignal.idle
  private var phase: CompanionVoicePhase = .connecting
  private var started = CACurrentMediaTime()
  private var dragging = false

  init(art: NSImage, directory: URL) {
    image = art
    self.directory = directory
    super.init(frame: NSRect(x: 0, y: 0,
      width: ceil(112 * Self.displayScale), height: ceil(116 * Self.displayScale)))
    setAccessibilityRole(.button)
    setAccessibilityElement(true)
  }

  required init?(coder: NSCoder) { nil }
  override var isOpaque: Bool { false }
  override var mouseDownCanMoveWindow: Bool { false }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

  private var press: NSEvent?

  override func accessibilityPerformPress() -> Bool {
    let section = work == .approval ? "approvals" : work == .input ? "activity" : "chat"
    FileHandle.standardOutput.write(Data((section + "\n").utf8))
    return true
  }

  override func mouseDown(with event: NSEvent) {
    press = event
  }

  override func mouseUp(with event: NSEvent) {
    defer { press = nil }
    guard press != nil, bounds.contains(convert(event.locationInWindow, from: nil)) else { return }
    _ = accessibilityPerformPress()
  }

  override func mouseDragged(with event: NSEvent) {
    guard let window, let down = press else { return }
    let a = down.locationInWindow, b = event.locationInWindow
    guard hypot(a.x - b.x, a.y - b.y) >= 3 else { return }
    press = nil
    dragging = true
    needsDisplay = true
    window.performDrag(with: down)
    dragging = false
    started = CACurrentMediaTime()
    needsDisplay = true
  }

  func show(_ phase: CompanionVoicePhase, shortcut: String, character: CompanionCharacter, activity: WorkSignal = .idle) {
    let next: WorkSignal = activity == .idle && phase == .thinking ? .thinking : activity
    if next != work || (next == .idle && self.phase != phase) { started = CACurrentMediaTime() }
    work = next
    self.phase = phase
    if self.character != character,
      let art = NSImage(contentsOf: directory.appendingPathComponent(character.rawValue + ".svg")) {
      self.character = character
      image = art
      started = CACurrentMediaTime()
    }
    let description = [self.character.rawValue.capitalized, work.label, phase.title]
      .filter { !$0.isEmpty }.joined(separator: ", ")
    setAccessibilityLabel("Orbit Companion, " + description)
    toolTip = description
    setAccessibilityHelp("Click to open Quick Chat or review pending requests. Drag to move. Orbit Talk shortcut: \(shortcut).")
    needsDisplay = true
  }

  override func draw(_ dirtyRect: NSRect) {
    let time = CACurrentMediaTime() - started
    let still = dragging || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    let speed: Double
    switch phase {
    case .speaking: speed = 7
    case .listening, .preparing: speed = 3
    case .thinking, .transcribing: speed = 4
    default: speed = 1.5
    }
    let wave = still ? 0 : sin(time * speed)
    let t = still ? 0 : time
    let attention = work == .approval || work == .input
    let jump = work == .completed ? 9 * abs(sin(t * 7)) * exp(-2.5 * t) : 0
    let nod = attention ? max(0, sin(t * 2.1)) * 4 : 0
    let size = CGFloat((work == .idle ? 82 : 74) + (phase == .speaking ? wave * 4 : 0))
    let lift = work == .idle ? wave * 3 : 6 + wave * 1.5 + jump + nod
    let target = NSRect(x: bounds.midX - size / 2, y: bounds.midY - size / 2 + lift,
      width: size, height: size)
    if work == .working {
      let ring = NSBezierPath()
      ring.appendArc(withCenter: NSPoint(x: target.midX, y: target.midY), radius: 35,
        startAngle: -t * 135, endAngle: 265 - t * 135)
      ring.lineWidth = 1.7
      ring.lineCapStyle = .round
      work.accent.withAlphaComponent(0.82).setStroke()
      ring.stroke()
    }
    NSGraphicsContext.saveGraphicsState()
    if let context = NSGraphicsContext.current?.cgContext {
      context.translateBy(x: target.midX, y: target.midY)
      context.rotate(by: work == .thinking ? 0.14 + wave * 0.05 : wave * (character == .relay ? 0.025 : 0.085))
      context.translateBy(x: -target.midX, y: -target.midY)
    }
    image.draw(in: target, from: .zero, operation: .sourceOver, fraction: 1)
    NSGraphicsContext.restoreGraphicsState()

    if work != .idle { drawActivity(t, still: still) }
    // A tiny signal floats beside the sprite, so it is readable even with Reduce Motion.
    let color: NSColor
    switch phase {
    case .listening: color = .systemRed
    case .preparing, .transcribing: color = .systemBlue
    case .thinking: return
    case .speaking: color = .systemGreen
    case .setup, .permission, .error: color = .systemOrange
    default: return
    }
    let signal = NSBezierPath(ovalIn: NSRect(x: target.maxX - 9, y: target.maxY - 10, width: 6, height: 6))
    color.setFill()
    signal.fill()
    NSColor.white.setStroke()
    signal.lineWidth = 1
    signal.stroke()
  }

  private func drawActivity(_ t: Double, still: Bool) {
    let tint = work.accent
    let text = work.label as NSString
    let attributes: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: 10.5, weight: .semibold), .foregroundColor: NSColor.white
    ]
    let size = text.size(withAttributes: attributes)
    let width = ceil(size.width) + 31
    let box = NSRect(x: bounds.midX - width / 2, y: 2, width: width, height: 19)
    let pill = NSBezierPath(roundedRect: box, xRadius: 9.5, yRadius: 9.5)
    NSColor(white: 0.065, alpha: 0.95).setFill()
    pill.fill()
    tint.withAlphaComponent(0.68).setStroke()
    pill.lineWidth = 0.8
    pill.stroke()
    text.draw(at: NSPoint(x: box.minX + 22, y: box.midY - size.height / 2), withAttributes: attributes)
    let x = box.minX + 12, y = box.midY
    tint.set()
    let mark = NSBezierPath()
    mark.lineWidth = 1.7
    mark.lineCapStyle = .round
    mark.lineJoinStyle = .round
    switch work {
    case .thinking:
      for i in -1...1 {
        let dy = still ? 0 : 1.7 * sin(5 * t - Double(i) * 1.3)
        NSBezierPath(ovalIn: NSRect(x: x + CGFloat(i) * 4 - 1.3, y: y + dy - 1.3, width: 2.6, height: 2.6)).fill()
      }
    case .working:
      for i in -1...1 {
        let h = still ? (i == 0 ? 4.0 : 2.0) : 2.7 + 1.8 * sin(t * 6 + Double(i) * 2)
        let cx = x + CGFloat(i) * 3.5
        mark.move(to: NSPoint(x: cx, y: y - h))
        mark.line(to: NSPoint(x: cx, y: y + h))
      }
    case .approval, .input:
      mark.move(to: NSPoint(x: x, y: y + 4))
      mark.line(to: NSPoint(x: x, y: y - 0.5))
      NSBezierPath(ovalIn: NSRect(x: x - 1.1, y: y - 4.5, width: 2.2, height: 2.2)).fill()
      let r = still ? 5.5 : 5.7 + 0.7 * sin(t * 4.2)
      mark.appendOval(in: NSRect(x: x - r, y: y - r, width: 2*r, height: 2*r))
      mark.lineWidth = 1.25
    case .completed:
      mark.move(to: NSPoint(x: x - 4, y: y))
      mark.line(to: NSPoint(x: x - 1, y: y - 3))
      mark.line(to: NSPoint(x: x + 4, y: y + 3))
      if !still && t < 1.2 {
        let progress = t / 1.2
        tint.withAlphaComponent(1 - progress).setFill()
        for i in 0..<7 {
          let angle = Double(i) * 0.48
          let radius = 26 + 16 * progress
          let px = bounds.midX + cos(angle) * radius
          let py = bounds.midY + 5 + sin(angle) * radius
          NSBezierPath(ovalIn: NSRect(x: px - 1.6, y: py - 1.6, width: 3.2, height: 3.2)).fill()
        }
      }
    case .idle: break
    }
    mark.stroke()
  }
}

/// A non-activating accessory. The host sends display states, never task content.
final class DesktopCompanion: NSObject {
  private let window: NSPanel
  private let sprite: CompanionSprite
  private var timer: Timer?

  init(art: NSImage, directory: URL) {
    sprite = CompanionSprite(art: art, directory: directory)
    window = CompanionWindow(
      contentRect: sprite.frame, styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered, defer: false)
    super.init()
    window.title = "Orbit Companion"
    window.level = .floating
    window.isOpaque = false
    window.backgroundColor = .clear
    window.hasShadow = false
    window.isMovable = true
    window.hidesOnDeactivate = false
    window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    window.contentView = sprite
    sprite.show(.connecting, shortcut: "Control + Option", character: .nova)
  }

  func start() {
    NSApp.setActivationPolicy(.accessory)
    if let bounds = NSScreen.main?.visibleFrame {
      window.setFrameOrigin(NSPoint(x: bounds.maxX - window.frame.width - 16, y: bounds.minY + 18))
    }
    window.orderFrontRegardless()
    let timer = Timer(timeInterval: 1.0 / 18, repeats: true) { [weak self] _ in
      guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
      self?.sprite.needsDisplay = true
    }
    self.timer = timer
    RunLoop.main.add(timer, forMode: .common)
    Input.start({ [weak self] line in self?.receive(line) }, end: { [weak self] in self?.stop() })
  }

  private func receive(_ line: String) {
    guard let value = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: String],
      let raw = value["phase"], let phase = CompanionVoicePhase(rawValue: raw), let shortcut = value["shortcut"],
      let characterID = value["character"], let character = CompanionCharacter(preference: characterID)
    else { return }
    sprite.show(phase, shortcut: shortcut, character: character,
      activity: WorkSignal(rawValue: value["activity"] ?? "") ?? .idle)
  }

  private func stop() {
    timer?.invalidate()
    window.orderOut(nil)
    NSApp.terminate(nil)
  }
}
