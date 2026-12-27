import CoreFoundation
import Foundation

public enum ScreenFault: String, Error {
  case badJSON = "bad_json"
  case badCommand = "bad_command"
  case badField = "bad_field"
  case badID = "bad_id"
  case badChord = "bad_halt_chord"
}
public struct Command {
  public let id: String
  public let name: String
  public let fields: [String: Any]
  public init(line: String) throws {
    guard line.utf8.count <= 8192, let data = line.data(using: .utf8),
      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { throw ScreenFault.badJSON }
    guard let id = object["id"] as? String, !id.isEmpty, id.utf8.count <= 64,
      id.utf8.allSatisfy({
        (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45
          || $0 == 95
      })
    else { throw ScreenFault.badID }
    guard let name = object["cmd"] as? String else { throw ScreenFault.badCommand }
    let allowed: Set<String>
    switch name {
    case "heartbeat", "status", "disarm", "requestPermissions", "quit": allowed = ["id", "cmd"]
    case "arm": allowed = ["id", "cmd", "session_id", "halt_chord"]
    case "agent_input": allowed = ["id", "cmd"]
    case "takeover_watch": allowed = ["id", "cmd", "on"]
    case "release_held_input": allowed = ["id", "cmd", "scope"]
    case "resolve": allowed = ["id", "cmd", "app"]
    case "look": allowed = ["id", "cmd", "pid", "bundle_id"]
    case "capture": allowed = ["id", "cmd", "pid", "bundle_id", "window_id"]
    case "pointer": allowed = ["id", "cmd", "x", "y", "kind", "w", "h", "label", "shape"]
    case "pointer_hide": allowed = ["id", "cmd"]
    default: throw ScreenFault.badCommand
    }
    guard Set(object.keys).isSubset(of: allowed) else { throw ScreenFault.badField }
    switch name {
    case "arm":
      guard let sid = object["session_id"] as? String, !sid.isEmpty, sid.utf8.count <= 64,
        let chord = object["halt_chord"] as? String
      else { throw ScreenFault.badField }
      _ = try HaltChord(chord)
    case "takeover_watch":
      guard let on = object["on"] as? NSNumber, CFGetTypeID(on) == CFBooleanGetTypeID() else {
        throw ScreenFault.badField
      }
    case "release_held_input":
      guard let scope = object["scope"] as? String, ReleaseScope(rawValue: scope) != nil else {
        throw ScreenFault.badField
      }
    case "resolve":
      guard let app = object["app"] as? String, !app.isEmpty, app.count <= 200 else {
        throw ScreenFault.badField
      }
    case "look", "capture":
      guard let pid = Self.integer(object["pid"]), pid > 0, pid <= Int(Int32.max),
        let bundle = object["bundle_id"] as? String, !bundle.isEmpty, bundle.count <= 200
      else { throw ScreenFault.badField }
      if name == "capture" {
        guard let window = Self.integer(object["window_id"]), window > 0, window <= Int(UInt32.max)
        else { throw ScreenFault.badField }
      }
    case "pointer": _ = try PointerRequest(fields: object)
    default: break
    }
    self.id = id
    self.name = name
    self.fields = object
  }
  private static func integer(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
      number.doubleValue.rounded() == number.doubleValue
    else { return nil }
    return Int(exactly: number.doubleValue)
  }
}

/// Carbon registers a chord, rather than recording the keyboard. Side-specific/Fn chords are refused.
public struct HaltChord {
  public let keyCode: UInt32
  public let modifiers: UInt32
  public init(_ text: String) throws {
    let parts = text.lowercased().split(separator: "+", omittingEmptySubsequences: false).map(
      String.init)
    guard (2...4).contains(parts.count), Set(parts).count == parts.count else {
      throw ScreenFault.badChord
    }
    var flags: UInt32 = 0
    for part in parts.dropLast() {
      switch part {
      case "cmd": flags |= 1 << 8
      case "shift": flags |= 1 << 9
      case "opt": flags |= 1 << 11
      case "ctrl": flags |= 1 << 12
      default: throw ScreenFault.badChord
      }
    }
    guard let code = Self.keys[parts.last!] else { throw ScreenFault.badChord }
    keyCode = code
    modifiers = flags
  }
  private static let keys: [String: UInt32] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
    "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
    "o": 31, "u": 32, "i": 34, "p": 35,
    "return": 36, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46, "tab": 48, "space": 49, "esc": 53,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101,
    "f10": 109, "f11": 103, "f12": 111,
    "f13": 105, "f14": 107, "f15": 113, "f16": 106, "f17": 64, "f18": 79, "f19": 80, "f20": 90,
  ]
}
public enum Bounds {
  public static func label(_ text: String) -> String {
    String(
      text.unicodeScalars.filter {
        !CharacterSet.controlCharacters.contains($0)
          && ![0x202A, 0x202B, 0x202C, 0x202D, 0x202E, 0x2066, 0x2067, 0x2068, 0x2069].contains(
            Int($0.value))
      }.prefix(200))
  }
  public static func image(width: Int, height: Int) -> (Int, Int) {
    guard width > 0, height > 0 else { return (0, 0) }
    let scale = min(1, 1280 / Double(max(width, height)))
    return (max(1, Int(Double(width) * scale)), max(1, Int(Double(height) * scale)))
  }
}

/// A read result is valid only for the lease that started it. Clock values are monotonic seconds.
public struct ReadLease {
  public private(set) var session: String?
  public private(set) var epoch: UInt64 = 0
  private var lastHeartbeat: Double = 0
  public init() {}
  public mutating func arm(_ session: String, now: Double) {
    epoch &+= 1
    self.session = session
    lastHeartbeat = now
  }
  @discardableResult
  public mutating func heartbeat(now: Double) -> Bool {
    guard !expired(now: now) else { return false }
    lastHeartbeat = now
    return true
  }
  public mutating func halt() {
    epoch &+= 1
    session = nil
  }
  public func expired(now: Double) -> Bool { session != nil && now - lastHeartbeat > 3 }
  public func accepts(epoch: UInt64, now: Double) -> Bool {
    session != nil && self.epoch == epoch && !expired(now: now)
  }
}

public enum ReadPrivacy {
  public static func isSecret(role: String, subrole: String, metadata: String) -> Bool {
    if role.lowercased().contains("secure") || subrole.lowercased().contains("secure") {
      return true
    }
    let text = metadata.folding(
      options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive],
      locale: Locale(identifier: "en_US_POSIX"))
    return [
      "password", "passcode", "pin", "passphrase", "pass phrase", "secret", "token", "credential",
      "verification code", "security code", "one time", "otp", "cvv", "cvc", "card number",
      "credit card", "recovery key", "recovery phrase", "seed phrase", "api key", "access key",
      "private key", "social security", "ssn", "account number", "iban", "routing number",
    ].contains(where: text.contains)
  }
  /// Text bodies are useful for read-only inspection. Single-line input values stay unread.
  public static func readsValue(role: String) -> Bool {
    role == "AXStaticText" || role == "AXTextArea"
  }
}
