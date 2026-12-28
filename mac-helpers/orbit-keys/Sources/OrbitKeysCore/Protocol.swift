import Foundation

/// The stdio protocol: one JSON object per line, UTF-8. The helper never logs typed text or transcripts,
/// and its error messages carry codes only.

public let protocolVersion = 1
/// Longest accepted input line, in bytes. A 20000-character text can take up to 4 bytes per scalar plus escapes.
public let maxLineBytes = 128 * 1024
public let maxTextCharacters = 20_000
public let maxRequestIdCharacters = 128
public let defaultDictateChord = "rightOpt+rightCmd"
public let defaultTalkChord = "ctrl+opt"

public enum Command: Equatable, Sendable {
    case configure(dictate: String, talk: String, enabled: Bool)
    case insert(id: String, text: String)
    case permissions
    case requestPermissions
    case captureChord(mode: CaptureMode)
    case cancelCapture
    case indicate(IndicatorPhase)
    case quit
}

/// A refused line. The message is a code, never the line.
public struct CodecError: Error, Equatable, Sendable {
    public let code: String
    public init(_ code: String) { self.code = code }
}

public enum InsertMethod: String, Sendable { case accessibility, paste, clipboard }

public enum Event: Equatable, Sendable {
    /// `swallow`: the helper can stop the plain keys of an active chord from typing (active tap, Accessibility granted).
    case ready(swallow: Bool)
    case hold(HoldEvent, at: Int64)
    /// `swallow` is false while the tap is listen-only: then the keys of a chord also type.
    case permissions(inputMonitoring: Bool, accessibility: Bool, swallow: Bool)
    case inserted(id: String, ok: Bool, method: InsertMethod, reason: String?)
    case error(code: String, message: String)
    case captured(chord: String)
    case captureCancelled
    /// The tap is installed: the helper now hears keys (ADR-039).
    case captureReady
    /// Keys held now, canonical order. Sent on every change during a capture, at most 60 per second.
    case capturePressed(keys: [String])
    /// A tap completed during a capture. `count` 0 means a different token started the count again.
    case captureTap(count: Int, token: String)
}

public enum Codec {
    public static func decode(_ line: String) -> Result<Command, CodecError> {
        guard line.utf8.count <= maxLineBytes else { return .failure(CodecError("line_too_long")) }
        guard let data = line.data(using: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return .failure(CodecError("bad_json"))
        }
        guard let cmd = object["cmd"] as? String else { return .failure(CodecError("missing_cmd")) }
        switch cmd {
        case "configure":
            let dictate = object["dictate"] as? String ?? defaultDictateChord
            let talk = object["talk"] as? String ?? defaultTalkChord
            guard dictate.count <= 64, talk.count <= 64 else { return .failure(CodecError("bad_configure")) }
            if let enabled = object["enabled"], !(enabled is Bool) { return .failure(CodecError("bad_configure")) }
            return .success(.configure(dictate: dictate, talk: talk, enabled: object["enabled"] as? Bool ?? true))
        case "insert":
            guard let id = object["id"] as? String, !id.isEmpty, id.count <= maxRequestIdCharacters else {
                return .failure(CodecError("bad_insert_id"))
            }
            guard let text = object["text"] as? String else { return .failure(CodecError("bad_insert_text")) }
            guard text.count <= maxTextCharacters else { return .failure(CodecError("text_too_long")) }
            return .success(.insert(id: id, text: text))
        case "permissions": return .success(.permissions)
        case "requestPermissions": return .success(.requestPermissions)
        case "captureChord":
            guard let raw = object["mode"] else { return .success(.captureChord(mode: .auto)) }
            guard let text = raw as? String, let mode = CaptureMode(rawValue: text) else { return .failure(CodecError("bad_capture_mode")) }
            return .success(.captureChord(mode: mode))
        case "cancelCapture": return .success(.cancelCapture)
        case "indicate":
            guard let raw = object["phase"] as? String, let phase = IndicatorPhase(rawValue: raw) else { return .failure(CodecError("bad_indicator")) }
            return .success(.indicate(phase))
        case "quit": return .success(.quit)
        default: return .failure(CodecError("unknown_cmd"))
        }
    }

    public static func encode(_ event: Event) -> String {
        var o: [String: Any]
        switch event {
        case .ready(let swallow):
            o = ["event": "ready", "version": protocolVersion, "swallow": swallow]
        case .hold(let hold, let at):
            o = ["event": "hold", "id": hold.id.rawValue, "phase": hold.phase.rawValue, "at": at]
        case .permissions(let inputMonitoring, let accessibility, let swallow):
            o = ["event": "permissions", "inputMonitoring": inputMonitoring, "accessibility": accessibility, "swallow": swallow]
        case .inserted(let id, let ok, let method, let reason):
            o = ["event": "inserted", "id": id, "ok": ok, "method": method.rawValue, "reason": reason as Any? ?? NSNull()]
        case .error(let code, let message):
            o = ["event": "error", "code": code, "message": message]
        case .captured(let chord):
            o = ["event": "captured", "chord": chord]
        case .captureCancelled:
            o = ["event": "captureCancelled"]
        case .captureReady:
            o = ["event": "captureReady"]
        case .capturePressed(let keys):
            o = ["event": "capturePressed", "keys": keys]
        case .captureTap(let count, let token):
            o = ["event": "captureTap", "count": count, "token": token]
        }
        let data = (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data("{}".utf8)
        return String(decoding: data, as: UTF8.self)
    }
}
