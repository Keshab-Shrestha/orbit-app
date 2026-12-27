/// Records the next chord the person holds or taps, so the settings page needs no browser key events (ADR-018, ADR-041).
/// Pure like `HoldMachine`: the caller passes the time and the same `KeyInput` values. Fn is read from flags events only.
///
/// - hold: the tokens held at the peak (up to 4, any mix of modifiers and keys). It ends on the first release.
///   A 5th token press is ignored and gives the notice `.tooMany` (`capture_too_many`).
/// - tap: repeated presses of ONE token. Each completed tap gives the notice `.tap(count, token)`. A different token
///   starts again at count 0. It ends 700 ms after the last release as `token*N`, or `token*N+hold` when the last
///   press was held for 300 ms or more. A count of 1 is refused (`.refused("capture_single_tap")`).
/// - auto: hold when a second token joins or a single token is held for 300 ms or more; a single quick tap
///   switches to tap counting.
/// - Esc cancels and is never part of a chord. 15 s with no result cancels.
/// - The side of a modifier comes from its key code. Both sides of one modifier mean "either side" in a hold.
/// - `pressed` is the live echo (canonical order).
public enum CaptureMode: String, Sendable { case auto, hold, tap }

public enum CaptureOutcome: Equatable, Sendable {
    case captured(String)
    case cancelled
    /// The capture ended with no chord and a reason code (`capture_single_tap`).
    case refused(String)
}

/// A live fact of a capture that does not end it.
public enum CaptureNotice: Equatable, Sendable {
    case tap(count: Int, token: String)
    case tooMany
}

public struct ChordRecorder: Sendable {
    public static let timeout: Double = 15
    public static let maxTapCount = 6

    private enum Phase { case undecided, hold, tap }

    public let startedAt: Double
    public let mode: CaptureMode
    private var phase: Phase
    /// Physical key codes down (modifier keys and keys).
    private var held: Set<UInt16> = []
    private var peak: Set<UInt16> = []
    private var soloAt: Double = 0
    private var tapToken: UInt16?
    private var counter = TapCounter(target: nil)
    private var lastWasHold = false
    private var tapEndsAt: Double?
    private var pendingNotices: [CaptureNotice] = []

    public init(startedAt: Double, mode: CaptureMode = .auto) {
        self.startedAt = startedAt
        self.mode = mode
        phase = mode == .hold ? .hold : mode == .tap ? .tap : .undecided
    }

    /// When `tick` must be called to end the capture by time.
    public var deadline: Double { startedAt + Self.timeout }
    public var nextDeadline: Double { min(deadline, tapEndsAt ?? .infinity) }

    public mutating func takeNotices() -> [CaptureNotice] {
        defer { pendingNotices = [] }
        return pendingNotices
    }

    public mutating func tick(at now: Double) -> CaptureOutcome? {
        if now >= deadline { return .cancelled }
        guard let end = tapEndsAt, now >= end else { return nil }
        tapEndsAt = nil
        let (count, hold) = (counter.count, lastWasHold)
        guard count >= Chord.tapCounts.lowerBound, let token = tapToken.flatMap(Token.physical) else {
            return finish(.refused("capture_single_tap"))
        }
        return finish(.captured(Chord(tokens: [token], tapCount: count, holdAfterTap: hold).canonicalString))
    }

    public mutating func handle(_ input: KeyInput, at now: Double) -> CaptureOutcome? {
        switch input {
        case .flagsChanged(let keyCode, let modifiers):
            guard let (modifier, _) = KeyCodes.modifierKeys[keyCode] else { return nil }
            if !modifiers.contains(modifier) {
                let family = held.filter { KeyCodes.modifierKeys[$0]?.0 == modifier }
                guard !family.isEmpty else { return nil }
                held.subtract(family)
                return released(keyCode, at: now)
            }
            if held.contains(keyCode) {
                held.remove(keyCode) // one side let go while the other is still down
                return released(keyCode, at: now)
            }
            pressed(keyCode, at: now)
            return nil
        case .keyDown(let keyCode, _, let isRepeat):
            if isRepeat { return nil }
            if keyCode == KeyCodes.escape { return .cancelled }
            pressed(keyCode, at: now)
            return nil
        case .keyUp(let keyCode):
            guard held.contains(keyCode) else { return nil }
            held.remove(keyCode)
            return released(keyCode, at: now)
        case .reset:
            held = []; peak = []; counter = TapCounter(target: nil); tapToken = nil; tapEndsAt = nil; lastWasHold = false
            if mode == .auto { phase = .undecided }
            return nil
        }
    }

    /// Keys held right now, in canonical order (modifiers, then keys). The live echo of the capture.
    public var pressed: [String] { Self.chord(codes: held).tokens.map(\.name) }

    // MARK: - Press and release

    private func distinctCount(_ codes: Set<UInt16>) -> Int { Self.chord(codes: codes).tokens.count }

    private mutating func pressed(_ code: UInt16, at now: Double) {
        guard Token.physical(code) != nil, !held.contains(code) else { return }
        switch phase {
        case .hold:
            guard distinctCount(held.union([code])) <= Chord.maxHoldTokens else { pendingNotices.append(.tooMany); return }
            held.insert(code)
            peak = held
        case .tap:
            if tapToken != code {
                if tapToken != nil, let name = Token.physical(code)?.name { pendingNotices.append(.tap(count: 0, token: name)) }
                counter = TapCounter(target: nil)
                tapToken = code
            }
            held.insert(code)
            _ = counter.press(at: now)
            lastWasHold = false
            tapEndsAt = nil
        case .undecided:
            held.insert(code)
            if distinctCount(held) >= 2 { phase = .hold }
            soloAt = now
            peak = held
        }
    }

    private mutating func released(_ code: UInt16, at now: Double) -> CaptureOutcome? {
        switch phase {
        case .hold:
            return finish(.captured(Self.chord(codes: peak).canonicalString))
        case .undecided:
            guard Timing.ms(now - soloAt) < Timing.ms(Timing.captureHoldAfter) else {
                return finish(.captured(Self.chord(codes: peak).canonicalString))
            }
            phase = .tap // one quick tap: count it, the next taps follow
            tapToken = code
            counter = TapCounter(target: nil)
            _ = counter.press(at: soloAt)
            tapReleased(code, at: now)
            return nil
        case .tap:
            tapReleased(code, at: now)
            return nil
        }
    }

    private mutating func tapReleased(_ code: UInt16, at now: Double) {
        guard code == tapToken, let name = Token.physical(code)?.name else { return }
        let before = counter.count
        switch counter.release(at: now) {
        case .tap(let count):
            guard count <= Self.maxTapCount else { return tooManyTaps(at: now) }
            pendingNotices.append(.tap(count: count, token: name))
        case .tooLong where before >= 1: // a long last press is the held press of `opt*3+hold`
            guard before + 1 <= Self.maxTapCount else { return tooManyTaps(at: now) }
            counter.restore(count: before + 1, at: now)
            lastWasHold = true
            pendingNotices.append(.tap(count: before + 1, token: name))
        default:
            return
        }
        tapEndsAt = now + Timing.captureTapEnd
    }

    private mutating func tooManyTaps(at now: Double) {
        counter.restore(count: Self.maxTapCount, at: now)
        pendingNotices.append(.tooMany)
        tapEndsAt = now + Timing.captureTapEnd
    }

    private mutating func finish(_ outcome: CaptureOutcome) -> CaptureOutcome {
        held = []; peak = []; counter = TapCounter(target: nil); tapToken = nil; tapEndsAt = nil; lastWasHold = false
        phase = mode == .hold ? .hold : mode == .tap ? .tap : .undecided
        return outcome
    }

    /// A hold of these keys. Both sides of one modifier give no side.
    static func chord(codes: Set<UInt16>) -> Chord {
        var modifiers: [Modifiers: Side] = [:]
        var tokens: [Token] = []
        for code in codes {
            if let (modifier, side) = KeyCodes.modifierKeys[code] {
                let known = modifiers[modifier]
                modifiers[modifier] = (known == nil || known == side) ? side : .any
            } else if let key = Token.key(code) {
                tokens.append(key)
            }
        }
        tokens += modifiers.map { Token.modifier($0.key, $0.value) }
        return Chord(tokens: tokens)
    }
}

/// Limits `capturePressed` to 60 per second. A change inside the gap waits in `pending` until `flush` (the
/// caller schedules it at `pendingDeadline`), so the last state is never lost.
public struct PressedThrottle: Sendable {
    public static let minGap: Double = 1.0 / 60.0
    private var lastSent: [String]?
    private var lastAt: Double = -.infinity
    public private(set) var pending: [String]?

    public init() {}

    public var pendingDeadline: Double? { pending == nil ? nil : lastAt + Self.minGap }

    /// Returns the keys to send now, or nil (unchanged, or too soon).
    public mutating func offer(_ keys: [String], at now: Double) -> [String]? {
        if keys == (pending ?? lastSent ?? []) { return nil }
        if now - lastAt >= Self.minGap { return send(keys, at: now) }
        pending = keys
        return nil
    }

    public mutating func flush(at now: Double) -> [String]? {
        guard let keys = pending, now - lastAt >= Self.minGap else { return nil }
        return send(keys, at: now)
    }

    private mutating func send(_ keys: [String], at now: Double) -> [String]? {
        pending = nil
        lastAt = now
        if keys == (lastSent ?? []) { return nil }
        lastSent = keys
        return keys
    }
}
