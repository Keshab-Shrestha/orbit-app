import OrbitKeysCore
import Foundation

/// The only writer of stdout. One line per event. Nothing else is ever printed there.
enum Out {
    private static let lock = NSLock()

    static func send(_ event: Event) {
        let line = Codec.encode(event) + "\n"
        lock.lock()
        defer { lock.unlock() }
        FileHandle.standardOutput.write(Data(line.utf8))
    }

    static func error(_ code: String, _ message: String = "") {
        send(.error(code: code, message: message.isEmpty ? code : message))
    }

    /// Diagnostics go to stderr and carry codes only: never a line of input, never text.
    static func diag(_ code: String) {
        FileHandle.standardError.write(Data("orbit-keys: \(code)\n".utf8))
    }
}
