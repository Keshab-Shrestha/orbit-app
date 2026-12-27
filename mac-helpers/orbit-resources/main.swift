import AppKit
import ApplicationServices

struct ProjectApp: Encodable {
    let id: String
    let name: String
    let item: String?
    let active: Bool
    let health: String?
}

func projectItem(_ app: NSRunningApplication, root: URL, browser: Bool, health: inout String?) -> String? {
    guard AXIsProcessTrusted() else { health = "Accessibility unavailable"; return nil }
    let element = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(element, 0.4)
    var focused: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, kAXFocusedWindowAttribute as CFString, &focused)
    health = status == .cannotComplete ? "Window did not respond" : status == .success ? "Window available" : "No focused window"
    guard status == .success,
          let focused, CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
    let window = focused as! AXUIElement
    AXUIElementSetMessagingTimeout(window, 0.4)
    for key in [kAXDocumentAttribute, kAXURLAttribute] {
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(window, key as CFString, &raw) == .success else { continue }
        let value = (raw as? URL)?.absoluteString ?? (raw as? String) ?? ""
        guard !value.isEmpty, value.utf8.count < 8192 else { continue }
        let url = value.hasPrefix("/") ? URL(fileURLWithPath: value) : URL(string: value)
        guard let url else { continue }
        if url.isFileURL, url.host == nil || url.host == "" || url.host == "localhost" {
            let prefix = root.resolvingSymlinksInPath().path + "/"
            let path = url.standardizedFileURL.resolvingSymlinksInPath().path
            if path.hasPrefix(prefix), path.count > prefix.count,
               path.rangeOfCharacter(from: .controlCharacters) == nil {
                return String(path.dropFirst(prefix.count).prefix(512))
            }
        } else if browser, ["http", "https"].contains(url.scheme), let host = url.host,
                  !host.isEmpty {
            return host
        }
    }
    return nil
}

if CommandLine.arguments.count == 4 && CommandLine.arguments[1] == "project-apps" {
    let allowed = ["com.apple.finder", "com.apple.Terminal", "com.googlecode.iterm2",
                   "com.microsoft.VSCode", "com.todesktop.230313mzl4w4u92", "com.apple.dt.Xcode",
                   "com.apple.TextEdit", "dev.zed.Zed", "com.sublimetext.4"]
    let browsers = ["com.apple.Safari", "com.google.Chrome", "org.mozilla.firefox",
                    "com.brave.Browser", "com.microsoft.edgemac", "company.thebrowser.Browser"]
    let root = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
    let selected = CommandLine.arguments[3]
    var seen = Set<String>()
    let rows = NSWorkspace.shared.runningApplications.compactMap { app -> ProjectApp? in
        guard let id = app.bundleIdentifier, allowed.contains(id) || browsers.contains(id),
              app.activationPolicy == .regular, !app.isTerminated,
              selected.isEmpty || id == selected, seen.insert(id).inserted else { return nil }
        var health: String?
        let item = selected == id ? projectItem(app, root: root, browser: browsers.contains(id), health: &health) : nil
        return ProjectApp(id: id, name: app.localizedName ?? id, item: item, active: app.isActive, health: health)
    }
    FileHandle.standardOutput.write(try JSONEncoder().encode(rows))
    exit(0)
}

import Foundation
import Darwin

if CommandLine.arguments.dropFirst().first == "mac-step" {
    try performMacStep()
    exit(0)
}

struct Volume: Encodable {
    let root: String
    let uuid: String?
    let free: Int?
    let total: Int?
    let readOnly: Bool
    let device: Int
}

struct Sample: Encodable {
    let pressure: Int32?
    let swap: UInt64?
    let thermal: String
    let lowPower: Bool
    let volumes: [Volume]
}

func pressureLevel() -> Int32? {
    var level: Int32 = 0
    var length = MemoryLayout.size(ofValue: level)
    return sysctlbyname("kern.memorystatus_vm_pressure_level", &level, &length, nil, 0) == 0 ? level : nil
}

func swapUsed() -> UInt64? {
    var usage = xsw_usage()
    var length = MemoryLayout.size(ofValue: usage)
    return sysctlbyname("vm.swapusage", &usage, &length, nil, 0) == 0 ? usage.xsu_used : nil
}

if CommandLine.arguments.count == 5 && CommandLine.arguments[1] == "trash-log" {
    let args = CommandLine.arguments
    guard let home = ProcessInfo.processInfo.environment["ORBIT_HOME"],
          let index = Int(args[2]), (1...99).contains(index) else { exit(2) }
    let log = URL(fileURLWithPath: home).appendingPathComponent("userdata/logs/server.trace.ndjson.\(index)")
    var info = stat()
    guard log.resolvingSymlinksInPath().path == log.path, lstat(log.path, &info) == 0,
          (info.st_mode & S_IFMT) == S_IFREG, info.st_uid == getuid(), info.st_nlink == 1,
          String(info.st_ino) == args[3], String(info.st_size) == args[4],
          time(nil) - info.st_mtimespec.tv_sec > 14 * 86400 else { exit(3) }
    try FileManager.default.trashItem(at: log, resultingItemURL: nil)
    exit(0)
}

let keys: Set<URLResourceKey> = [
    .volumeUUIDStringKey, .volumeAvailableCapacityKey, .volumeTotalCapacityKey,
    .volumeIsReadOnlyKey, .volumeIsLocalKey
]
let root = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
let disks = FileManager.default.mountedVolumeURLs(includingResourceValuesForKeys: nil, options: []) ?? []
let volumes = ([root] + disks.filter { $0.deletingLastPathComponent().path == "/Volumes" }).compactMap { url -> Volume? in
    guard let info = try? url.resourceValues(forKeys: keys), info.volumeIsLocal == true else { return nil }
    var attrs = stat()
    guard stat(url.path, &attrs) == 0 else { return nil }
    return Volume(root: url == root ? "/" : url.path, uuid: info.volumeUUIDString,
                  free: info.volumeAvailableCapacity, total: info.volumeTotalCapacity,
                  readOnly: info.volumeIsReadOnly ?? true, device: Int(attrs.st_dev))
}
let process = ProcessInfo.processInfo
let thermal: String
switch process.thermalState {
case .nominal: thermal = "nominal"
case .fair: thermal = "fair"
case .serious: thermal = "serious"
case .critical: thermal = "critical"
@unknown default: thermal = "unknown"
}
let lowPower: Bool
if #available(macOS 12.0, *) { lowPower = process.isLowPowerModeEnabled } else { lowPower = false }
let sample = Sample(pressure: pressureLevel(), swap: swapUsed(), thermal: thermal,
                    lowPower: lowPower, volumes: volumes)
FileHandle.standardOutput.write(try JSONEncoder().encode(sample))
