import AppKit
import OrbitKeysCore
import Carbon.HIToolbox

/// Owns the event tap and the machine. Everything here runs on the main thread, except inserts, which run on
/// their own serial queue. The tap is active (it can swallow the plain keys of an active chord) when Accessibility is
/// granted, and listen-only otherwise (ADR-041).
final class Runtime {
    private var machine = HoldMachine()
    private var enabled = false
    private var tap: CFMachPort?
    private var tapSource: CFRunLoopSource?
    private var tapFailureReported = false
    /// The tap can change or drop events. False for a listen-only tap.
    private var tapIsActive = false
    private var recorder: ChordRecorder?
    private var captureTimer: DispatchSourceTimer?
    private var throttle = PressedThrottle()
    private var echoTimer: DispatchSourceTimer?
    private var timer: DispatchSourceTimer?
    private var lastPermissions: (Bool, Bool, Bool)?
    private let insertQueue = DispatchQueue(label: "orbit-keys.insert")
    private let inserter = SystemInserter()
    private let indicator = DictationIndicator()

    func start() {
        Out.send(.ready(swallow: Permissions.read().accessibility))
        publishPermissions(force: true)
        let poll = DispatchSource.makeTimerSource(queue: .main)
        poll.schedule(deadline: .now() + 2, repeating: 2)
        poll.setEventHandler { [weak self] in self?.pollPermissions() }
        poll.resume()
        pollTimer = poll
    }
    private var pollTimer: DispatchSourceTimer?

    func handleLine(_ line: String) {
        switch Codec.decode(line) {
        case .failure(let error): Out.error(error.code)
        case .success(let command): handle(command)
        }
    }

    private func handle(_ command: Command) {
        switch command {
        case .configure(let dictate, let talk, let on): configure(dictate: dictate, talk: talk, enabled: on)
        case .insert(let id, let text): insert(id: id, text: text)
        case .permissions: publishPermissions(force: true)
        case .requestPermissions:
            Permissions.request()
            publishPermissions(force: true)
        case .captureChord(let mode): startCapture(mode: mode)
        case .cancelCapture: if recorder != nil { finishCapture(.cancelled) }
        case .indicate(let phase): indicator.show(phase)
        case .quit: shutdown()
        }
    }

    // MARK: - Chord capture (ADR-018, ADR-041)

    private func startCapture(mode: CaptureMode) {
        if recorder != nil { finishCapture(.cancelled) }
        guard Permissions.read().inputMonitoring else {
            Out.error("input_monitoring_denied", "chord capture needs Input Monitoring")
            return
        }
        installTap()
        guard tap != nil else {
            Out.error("input_monitoring_denied", "the key tap could not start")
            return
        }
        // The hold machine must not fire while the person records. A capture swallows no key.
        emit(machine.handle(.reset, at: ProcessInfo.processInfo.systemUptime))
        recorder = ChordRecorder(startedAt: ProcessInfo.processInfo.systemUptime, mode: mode)
        throttle = PressedThrottle()
        Out.send(.captureReady)
        scheduleCaptureTimer()
    }

    private func finishCapture(_ outcome: CaptureOutcome) {
        captureTimer?.cancel()
        captureTimer = nil
        echoTimer?.cancel()
        echoTimer = nil
        recorder = nil
        switch outcome {
        case .captured(let chord): Out.send(.captured(chord: chord))
        case .cancelled: Out.send(.captureCancelled)
        case .refused(let code):
            Out.error(code, "capture refused")
            Out.send(.captureCancelled)
        }
        emit(machine.handle(.reset, at: ProcessInfo.processInfo.systemUptime))
        if !enabled { removeTap() }
        schedule()
    }

    /// One timer for the next capture deadline: the 15 s limit, or the end of a tap sequence.
    private func scheduleCaptureTimer() {
        captureTimer?.cancel()
        captureTimer = nil
        guard let deadline = recorder?.nextDeadline else { return }
        let source = DispatchSource.makeTimerSource(queue: .main)
        source.schedule(deadline: .now() + max(0, deadline - ProcessInfo.processInfo.systemUptime) + 0.002)
        source.setEventHandler { [weak self] in
            guard let self, self.recorder != nil else { return }
            let outcome = self.recorder?.tick(at: ProcessInfo.processInfo.systemUptime)
            self.sendCaptureNotices()
            if let outcome { self.finishCapture(outcome) } else { self.scheduleCaptureTimer() }
        }
        source.resume()
        captureTimer = source
    }

    private func sendCaptureNotices() {
        for notice in recorder?.takeNotices() ?? [] {
            switch notice {
            case .tap(let count, let token): Out.send(.captureTap(count: count, token: token))
            case .tooMany: Out.error("capture_too_many", "a chord holds at most 4 keys")
            }
        }
    }

    /// Sends the keys held now (at most 60 per second). A change inside the gap goes out from a one-shot timer.
    private func echoPressed() {
        guard let keys = recorder?.pressed else { return }
        let now = ProcessInfo.processInfo.systemUptime
        if let send = throttle.offer(keys, at: now) { Out.send(.capturePressed(keys: send)) }
        scheduleEcho()
    }

    private func scheduleEcho() {
        let now = ProcessInfo.processInfo.systemUptime
        guard echoTimer == nil, recorder != nil, let deadline = throttle.pendingDeadline else { return }
        let source = DispatchSource.makeTimerSource(queue: .main)
        source.schedule(deadline: .now() + max(0.001, deadline - now))
        source.setEventHandler { [weak self] in
            guard let self else { return }
            self.echoTimer = nil
            if let send = self.throttle.flush(at: ProcessInfo.processInfo.systemUptime) { Out.send(.capturePressed(keys: send)) }
            self.scheduleEcho()
        }
        source.resume()
        echoTimer = source
    }

    func shutdown() {
        removeTap()
        exit(0)
    }

    // MARK: - Configure

    private func configure(dictate: String, talk: String, enabled on: Bool) {
        let dictateChord: Chord, talkChord: Chord
        do {
            dictateChord = try ChordParser.parse(dictate)
            talkChord = try ChordParser.parse(talk)
        } catch let error as ChordError {
            Out.error(error.code, "configure refused")
            return
        } catch {
            Out.error("bad_configure")
            return
        }
        if dictateChord.conflicts(with: talkChord) == .same {
            Out.error("chord_conflict", "dictate and talk are the same chord")
            return
        }
        enabled = on
        indicator.hide() // a new page: its dictation is over
        let events = machine.configure(on ? [.dictate: dictateChord, .talk: talkChord] : [:])
        emit(events)
        if on { installTap() } else if recorder == nil { removeTap() }
        schedule()
    }

    // MARK: - Insert

    private func insert(id: String, text: String) {
        insertQueue.async { [inserter] in
            let outcome = InsertPlanner.run(text, in: inserter)
            Out.send(.inserted(id: id, ok: outcome.ok, method: outcome.method, reason: outcome.reason))
        }
    }

    // MARK: - Permissions

    /// Keys of an active chord are stopped only by an active tap.
    private var swallowAvailable: Bool { tap != nil ? tapIsActive : Permissions.read().accessibility }

    private func publishPermissions(force: Bool) {
        let now = Permissions.read()
        let state = (now.inputMonitoring, now.accessibility, swallowAvailable)
        if !force, let last = lastPermissions, last == state { return }
        lastPermissions = state
        Out.send(.permissions(inputMonitoring: state.0, accessibility: state.1, swallow: state.2))
    }

    private func pollPermissions() {
        let now = Permissions.read()
        if (enabled || recorder != nil), now.inputMonitoring {
            if tap == nil {
                installTap()
            } else if tapIsActive != now.accessibility {
                // Accessibility changed: switch between an active and a listen-only tap.
                removeTap()
                installTap()
                emit(machine.handle(.reset, at: ProcessInfo.processInfo.systemUptime))
            }
        }
        publishPermissions(force: false)
    }

    // MARK: - Event tap (every chord, Esc, other keys)

    private func installTap() {
        guard tap == nil else { return }
        if Permissions.read().accessibility, makeTap(active: true) { return }
        if makeTap(active: false) { return }
        if !tapFailureReported {
            tapFailureReported = true
            Out.error("input_monitoring_denied", "the key tap could not start")
        }
    }

    /// An active tap may return nil to drop a key. A listen-only tap never changes a key.
    private func makeTap(active: Bool) -> Bool {
        let mask = CGEventMask(1 << CGEventType.flagsChanged.rawValue)
            | CGEventMask(1 << CGEventType.keyDown.rawValue)
            | CGEventMask(1 << CGEventType.keyUp.rawValue)
        let me = Unmanaged.passUnretained(self).toOpaque()
        guard let port = CGEvent.tapCreate(
            tap: .cgSessionEventTap, place: .headInsertEventTap, options: active ? .defaultTap : .listenOnly,
            eventsOfInterest: mask,
            callback: { _, type, event, context in
                guard let context else { return Unmanaged.passUnretained(event) }
                let runtime = Unmanaged<Runtime>.fromOpaque(context).takeUnretainedValue()
                return runtime.received(type, event) ? nil : Unmanaged.passUnretained(event)
            }, userInfo: me)
        else { return false }
        tapFailureReported = false
        tap = port
        tapIsActive = active
        let source = CFMachPortCreateRunLoopSource(nil, port, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        tapSource = source
        CGEvent.tapEnable(tap: port, enable: true)
        return true
    }

    private func removeTap() {
        if let tap { CGEvent.tapEnable(tap: tap, enable: false) }
        if let tapSource { CFRunLoopRemoveSource(CFRunLoopGetMain(), tapSource, .commonModes) }
        tap = nil
        tapSource = nil
        tapIsActive = false
    }

    /// Returns true to swallow the event (active tap only).
    private func received(_ type: CGEventType, _ event: CGEvent) -> Bool {
        let input: KeyInput
        switch type {
        case .tapDisabledByTimeout, .tapDisabledByUserInput:
            // macOS turned the tap off (slow, or Secure Event Input): turn it on again and forget held keys.
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            feed(.reset)
            return false
        case .flagsChanged, .keyDown, .keyUp: break
        default: return false
        }
        // Our own paste (Cmd+V from the inserter) is never a chord.
        if event.getIntegerValueField(.eventSourceUnixProcessID) == Int64(getpid()) { return false }
        let keyCode = UInt16(truncatingIfNeeded: event.getIntegerValueField(.keyboardEventKeycode))
        switch type {
        case .flagsChanged: input = .flagsChanged(keyCode: keyCode, modifiers: Self.modifiers(event.flags))
        case .keyDown:
            input = .keyDown(keyCode: keyCode, modifiers: Self.modifiers(event.flags),
                             isRepeat: event.getIntegerValueField(.keyboardEventAutorepeat) != 0)
        default: input = .keyUp(keyCode: keyCode)
        }
        return feed(input)
    }

    private static func modifiers(_ flags: CGEventFlags) -> Modifiers {
        var result: Modifiers = []
        if flags.contains(.maskControl) { result.insert(.control) }
        if flags.contains(.maskAlternate) { result.insert(.option) }
        if flags.contains(.maskShift) { result.insert(.shift) }
        if flags.contains(.maskCommand) { result.insert(.command) }
        if flags.contains(.maskSecondaryFn) { result.insert(.function) }
        return result
    }

    /// Runs one input. Returns true when the key must not reach the app in front.
    @discardableResult
    private func feed(_ input: KeyInput) -> Bool {
        let now = ProcessInfo.processInfo.systemUptime
        if recorder != nil {
            let outcome = recorder?.handle(input, at: now)
            sendCaptureNotices()
            if let outcome { finishCapture(outcome) } else { echoPressed(); scheduleCaptureTimer() }
            return false
        }
        // Never swallow with a listen-only tap or while Secure Event Input is on. When in doubt, pass the key.
        machine.swallowEnabled = tapIsActive && !IsSecureEventInputEnabled()
        let decision = machine.process(input, at: now)
        emit(decision.events)
        schedule()
        return decision.swallow
    }

    private func emit(_ events: [HoldEvent]) {
        let at = Int64(Date().timeIntervalSince1970 * 1000)
        for event in events { Out.send(.hold(event, at: at)) }
    }

    /// One-shot timer for the arm delay of a waiting hold.
    private func schedule() {
        timer?.cancel()
        timer = nil
        guard let deadline = machine.nextDeadline else { return }
        let wait = max(0, deadline - ProcessInfo.processInfo.systemUptime)
        let source = DispatchSource.makeTimerSource(queue: .main)
        source.schedule(deadline: .now() + wait)
        source.setEventHandler { [weak self] in
            guard let self else { return }
            self.emit(self.machine.tick(at: ProcessInfo.processInfo.systemUptime))
            self.schedule()
        }
        source.resume()
        timer = source
    }
}
