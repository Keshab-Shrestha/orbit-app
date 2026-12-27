import Foundation
import OrbitScreenCore

enum Out {
  static let lock = NSLock()
  static func send(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value), data.count <= 2_000_000
    else { return }
    lock.lock()
    defer { lock.unlock() }
    FileHandle.standardOutput.write(data + Data([10]))
  }
  static func reply(_ id: String, _ value: [String: Any]) {
    var v = value
    v["id"] = id
    send(v)
  }
  static func failure(_ id: String, _ code: String) { reply(id, ["ok": false, "code": code]) }
}
final class Input {
  static func start(_ handler: @escaping (String) -> Void, end: @escaping () -> Void) {
    Thread {
      var data = Data()
      var dropping = false
      while true {
        let chunk = FileHandle.standardInput.availableData
        if chunk.isEmpty { break }
        for byte in chunk {
          if byte == 10 {
            if !dropping, !data.isEmpty, let text = String(data: data, encoding: .utf8) {
              DispatchQueue.main.async { handler(text) }
            }
            data.removeAll(keepingCapacity: true)
            dropping = false
          } else if !dropping {
            data.append(byte)
            if data.count > 8192 {
              data.removeAll(keepingCapacity: true)
              dropping = true
              Out.send(["event": "error", "code": "line_too_long"])
            }
          }
        }
      }
      DispatchQueue.main.async { end() }
    }.start()
  }
}
