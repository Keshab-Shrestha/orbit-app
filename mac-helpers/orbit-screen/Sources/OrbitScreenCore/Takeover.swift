import Foundation

// Physical takeover stop (ADR-061). Pure logic only: no event tap, no event post, no permission. The shell in
// `Sources/orbit-screen/TakeoverMonitor.swift` feeds it facts of observed events and acts on the answers.
// Nothing here stores or returns a key code, a character or a screen position.

public enum MouseButton: Int, CaseIterable {
  case left, right, other
}

/// The kind of an observed event, reduced to what the rules need.
public enum InputClass: Equatable {
  case keyDown, flagsChanged, mouseDown(MouseButton), mouseUp(MouseButton), scroll, mouseMoved, other
}

/// What leaves the helper in the `takeover` event. A category only.
public enum TakeoverKind: String {
  case key, mouse, scroll
}

/// The source fields that macOS stamps on every event.
public struct SourceFacts: Equatable {
  public let pid: Int64
  public let stateID: Int64
  public let userData: Int64
  public init(pid: Int64, stateID: Int64, userData: Int64) {
    self.pid = pid
    self.stateID = stateID
    self.userData = userData
  }
}

public enum TakeoverClassifier {
  /// `CGEventSourceStateID.hidSystemState`. The shell self-test checks this value against CoreGraphics.
  public static let hidSystemStateID: Int64 = 1

  /// The rule. An event is a human's physical event only when all three fields agree that no process made it:
  /// - `eventSourceUnixProcessID == 0`. The HID system makes events with pid 0. A process that posts an event
  ///   (CGEventPost, CGEventPostToPid) is stamped with its own pid. So the events of the driver child, of this
  ///   helper (its release events too) and of any other app never pass, and no pid list is needed.
  /// - `eventSourceStateID == hidSystemState`. A source that a process creates reports another state table.
  /// - `eventSourceUserData == 0`. Hardware leaves it 0. A poster that marks its events is refused.
  public static func isPhysical(_ facts: SourceFacts) -> Bool {
    facts.pid == 0 && facts.stateID == hidSystemStateID && facts.userData == 0
  }

  /// The takeover category of an event that counts at once. Motion has no category here: see `TakeoverGate`.
  public static func kind(of input: InputClass) -> TakeoverKind? {
    switch input {
    case .keyDown, .flagsChanged: return .key
    case .mouseDown: return .mouse
    case .scroll: return .scroll
    case .mouseUp, .mouseMoved, .other: return nil
    }
  }
}

/// A modifier key counts when it goes down. A release of a key that the person held before the session began is not a takeover.
public enum ModifierBits {
  /// Shift, control, option, command and fn. Caps Lock is left out.
  public static let mask: UInt64 = 0x2_0000 | 0x4_0000 | 0x8_0000 | 0x10_0000 | 0x80_0000
  public static func gained(from old: UInt64, to new: UInt64) -> Bool {
    (new & mask) & ~(old & mask) != 0
  }
}

public struct TakeoverTiming {
  /// No takeover for this long after the watch starts: the last key or trackpad inertia of the owner.
  public static let startGrace = 0.300
  /// No takeover for this long after the host reports an agent input.
  public static let agentGrace = 0.150
}

public struct Observation {
  public let input: InputClass
  /// The answer of `TakeoverClassifier.isPhysical`.
  public let physical: Bool
  /// Only for `flagsChanged`: a modifier went down (`ModifierBits.gained`).
  public let modifierDown: Bool
  /// The front app is Orbit itself. The owner types the next message or scrolls the chat there. The agent never works
  /// in Orbit (it is a hard-blocked app for the agent), so input there is never a takeover.
  public let inOrbit: Bool
  public init(input: InputClass, physical: Bool, modifierDown: Bool = false, inOrbit: Bool = false) {
    self.input = input
    self.physical = physical
    self.modifierDown = modifierDown
    self.inOrbit = inOrbit
  }
}

/// Decides when a physical event is a takeover. Time comes from the caller, so a test needs no clock.
public struct TakeoverGate {
  public private(set) var armed = false
  public private(set) var fired = false
  private var armedAt = 0.0
  private var lastAgentInput: Double?

  public init() {}

  public mutating func arm(at now: Double) {
    armed = true
    fired = false
    armedAt = now
    lastAgentInput = nil
  }

  public mutating func disarm() {
    armed = false
    lastAgentInput = nil
  }

  /// The host sends this before and after each input of the agent.
  public mutating func agentInput(at now: Double) {
    lastAgentInput = now
  }

  /// Returns a kind once. After that the gate stays quiet until the next `arm`.
  public mutating func observe(_ event: Observation, at now: Double) -> TakeoverKind? {
    // Pointer movement alone never counts: a nudge of the mouse is not a takeover. A click, a key or a scroll counts.
    guard armed, !fired, event.physical, !event.inOrbit, !inGrace(now) else { return nil }
    if event.input == .flagsChanged, !event.modifierDown { return nil }
    guard let kind = TakeoverClassifier.kind(of: event.input) else { return nil }
    fired = true
    return kind
  }

  private func inGrace(_ now: Double) -> Bool {
    if now - armedAt < TakeoverTiming.startGrace { return true }
    if let last = lastAgentInput, now - last < TakeoverTiming.agentGrace { return true }
    return false
  }
}

public enum ReleaseScope: String {
  /// Release only what the helper saw held while it watched.
  case tracked
  /// Release every mouse button and clear the modifiers. For a driver that died: the helper may have missed its events.
  case all
}

public struct ReleasePlan: Equatable {
  public let buttons: [MouseButton]
  public let clearModifiers: Bool
  public var isEmpty: Bool { buttons.isEmpty && !clearModifiers }
}

/// What the agent left held, as far as the tap saw. It takes only events that are not physical. It keeps mouse
/// buttons and a modifier bit set, and no key code. A key that is not a modifier is not tracked.
public struct HeldInputTracker {
  private var buttons = Set<MouseButton>()
  private var modifiers: UInt64 = 0

  public init() {}

  public mutating func observe(_ input: InputClass, flags: UInt64) {
    switch input {
    case .mouseDown(let button): buttons.insert(button)
    case .mouseUp(let button): buttons.remove(button)
    case .flagsChanged: modifiers = flags & ModifierBits.mask
    default: break
    }
  }

  public mutating func reset() {
    buttons.removeAll()
    modifiers = 0
  }

  public func plan(_ scope: ReleaseScope) -> ReleasePlan {
    switch scope {
    case .all: return ReleasePlan(buttons: MouseButton.allCases, clearModifiers: true)
    case .tracked:
      return ReleasePlan(buttons: MouseButton.allCases.filter(buttons.contains), clearModifiers: modifiers != 0)
    }
  }
}

/// For `--selftest`: a few fixed cases of the pure rules. No tap, no event, no permission.
public func takeoverSelfTest() -> Bool {
  var gate = TakeoverGate()
  gate.arm(at: 0)
  let hardware = SourceFacts(pid: 0, stateID: TakeoverClassifier.hidSystemStateID, userData: 0)
  let driver = SourceFacts(pid: 4242, stateID: TakeoverClassifier.hidSystemStateID, userData: 0)
  let click = { (facts: SourceFacts) in
    Observation(input: .mouseDown(.left), physical: TakeoverClassifier.isPhysical(facts))
  }
  return gate.observe(click(hardware), at: 0.1) == nil  // start grace
    && gate.observe(click(driver), at: 1) == nil  // the driver is not a person
    && gate.observe(click(hardware), at: 1) == .mouse
    && gate.observe(click(hardware), at: 2) == nil  // fires once
    && HeldInputTracker().plan(.tracked).isEmpty
}
