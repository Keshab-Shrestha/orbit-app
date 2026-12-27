import AppKit
import CoreGraphics
import Foundation
import OrbitScreenCore

enum TakeoverStart {
  case watching
  case inputMonitoringMissing
  case tapFailed
}

/// A thin shell around the pure rules of `Takeover.swift` (ADR-061). It owns one listen-only event tap on the main run
/// loop and nothing else. The tap never changes or drops an event. It runs only while the host has a live session
/// armed: `start` on the host command, `stop` on disarm. It never prompts for a permission. It never stores or sends a
/// key code, a character or a position: `onTakeover` gets a category only.
final class TakeoverMonitor {
  private var gate = TakeoverGate()
  private var tracker = HeldInputTracker()
  private var tap: CFMachPort?
  private var source: CFRunLoopSource?
  private var lastFlags: UInt64 = 0
  private let onTakeover: (TakeoverKind) -> Void
  private static let orbitBundleID = "dev.orbit.app"

  init(onTakeover: @escaping (TakeoverKind) -> Void) { self.onTakeover = onTakeover }

  var watching: Bool { gate.armed && tap != nil }

  func start() -> TakeoverStart {
    stop()
    guard CGPreflightListenEventAccess() else { return .inputMonitoringMissing }
    // Pointer motion is not watched: a nudge of the mouse is not a takeover (ADR-064).
    let types: [CGEventType] = [
      .keyDown, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown, .leftMouseUp,
      .rightMouseUp, .otherMouseUp, .scrollWheel,
    ]
    let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
    let me = Unmanaged.passUnretained(self).toOpaque()
    guard
      let port = CGEvent.tapCreate(
        tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
        eventsOfInterest: mask,
        callback: { _, type, event, context in
          if let context {
            Unmanaged<TakeoverMonitor>.fromOpaque(context).takeUnretainedValue().handle(type, event)
          }
          return Unmanaged.passUnretained(event)
        }, userInfo: me)
    else { return .tapFailed }
    let loopSource = CFMachPortCreateRunLoopSource(nil, port, 0)
    CFRunLoopAddSource(CFRunLoopGetMain(), loopSource, .commonModes)
    CGEvent.tapEnable(tap: port, enable: true)
    tap = port
    source = loopSource
    lastFlags = CGEventSource.flagsState(.combinedSessionState).rawValue
    tracker.reset()
    gate.arm(at: ProcessInfo.processInfo.systemUptime)
    return .watching
  }

  func stop() {
    gate.disarm()
    if let tap {
      CGEvent.tapEnable(tap: tap, enable: false)
      CFMachPortInvalidate(tap)
    }
    if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
    tap = nil
    source = nil
  }

  /// The host reports an input of the agent (before and after it). It opens the short grace window.
  func agentInput() { gate.agentInput(at: ProcessInfo.processInfo.systemUptime) }

  private func handle(_ type: CGEventType, _ event: CGEvent) {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      if let tap { CGEvent.tapEnable(tap: tap, enable: true) }  // macOS turned the tap off: turn it on again
      return
    }
    guard let input = Self.inputClass(type) else { return }
    let flags = event.flags.rawValue
    let facts = SourceFacts(
      pid: event.getIntegerValueField(.eventSourceUnixProcessID),
      stateID: event.getIntegerValueField(.eventSourceStateID),
      userData: event.getIntegerValueField(.eventSourceUserData))
    let physical = TakeoverClassifier.isPhysical(facts)
    var modifierDown = false
    if input == .flagsChanged {
      modifierDown = ModifierBits.gained(from: lastFlags, to: flags)
      lastFlags = flags
    }
    if !physical { tracker.observe(input, flags: flags) }
    // Input while Orbit is the front app (the owner types the next message or scrolls the chat) is never a takeover.
    let inOrbit = physical && NSWorkspace.shared.frontmostApplication?.bundleIdentifier == Self.orbitBundleID
    let seen = Observation(input: input, physical: physical, modifierDown: modifierDown, inOrbit: inOrbit)
    if let kind = gate.observe(seen, at: ProcessInfo.processInfo.systemUptime) { onTakeover(kind) }
  }

  private static func inputClass(_ type: CGEventType) -> InputClass? {
    switch type {
    case .keyDown: return .keyDown
    case .flagsChanged: return .flagsChanged
    case .leftMouseDown: return .mouseDown(.left)
    case .rightMouseDown: return .mouseDown(.right)
    case .otherMouseDown: return .mouseDown(.other)
    case .leftMouseUp: return .mouseUp(.left)
    case .rightMouseUp: return .mouseUp(.right)
    case .otherMouseUp: return .mouseUp(.other)
    case .scrollWheel: return .scroll
    case .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged: return .mouseMoved
    default: return nil
    }
  }

  /// Posts a mouse-up for each held button and clears the modifiers, as the plan says. Every event is made before any
  /// is posted, so a failure leaves nothing half done. A mouse-up or a clear with nothing held is a no-op.
  /// The result holds words only.
  func release(_ scope: ReleaseScope) -> [String: Any] {
    let plan = tracker.plan(scope)
    if plan.isEmpty { return ["released": [String]()] }
    let location = CGEvent(source: nil)?.location ?? .zero
    var events: [CGEvent] = []
    var words: [String] = []
    for button in plan.buttons {
      let (type, cgButton, word): (CGEventType, CGMouseButton, String) =
        switch button {
        case .left: (.leftMouseUp, .left, "left_mouse_up")
        case .right: (.rightMouseUp, .right, "right_mouse_up")
        case .other: (.otherMouseUp, .center, "other_mouse_up")
        }
      guard
        let event = CGEvent(
          mouseEventSource: nil, mouseType: type, mouseCursorPosition: location, mouseButton: cgButton)
      else { return ["released": [String](), "error": "mouse_event_create_failed"] }
      events.append(event)
      words.append(word)
    }
    if plan.clearModifiers {
      guard let clear = CGEvent(source: nil) else {
        return ["released": [String](), "error": "flags_event_create_failed"]
      }
      clear.type = .flagsChanged  // empty flags: the modifier state that the system now believes
      clear.flags = []
      events.append(clear)
      words.append("modifier_flags")
    }
    for event in events { event.post(tap: .cghidEventTap) }
    tracker.reset()
    return ["released": words]
  }
}
