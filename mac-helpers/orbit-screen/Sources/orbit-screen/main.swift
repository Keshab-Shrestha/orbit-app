import AppKit
import CoreGraphics
import OrbitScreenCore

// Packaging/CI checks do not initialize AppKit, prompt for permissions or inspect the screen.
if CommandLine.arguments.contains("--selftest") {
  do {
    _ = try Command(line: #"{"id":"test","cmd":"status"}"#)
    _ = try HaltChord("ctrl+opt+esc")
    guard Bounds.image(width: 2560, height: 1600) == (1280, 800) else { exit(1) }
    guard takeoverSelfTest(), pointerSelfTest(), TakeoverClassifier.hidSystemStateID == Int64(CGEventSourceStateID.hidSystemState.rawValue)
    else { exit(1) }
    print("orbit-screen selftest ok (read-only, takeover and pointer rules)")
    exit(0)
  } catch { exit(1) }
}
let app = NSApplication.shared
if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--companion" {
  let directory = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
  guard let art = NSImage(contentsOf: directory.appendingPathComponent("nova.svg")) else { exit(1) }
  let companion = DesktopCompanion(art: art, directory: directory)
  companion.start()
  withExtendedLifetime(companion) { app.run() }
  exit(0)
}
let runtime = Runtime()
runtime.start()
app.run()
