/// Turns raw key events into hold events and swallow decisions. Pure and clock-free: the caller passes the time,
/// so every rule is tested with simulated event streams. Grammar v2 (ADR-041).
///
/// Modifier-only hold (`rightCmd+rightOpt`, `ctrl+opt`, `fn`), ported from the old app's ShortcutMatcher (ADR-040):
/// - It arms `armDelay` seconds after exactly its modifiers are down (the right-hand key for a right-side chord),
///   so a chord on the way to another one never starts it. Dictate arms after 80 ms, talk after 200 ms.
/// - It is a clean press: any other key, or another modifier, while held cancels it. Esc cancels any hold.
/// - Letting go of one of its modifiers ends it (`up`).
/// - After a cancel or an end, nothing starts again until every modifier is up.
/// Hold with a key (`fn+space`, `space+k`, `opt+shift+f4`): no arm delay, other keys do not cancel it. It starts when
/// all its tokens are down and the modifiers held are exactly its modifier tokens, and ends when one token goes up.
/// Tap sequence (`opt*3`): see `HoldMachine+Chords.swift`.
/// Only one chord is active at a time. A second chord waits until the first one ends.
///
/// Swallowing (the caller returns nil from an active event tap when `swallow` is true), see `HoldDecision`.

public enum HoldID: String, Sendable, CaseIterable { case dictate, talk }
public enum HoldPhase: String, Sendable { case down, up, cancel }

public struct HoldEvent: Equatable, Sendable {
    public let id: HoldID
    public let phase: HoldPhase
    public init(_ id: HoldID, _ phase: HoldPhase) { self.id = id; self.phase = phase }
}

public enum KeyInput: Equatable, Sendable {
    /// A modifier key went down or up. `modifiers` is the full set held afterwards (the only source of truth for Fn).
    case flagsChanged(keyCode: UInt16, modifiers: Modifiers)
    /// `modifiers` is used only to notice a modifier that went up unseen. Its Fn bit is never read.
    case keyDown(keyCode: UInt16, modifiers: Modifiers, isRepeat: Bool)
    case keyUp(keyCode: UInt16)
    /// Tracking was interrupted (tap disabled, sleep). Forget held keys.
    case reset
}

/// What one input did.
/// `swallow` is true only for keyDown (including auto-repeat) and keyUp of a non-modifier chord token, and only when
/// `swallowEnabled` is true:
/// - the chord has modifier tokens, and exactly those modifiers are down (so Fn+Space swallows Space), or
/// - the chord is active, or this press completes it, or
/// - the key is the Nth press of a tap sequence on a key token (the first presses type), or
/// - the keyDown of this key was swallowed (its keyUp and repeats follow it).
/// A chord of keys with no modifier (`space+k`) swallows only the key that completes it: the first key types.
public struct HoldDecision: Equatable, Sendable {
    public var events: [HoldEvent]
    public var swallow: Bool
}

enum ActiveKind: Sendable { case modifierOnly, keyed, latch, tapHold }

public struct HoldMachine: Sendable {
    public var armDelays: [HoldID: Double]
    public private(set) var chords: [HoldID: Chord] = [:]
    /// The caller turns this off when the tap cannot swallow (listen-only tap, secure event input).
    public var swallowEnabled = true

    var keys = KeyState()
    var modifiers: Modifiers = []
    /// Another key or modifier spoiled the press since the modifiers were last all up.
    var dirty = false
    var pending: (id: HoldID, since: Double)?
    var active: (id: HoldID, kind: ActiveKind)?
    var counters: [HoldID: TapCounter] = [:]
    var swallowed: Set<UInt16> = []

    public init(armDelays: [HoldID: Double] = [.dictate: 0.08, .talk: 0.2]) { self.armDelays = armDelays }

    private func delay(_ id: HoldID) -> Double { armDelays[id] ?? 0.2 }

    /// When `tick` must be called next, if a hold waits to arm.
    public var nextDeadline: Double? { pending.map { $0.since + delay($0.id) } }

    /// True while a chord is active (down sent, no up or cancel yet), a latched toggle included.
    public var isHolding: Bool { active != nil }

    /// Replaces the chords (nil = off). An active chord is cancelled if its chord changed.
    public mutating func configure(_ new: [HoldID: Chord]) -> [HoldEvent] {
        var out: [HoldEvent] = []
        if let current = active, new[current.id] != chords[current.id] {
            active = nil
            dirty = !modifiers.isEmpty
            out.append(HoldEvent(current.id, .cancel))
        }
        if let waiting = pending, new[waiting.id] != chords[waiting.id] { pending = nil }
        for id in HoldID.allCases where new[id] != chords[id] {
            counters[id] = new[id].flatMap { $0.isTap ? TapCounter(target: $0.tapCount) : nil }
        }
        chords = new
        return out
    }

    public mutating func handle(_ input: KeyInput, at now: Double) -> [HoldEvent] { process(input, at: now).events }

    public mutating func process(_ input: KeyInput, at now: Double) -> HoldDecision {
        switch input {
        case .flagsChanged(let keyCode, let newModifiers):
            return HoldDecision(events: flagsChanged(keyCode, newModifiers, now), swallow: false)
        case .keyDown(let keyCode, let keyModifiers, let isRepeat):
            return keyDown(keyCode, keyModifiers, isRepeat, now)
        case .keyUp(let keyCode):
            return keyUp(keyCode, now)
        case .reset:
            let out = cancelAll()
            modifiers = []
            keys.clear()
            swallowed = []
            dirty = false
            return HoldDecision(events: out, swallow: false)
        }
    }

    /// Arms a waiting hold once its delay has passed.
    public mutating func tick(at now: Double) -> [HoldEvent] {
        guard let waiting = pending, now >= waiting.since + delay(waiting.id), !dirty, active == nil else { return [] }
        pending = nil
        active = (waiting.id, .modifierOnly)
        return [HoldEvent(waiting.id, .down)]
    }

    // MARK: - Rules

    mutating func cancelAll() -> [HoldEvent] {
        var out: [HoldEvent] = []
        if let current = active { out.append(HoldEvent(current.id, .cancel)) }
        active = nil
        pending = nil
        if !modifiers.isEmpty { dirty = true }
        for id in counters.keys { counters[id]?.reset() }
        return out
    }

    private mutating func flagsChanged(_ keyCode: UInt16, _ new: Modifiers, _ now: Double) -> [HoldEvent] {
        let change = keys.apply(keyCode: keyCode, modifiers: new)
        modifiers = new
        var out = modifierOnlyStep(now)
        out += keyedModifierStep()
        if let change { out += tapModifierStep(change, now) }
        return out
    }

    private mutating func modifierOnlyStep(_ now: Double) -> [HoldEvent] {
        var out: [HoldEvent] = []
        if modifiers.isEmpty {
            if let current = active, current.kind == .modifierOnly { out.append(HoldEvent(current.id, .up)); active = nil }
            pending = nil
            dirty = false
            return out
        }
        if let current = active, current.kind == .modifierOnly, let chord = chords[current.id], !matches(chord) {
            active = nil
            dirty = true
            // Fewer modifiers: one was let go, so send. More: another joined, so it was not this chord.
            out.append(HoldEvent(current.id, isStrictSubset(modifiers, of: chord.modifiers) ? .up : .cancel))
            pending = nil
            return out
        }
        if let waiting = pending, let chord = chords[waiting.id], !matches(chord) {
            pending = nil
            // Another modifier joined before it armed. Unless that makes a different chord, it was not a clean press.
            if isStrictSuperset(modifiers, of: chord.modifiers), modifierOnlyMatch() == nil { dirty = true }
        }
        if !dirty, active == nil, pending == nil, let id = modifierOnlyMatch() { pending = (id, now) }
        return out
    }

    /// Cancels an active modifier-only hold and spoils a waiting one. Returns the events.
    mutating func otherKeyPressed() -> [HoldEvent] {
        var out: [HoldEvent] = []
        if let current = active, current.kind == .modifierOnly {
            active = nil
            out.append(HoldEvent(current.id, .cancel))
        }
        pending = nil
        if !modifiers.isEmpty { dirty = true }
        return out
    }

    /// Exactly this modifier-only chord is held now (and the required sides).
    func matches(_ chord: Chord) -> Bool {
        guard chord.isModifierOnly, !chord.isTap, modifiers == chord.modifiers else { return false }
        return keys.sidesMatch(chord)
    }

    private func modifierOnlyMatch() -> HoldID? {
        HoldID.allCases.first { id in chords[id].map(matches) ?? false }
    }

    private func isStrictSubset(_ a: Modifiers, of b: Modifiers) -> Bool { b.isSuperset(of: a) && a != b }
    private func isStrictSuperset(_ a: Modifiers, of b: Modifiers) -> Bool { a.isSuperset(of: b) && a != b }
}
