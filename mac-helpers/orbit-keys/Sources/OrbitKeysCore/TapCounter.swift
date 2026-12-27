/// Timing of tap sequences (`opt*3`), in seconds. Compared in whole milliseconds, so 299 ms is short and 300 ms is not.
public enum Timing {
    /// A press shorter than this is a tap. A press of this length or more is a hold.
    public static let tapMaxPress = 0.3
    /// The next press must come less than this after the last release, or the count starts again.
    public static let tapMaxGap = 0.35
    /// Chord capture: this long after the last tap release the sequence is complete.
    public static let captureTapEnd = 0.7
    /// Chord capture: a single token held this long is a hold, not a tap.
    public static let captureHoldAfter = 0.3

    static func ms(_ seconds: Double) -> Int { Int((seconds * 1000).rounded()) }
    static func isShortPress(_ duration: Double) -> Bool { ms(duration) < ms(tapMaxPress) }
    static func isInGap(_ gap: Double) -> Bool { ms(gap) < ms(tapMaxGap) }
}

/// Counts taps of one token. Pure and clock-free: the caller passes the time.
struct TapCounter: Sendable {
    enum Release: Equatable, Sendable { case none, tap(count: Int), tooLong }

    /// The count at which the sequence is complete, or nil (chord capture counts without a target).
    let target: Int?
    private(set) var count = 0
    private var pressedAt: Double?
    private var lastRelease: Double = -.infinity

    init(target: Int?) { self.target = target }

    /// A press of the token. Returns true when this press is the Nth of a sequence that is still valid.
    mutating func press(at now: Double) -> Bool {
        if count > 0 && !Timing.isInGap(now - lastRelease) { count = 0 }
        pressedAt = now
        return target.map { count + 1 == $0 } ?? false
    }

    /// The token went up. A short press adds one to the count; a long one ends the sequence.
    mutating func release(at now: Double) -> Release {
        guard let start = pressedAt else { return .none }
        pressedAt = nil
        guard Timing.isShortPress(now - start) else { count = 0; return .tooLong }
        count += 1
        lastRelease = now
        return .tap(count: count)
    }

    /// Chord capture only: a long last press counts as the final, held press.
    mutating func restore(count n: Int, at now: Double) { count = n; lastRelease = now; pressedAt = nil }

    mutating func reset() { count = 0; pressedAt = nil }
}
