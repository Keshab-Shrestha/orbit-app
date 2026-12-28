/// What the on-screen indicator says while a dictation goes to another app. The words are fixed: never dictated text.
public enum IndicatorPhase: String, CaseIterable, Sendable {
    case hidden, preparing, listening, transcribing, copied, unheard, failed

    public var text: String? {
        switch self {
        case .hidden: return nil
        case .preparing: return "Starting microphone"
        case .listening: return "Listening"
        case .transcribing: return "Typing"
        case .copied: return "Could not type here. Press ⌘V to paste"
        case .unheard: return "No words heard"
        case .failed: return "Dictation failed. Open Orbit for details"
        }
    }

    /// A result stays on screen for a moment after the dictation ends.
    public var isResult: Bool { self == .copied || self == .unheard || self == .failed }
}
