import AppKit
import Foundation

private struct MacStep: Decodable {
    let kind: String
    let root: String
    let text: String
    let link: String
    let when: Int64
    let calendar: String
    let away: Bool
}

private func result(_ message: String, _ state: String = "done") throws {
    FileHandle.standardOutput.write(try JSONEncoder().encode(["state":state, "message":message]))
}

private func openTarget(_ target: URL, with id: String) throws {
    guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else {
        return try result("Application unavailable. Restore it and resume.", "paused")
    }
    var launched = false
    var returned = false
    NSWorkspace.shared.open([target], withApplicationAt: app, configuration: .init()) { running, error in
        launched = error == nil && running?.bundleIdentifier == id && running?.isTerminated == false
        returned = true
    }
    let end = Date().addingTimeInterval(7)
    while !returned && Date() < end {
        RunLoop.current.run(until: Date().addingTimeInterval(0.05))
    }
    try result(launched ? "App accepted the open request. Check the window." : "Check the app before trying again.", launched ? "accepted" : "unknown")
}

func performMacStep() throws {
    let input = try JSONDecoder().decode(MacStep.self, from: FileHandle.standardInput.readDataToEndOfFile())
    let events: [CGEventType] = [.keyDown, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown, .mouseMoved, .scrollWheel, .leftMouseDragged]
    let idle = events.map { CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: $0) }.min() ?? 0
    let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
    if input.away && (!idle.isFinite || idle < 60 || idle > 86400) {
        return try result("Waiting for a minute of idle time.", "waiting")
    }
    if ProcessInfo.processInfo.thermalState == .critical || (pressureLevel() ?? 0) >= 4 {
        return try result("Mac under heavy pressure. Resume when resources recover.", "paused")
    }
    if input.kind == "check" { return try result("Mac ready") }
    guard !input.away && front == "dev.orbit.app" else {
        return try result("Your Mac is in use. Return to Orbit to continue.", "paused")
    }
    let root = URL(fileURLWithPath: input.root, isDirectory: true)
    switch input.kind {
    case "finder": try openTarget(root, with: "com.apple.finder")
    case "terminal": try openTarget(root, with: "com.apple.Terminal")
    case "editor": try openTarget(root, with: "com.microsoft.VSCode")
    case "browser":
        guard let site = URL(string: input.link), site.scheme == "https", site.host != nil,
              site.user == nil, site.password == nil else { return try result("Check the HTTPS address.", "paused") }
        try openTarget(site, with: "com.apple.Safari")
    case "note", "calendar", "reminder":
        try createItem(input)
    case "clipboard":
        let board = NSPasteboard.general
        board.clearContents()
        guard board.setString(input.text, forType: .string), board.string(forType: .string) == input.text else {
            return try result("Clipboard changed. Check before copying again.", "unknown")
        }
        try result("Clipboard text verified")
    default: try result("Unsupported action", "paused")
    }
}

private func createItem(_ input: MacStep) throws {
    let script = #"""
    ObjC.import("Foundation")
    function run() {
        const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
        const payload = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)))
        const text = payload.text
        const date = new Date(payload.when)
        if (payload.kind === "note") {
            const app = Application("com.apple.Notes")
            const html = text.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\n/g,"<br>")
            const item = app.Note({body:html})
            app.defaultAccount.defaultFolder.notes.push(item)
            return item.id() ? "saved" : "unknown"
        }
        if (payload.kind === "reminder") {
            const app = Application("com.apple.reminders")
            const item = app.Reminder({name:text, remindMeDate:date})
            app.defaultList.reminders.push(item)
            return item.id() && item.name() === text ? "saved" : "unknown"
        }
        const app = Application("com.apple.iCal")
        const calendars = app.calendars.whose({writable:true})()
        const selected = calendars.filter(c => c.name() === payload.calendar)
        if (selected.length !== 1) return "choose"
        const item = app.Event({summary:text, startDate:date, endDate:new Date(date.getTime()+1800000)})
        selected[0].events.push(item)
        return item.uid() && item.summary() === text ? "saved" : "unknown"
    }
    """#
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
    process.arguments = ["-l", "JavaScript", "-e", script]
    let source = Pipe(), output = Pipe()
    process.standardInput = source
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    try process.run()
    try source.fileHandleForWriting.write(contentsOf: JSONSerialization.data(withJSONObject: [
        "kind": input.kind, "text": input.text, "when": input.when, "calendar": input.calendar
    ]))
    try source.fileHandleForWriting.close()
    let response = String(data: output.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
    process.waitUntilExit()
    if response == "choose" { return try result("Choose a unique writable calendar name.", "invalid") }
    guard process.terminationStatus == 0 && response == "saved" else {
        return try result("Check Automation access and the destination. Orbit could not verify creation.", "unknown")
    }
    try result("App returned a saved item identifier")
}
