import AppKit
import ApplicationServices
import CoreGraphics
import OrbitScreenCore
import ScreenCaptureKit

struct ReadFailure: Error { let code: String }
enum ScreenReader {
  static func permissions() -> [String: Any] {
    [
      "accessibility": AXIsProcessTrusted(), "screenRecording": CGPreflightScreenCaptureAccess(),
      "inputMonitoring": CGPreflightListenEventAccess(),
    ]
  }
  static func resolve(_ name: String) throws -> [String: Any] {
    let matches = NSWorkspace.shared.runningApplications.filter {
      $0.bundleIdentifier?.caseInsensitiveCompare(name) == .orderedSame
        || $0.localizedName?.caseInsensitiveCompare(name) == .orderedSame
    }
    guard matches.count == 1, let app = matches.first, let bundle = app.bundleIdentifier,
      app.processIdentifier != ProcessInfo.processInfo.processIdentifier
    else { throw ReadFailure(code: matches.count > 1 ? "app_ambiguous" : "app_not_running") }
    return [
      "pid": Int(app.processIdentifier), "bundle_id": bundle,
      "name": Bounds.label(app.localizedName ?? bundle),
    ]
  }
  static func identity(pid: pid_t, bundle: String) throws {
    guard NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == bundle else {
      throw ReadFailure(code: "owner_changed")
    }
  }
  static func attribute(_ element: AXUIElement, _ name: CFString) -> CFTypeRef? {
    AXUIElementSetMessagingTimeout(element, 0.15)
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name, &value) == .success ? value : nil
  }
  static func string(_ element: AXUIElement, _ name: CFString) -> String {
    attribute(element, name) as? String ?? ""
  }
  static func rect(_ window: AXUIElement) -> CGRect? {
    guard let p = attribute(window, kAXPositionAttribute as CFString),
      CFGetTypeID(p) == AXValueGetTypeID(),
      let s = attribute(window, kAXSizeAttribute as CFString), CFGetTypeID(s) == AXValueGetTypeID()
    else { return nil }
    var position = CGPoint.zero
    var size = CGSize.zero
    guard AXValueGetValue(p as! AXValue, .cgPoint, &position),
      AXValueGetValue(s as! AXValue, .cgSize, &size)
    else { return nil }
    return CGRect(origin: position, size: size)
  }
  static func windows(pid: pid_t) -> [[String: Any]] {
    (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
      as? [[String: Any]] ?? []).filter {
        ($0[kCGWindowOwnerPID as String] as? Int) == Int(pid)
          && ($0[kCGWindowLayer as String] as? Int) == 0
      }
  }
  static func look(pid: pid_t, bundle: String) throws -> [String: Any] {
    guard AXIsProcessTrusted(), CGPreflightScreenCaptureAccess() else {
      throw ReadFailure(code: "permissions_missing")
    }
    try identity(pid: pid, bundle: bundle)
    let app = AXUIElementCreateApplication(pid)
    guard let value = attribute(app, kAXFocusedWindowAttribute as CFString),
      CFGetTypeID(value) == AXUIElementGetTypeID()
    else { throw ReadFailure(code: "no_window") }
    let window = value as! AXUIElement
    guard let bounds = rect(window) else { throw ReadFailure(code: "no_window") }
    let matching = windows(pid: pid).filter { row in
      guard let dictionary = row[kCGWindowBounds as String] as? [String: Any],
        let cg = CGRect(dictionaryRepresentation: dictionary as CFDictionary)
      else { return false }
      return abs(cg.minX - bounds.minX) < 2 && abs(cg.minY - bounds.minY) < 2
        && abs(cg.width - bounds.width) < 2 && abs(cg.height - bounds.height) < 2
    }
    guard matching.count == 1, let windowID = matching[0][kCGWindowNumber as String] as? UInt32
    else { throw ReadFailure(code: "window_identity_ambiguous") }
    let focused = attribute(app, kAXFocusedUIElementAttribute as CFString)
    let deadline = ProcessInfo.processInfo.systemUptime + 2
    var elements: [[String: Any]] = []
    var queue: [(AXUIElement, Int)] = [(window, 0)]
    var seen: [AXUIElement] = []
    var focusedID: Int?
    var truncated = false
    while !queue.isEmpty && seen.count < 250 && ProcessInfo.processInfo.systemUptime < deadline {
      let (node, depth) = queue.removeFirst()
      if seen.contains(where: { CFEqual($0, node) }) { continue }
      seen.append(node)
      let role = string(node, kAXRoleAttribute as CFString)
      let subrole = string(node, kAXSubroleAttribute as CFString)
      let title = string(node, kAXTitleAttribute as CFString)
      let detail = string(node, kAXDescriptionAttribute as CFString)
      let description = title.isEmpty ? detail : title
      let secret = ReadPrivacy.isSecret(
        role: role, subrole: subrole, metadata: title + " " + detail)
      // Never request a secure or single-line field value, or descend into a secure subtree.
      let content =
        !secret && ReadPrivacy.readsValue(role: role)
        ? Bounds.label(string(node, kAXValueAttribute as CFString)) : ""
      let text =
        secret
        ? "[secure field]"
        : (content.isEmpty || content == description
          ? description : [description, content].filter { !$0.isEmpty }.joined(separator: ": "))
      if !role.isEmpty {
        let id = elements.count + 1
        elements.append(["id": id, "role": Bounds.label(role), "label": Bounds.label(text)])
        if let focused, CFEqual(node, focused) { focusedID = id }
      }
      if !secret {
        var childCount: CFIndex = 0
        _ = AXUIElementGetAttributeValueCount(node, kAXChildrenAttribute as CFString, &childCount)
        if depth >= 8 {
          truncated = truncated || childCount > 0
          continue
        }
        if childCount > 64 || childCount > max(0, 250 - seen.count - queue.count) {
          truncated = true
        }
        var children: CFArray?
        if AXUIElementCopyAttributeValues(node, kAXChildrenAttribute as CFString, 0, 64, &children)
          == .success,
          let children = children as? [AXUIElement]
        {
          queue.append(
            contentsOf: children.prefix(max(0, 250 - seen.count - queue.count)).map {
              ($0, depth + 1)
            })
        }
      }
    }
    try identity(pid: pid, bundle: bundle)
    guard
      windows(pid: pid).contains(where: { ($0[kCGWindowNumber as String] as? UInt32) == windowID })
    else { throw ReadFailure(code: "owner_changed") }
    var result: [String: Any] = [
      "window_id": windowID, "pid": Int(pid), "bundle_id": bundle, "elements": elements,
      "truncated": truncated || !queue.isEmpty,
    ]
    if let focusedID { result["focused"] = focusedID }
    return result
  }
  @available(macOS 14.0, *)
  static func capture(pid: pid_t, bundle: String, windowID: UInt32) async throws -> [String: Any] {
    guard CGPreflightScreenCaptureAccess() else {
      throw ReadFailure(code: "screen_recording_denied")
    }
    try identity(pid: pid, bundle: bundle)
    let content = try await SCShareableContent.excludingDesktopWindows(
      true, onScreenWindowsOnly: true)
    guard
      let window = content.windows.first(where: {
        $0.windowID == windowID && $0.owningApplication?.processID == pid
          && $0.owningApplication?.bundleIdentifier == bundle
      })
    else { throw ReadFailure(code: "owner_changed") }
    let (width, height) = Bounds.image(
      width: Int(window.frame.width), height: Int(window.frame.height))
    let configuration = SCStreamConfiguration()
    configuration.width = width
    configuration.height = height
    configuration.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(
      contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: configuration
    )
    try identity(pid: pid, bundle: bundle)
    guard image.width <= 1280, image.height <= 1280,
      let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]),
      png.count <= 1_000_000
    else { throw ReadFailure(code: "image_too_large") }
    return [
      "window_id": windowID, "width": image.width, "height": image.height,
      "png_base64": png.base64EncodedString(),
    ]
  }
}
