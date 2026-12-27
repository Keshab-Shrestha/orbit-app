import AppKit
import OrbitKeysCore
import Foundation

// orbit-keys: line JSON on stdio. See README.md. `--selftest` touches no tap, no hot key, no input and no window.
if CommandLine.arguments.contains("--selftest") { exit(SelfTest.run()) }
if CommandLine.arguments.contains("--version") {
    print("orbit-keys protocol \(protocolVersion)")
    exit(0)
}

// A background helper: no Dock icon, no window. The application loop is needed for system hot keys.
let application = NSApplication.shared
application.setActivationPolicy(.prohibited)
let runtime = Runtime()
StdinReader(onLine: { runtime.handleLine($0) }, onEnd: { runtime.shutdown() }).start()
runtime.start()
application.run()
