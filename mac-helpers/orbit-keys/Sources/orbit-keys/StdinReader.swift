import OrbitKeysCore
import Foundation

/// Reads stdin on its own thread and hands each complete line to `onLine` on the main queue.
/// A line longer than the limit is dropped (with one `line_too_long` error), not buffered.
final class StdinReader {
    private let onLine: (String) -> Void
    private let onEnd: () -> Void

    init(onLine: @escaping (String) -> Void, onEnd: @escaping () -> Void) {
        self.onLine = onLine
        self.onEnd = onEnd
    }

    func start() {
        let thread = Thread { [onLine, onEnd] in
            var buffer = Data()
            var dropping = false
            let input = FileHandle.standardInput
            while true {
                let chunk = input.availableData
                if chunk.isEmpty { break }
                for byte in chunk {
                    if byte == 0x0A {
                        if dropping {
                            dropping = false
                        } else if !buffer.isEmpty {
                            let line = String(decoding: buffer, as: UTF8.self)
                            DispatchQueue.main.async { onLine(line) }
                        }
                        buffer.removeAll(keepingCapacity: true)
                    } else if !dropping {
                        buffer.append(byte)
                        if buffer.count > maxLineBytes {
                            dropping = true
                            buffer.removeAll(keepingCapacity: true)
                            Out.error("line_too_long")
                        }
                    }
                }
            }
            DispatchQueue.main.async { onEnd() }
        }
        thread.name = "orbit-keys-stdin"
        thread.start()
    }
}
