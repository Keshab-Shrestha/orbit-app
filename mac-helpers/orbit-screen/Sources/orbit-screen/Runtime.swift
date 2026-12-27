import AppKit
import ApplicationServices
import Carbon
import CoreGraphics
import OrbitScreenCore

/// The main run loop owns the lease and the halt hotkey. Reads run on a separate serial queue. It shows no window (ADR-068).
final class Runtime: NSObject {
  private var lease = ReadLease()
  private var session: String? { lease.session }
  private var hotkey: EventHotKeyRef?
  private var eventHandler: EventHandlerRef?
  private var timer: Timer?
  private let reads = DispatchQueue(label: "dev.orbit.screen.reads")
  private var reading = false
  private var lastWindow: (pid_t, String, UInt32)?
  /// ADR-061: watches physical input while the host has a live session armed. Never prompts, never posts agent input.
  private lazy var takeover = TakeoverMonitor { [weak self] kind in self?.takeoverFired(kind) }

  /// A visual cue only. It sends no input and never moves the system mouse.
  private lazy var pointer = PointerOverlay()

  func start() {
    NSApp.setActivationPolicy(.accessory)
    var spec = EventTypeSpec(
      eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(
      GetApplicationEventTarget(),
      { _, _, context in
        guard let context else { return OSStatus(eventNotHandledErr) }
        Unmanaged<Runtime>.fromOpaque(context).takeUnretainedValue().halt("halt_key")
        return noErr
      }, 1, &spec, Unmanaged.passUnretained(self).toOpaque(), &eventHandler)
    timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
      self?.tick()
    }
    Out.send(["event": "ready", "version": 1, "read_only": true, "takeover": true])
    Input.start({ [weak self] in self?.handle($0) }, end: { [weak self] in self?.quit() })
  }
  private func state() -> [String: Any] {
    var value: [String: Any] = [
      "permissions": ScreenReader.permissions(),
      "haltReady": hotkey != nil, "read_only": true, "takeoverWatching": takeover.watching,
    ]
    if let session { value["session_id"] = session }
    return value
  }
  private func tick() {
    if session != nil {
      if lease.expired(now: ProcessInfo.processInfo.systemUptime) {
        halt("host_lost")
      } else if !AXIsProcessTrusted() || !CGPreflightScreenCaptureAccess() {
        halt("permissions_lost")
      }
    }
    var value = state()
    value["event"] = "state"
    Out.send(value)
  }
  func halt(_ reason: String) {
    let old = session
    disarm()
    if let old { Out.send(["event": "halt", "session_id": old, "reason": reason]) }
  }
  /// Physical input while a session is armed. Only a category goes out. The host halts the session.
  private func takeoverFired(_ kind: TakeoverKind) {
    guard let session else { return }
    Out.send(["event": "takeover", "session_id": session, "kind": kind.rawValue])
    takeover.stop()
    _ = takeover.release(.tracked)
  }
  private func disarm() {
    if takeover.watching {
      takeover.stop()
      _ = takeover.release(.tracked)
    }
    pointer.teardown()
    lease.halt()
    lastWindow = nil
    if let hotkey { UnregisterEventHotKey(hotkey) }
    hotkey = nil
  }
  private func arm(_ command: Command) throws {
    guard session == nil, !reading else { throw ReadFailure(code: "busy") }
    guard AXIsProcessTrusted(), CGPreflightScreenCaptureAccess() else {
      throw ReadFailure(code: "permissions_missing")
    }
    let chord = try HaltChord(command.fields["halt_chord"] as! String)
    guard eventHandler != nil,
      RegisterEventHotKey(
        chord.keyCode, chord.modifiers, EventHotKeyID(signature: 0x4F52_4254, id: 1),
        GetApplicationEventTarget(), 0, &hotkey) == noErr
    else {
      disarm()
      throw ReadFailure(code: "halt_key_unavailable")
    }
    lease.arm(command.fields["session_id"] as! String, now: ProcessInfo.processInfo.systemUptime)
    // ADR-068: no floating window. The halt chord is the stop key of the helper.
  }
  /// Starts or stops the watch. It needs an armed session. A missing permission is a refusal with a code. Nothing prompts.
  private func watchTakeover(on: Bool) throws {
    guard on else {
      takeover.stop()
      return
    }
    guard session != nil else { throw ReadFailure(code: "not_armed") }
    switch takeover.start() {
    case .watching: break
    case .inputMonitoringMissing: throw ReadFailure(code: "input_monitoring_missing")
    case .tapFailed: throw ReadFailure(code: "takeover_tap_failed")
    }
  }
  private func handle(_ line: String) {
    let command: Command
    do { command = try Command(line: line) } catch {
      Out.send(["event": "error", "code": (error as? ScreenFault)?.rawValue ?? "bad_command"])
      return
    }
    do {
      switch command.name {
      case "heartbeat":
        guard lease.heartbeat(now: ProcessInfo.processInfo.systemUptime) else {
          halt("host_lost")
          Out.failure(command.id, "lease_expired")
          return
        }
        Out.reply(command.id, ["ok": true])
      case "status":
        var value = state()
        value["ok"] = true
        Out.reply(command.id, value)
      case "requestPermissions":
        guard session == nil else { throw ReadFailure(code: "busy") }
        _ = AXIsProcessTrustedWithOptions(
          [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
        _ = CGRequestScreenCaptureAccess()
        _ = CGRequestListenEventAccess()  // ADR-061: the same explicit button also asks for Input Monitoring
        var value = state()
        value["ok"] = true
        Out.reply(command.id, value)
      case "arm":
        try arm(command)
        var value = state()
        value["ok"] = true
        Out.reply(command.id, value)
      case "disarm":
        disarm()
        Out.reply(command.id, ["ok": true])
      case "agent_input":
        takeover.agentInput()
        Out.reply(command.id, ["ok": true])
      case "takeover_watch":
        try watchTakeover(on: command.fields["on"] as! Bool)
        var value = state()
        value["ok"] = true
        Out.reply(command.id, value)
      case "release_held_input":
        var value = takeover.release(ReleaseScope(rawValue: command.fields["scope"] as! String)!)
        value["ok"] = true
        Out.reply(command.id, value)
      case "quit":
        Out.reply(command.id, ["ok": true])
        quit()
      case "resolve":
        Out.reply(
          command.id,
          ["ok": true, "app": try ScreenReader.resolve(command.fields["app"] as! String)])
      case "look", "capture": try read(command)
      case "pointer":
        if lease.expired(now: ProcessInfo.processInfo.systemUptime) { halt("host_lost") }
        guard session != nil, hotkey != nil else { throw ReadFailure(code: "not_armed") }
        try pointer.show(try PointerRequest(fields: command.fields))
        Out.reply(command.id, ["ok": true])
      case "pointer_hide":
        pointer.hide()
        Out.reply(command.id, ["ok": true])
      default: throw ReadFailure(code: "bad_command")
      }
    } catch {
      Out.failure(
        command.id,
        (error as? ReadFailure)?.code ?? (error as? ScreenFault)?.rawValue ?? "read_failed")
    }
  }
  private func read(_ command: Command) throws {
    if lease.expired(now: ProcessInfo.processInfo.systemUptime) { halt("host_lost") }
    guard session != nil, hotkey != nil else {
      throw ReadFailure(code: "not_armed")
    }
    guard !reading else { throw ReadFailure(code: "busy") }
    let pid = pid_t(command.fields["pid"] as! Int)
    let bundle = command.fields["bundle_id"] as! String
    if command.name == "capture" {
      guard let lastWindow, lastWindow.0 == pid, lastWindow.1 == bundle,
        lastWindow.2 == UInt32(command.fields["window_id"] as! Int)
      else { throw ReadFailure(code: "look_required") }
    }
    let current = lease.epoch
    reading = true
    if command.name == "capture" {
      Task { @MainActor in
        let result: Result<[String: Any], Error>
        if #available(macOS 14.0, *) {
          result = await Result.catching {
            try await ScreenReader.capture(
              pid: pid, bundle: bundle, windowID: UInt32(command.fields["window_id"] as! Int))
          }
        } else {
          result = .failure(ReadFailure(code: "requires_macos_14"))
        }
        complete(command, current: current, result: result)
      }
    } else {
      reads.async { [self] in
        let result = Result { try ScreenReader.look(pid: pid, bundle: bundle) }
        DispatchQueue.main.async { self.complete(command, current: current, result: result) }
      }
    }
  }
  private func complete(_ command: Command, current: UInt64, result: Result<[String: Any], Error>) {
    reading = false
    guard lease.accepts(epoch: current, now: ProcessInfo.processInfo.systemUptime),
      AXIsProcessTrusted(), CGPreflightScreenCaptureAccess()
    else {
      Out.failure(command.id, "cancelled")
      return
    }
    switch result {
    case .success(let value):
      if command.name == "look", let wid = value["window_id"] as? UInt32 {
        lastWindow = (
          pid_t(command.fields["pid"] as! Int), command.fields["bundle_id"] as! String, wid
        )
      }
      Out.reply(command.id, ["ok": true, "result": value])
    case .failure(let error):
      lastWindow = nil
      Out.failure(command.id, (error as? ReadFailure)?.code ?? "read_failed")
    }
  }
  private func quit() {
    disarm()
    timer?.invalidate()
    if let eventHandler { RemoveEventHandler(eventHandler) }
    NSApp.terminate(nil)
  }
}
extension Result where Failure == Error {
  fileprivate static func catching(_ body: () async throws -> Success) async -> Self {
    do { return .success(try await body()) } catch { return .failure(error) }
  }
}
