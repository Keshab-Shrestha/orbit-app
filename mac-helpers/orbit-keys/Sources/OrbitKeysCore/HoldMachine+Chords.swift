/// Holds with a key and tap sequences (ADR-041). Part of `HoldMachine`.
extension HoldMachine {
    // MARK: - Key events

    mutating func keyDown(_ keyCode: UInt16, _ flags: Modifiers, _ isRepeat: Bool, _ now: Double) -> HoldDecision {
        if keyCode == KeyCodes.escape { return HoldDecision(events: cancelAll(), swallow: false) }
        if isRepeat {
            let owned = swallowed.contains(keyCode) || activeKey(keyCode)
            return HoldDecision(events: [], swallow: swallowEnabled && owned)
        }
        keys.dropStale(flags: flags)
        modifiers = modifiers.intersection(flags.union(.function))
        keys.keys.insert(keyCode)
        var out = otherKeyPressed()
        var swallow = false
        out += tapKeyStep(keyCode, now, &swallow)
        out += keyedKeyStep(keyCode, &swallow, now)
        swallow = swallow && swallowEnabled
        if swallow { swallowed.insert(keyCode) }
        return HoldDecision(events: out, swallow: swallow)
    }

    mutating func keyUp(_ keyCode: UInt16, _ now: Double) -> HoldDecision {
        keys.keys.remove(keyCode)
        let wasSwallowed = swallowed.remove(keyCode) != nil
        var out: [HoldEvent] = []
        if let current = active, current.kind == .keyed, chords[current.id]?.keyCodes.contains(keyCode) == true {
            active = nil
            out.append(HoldEvent(current.id, .up))
        }
        for (id, chord) in chords where chord.isTap && chord.tokens.first?.keyCode == keyCode {
            out += tapRelease(id, chord, now)
        }
        return HoldDecision(events: out, swallow: wasSwallowed && swallowEnabled)
    }

    /// The active chord is a hold that owns this key.
    private func activeKey(_ keyCode: UInt16) -> Bool {
        guard let current = active, let chord = chords[current.id] else { return false }
        return (current.kind == .keyed && chord.keyCodes.contains(keyCode)) || (current.kind == .tapHold && chord.tokens.first?.keyCode == keyCode)
    }

    // MARK: - Holds with a key

    /// Exactly the chord's modifiers are down (extra modifiers mean a system shortcut: pass), on the right sides.
    private func modifiersExact(_ chord: Chord) -> Bool { modifiers == chord.modifiers && keys.sidesMatch(chord) }

    private func keyedMatches(_ chord: Chord) -> Bool {
        modifiersExact(chord) && chord.keyCodes.allSatisfy { keys.keys.contains($0) }
    }

    mutating func keyedKeyStep(_ keyCode: UInt16, _ swallow: inout Bool, _ now: Double) -> [HoldEvent] {
        var out: [HoldEvent] = []
        for id in HoldID.allCases {
            guard let chord = chords[id], chord.isKeyedHold, chord.keyCodes.contains(keyCode) else { continue }
            if active == nil, keyedMatches(chord) {
                out += startKeyed(id)
                swallow = true
            } else if !chord.modifiers.isEmpty, modifiersExact(chord) {
                swallow = true // the modifiers are down: the key belongs to the chord
            } else if let current = active, current.id == id, current.kind == .keyed {
                swallow = true
            }
        }
        return out
    }

    private mutating func startKeyed(_ id: HoldID) -> [HoldEvent] {
        active = (id, .keyed)
        pending = nil
        if !modifiers.isEmpty { dirty = true }
        return [HoldEvent(id, .down)]
    }

    /// After a modifier changed: end an active keyed hold that lost a modifier, or start one a modifier press completed.
    mutating func keyedModifierStep() -> [HoldEvent] {
        var out: [HoldEvent] = []
        if let current = active, current.kind == .keyed, let chord = chords[current.id],
           !(modifiers.isSuperset(of: chord.modifiers) && keys.sidesMatch(chord)) {
            active = nil
            out.append(HoldEvent(current.id, .up))
        }
        if active == nil {
            for id in HoldID.allCases {
                guard let chord = chords[id], chord.isKeyedHold, !chord.modifiers.isEmpty, keyedMatches(chord) else { continue }
                out += startKeyed(id)
                break
            }
        }
        return out
    }

    // MARK: - Tap sequences

    /// Another token is down besides the tap token: the press does not count.
    private func othersDown(except token: Token) -> Bool {
        let otherModifier = keys.modifierKeys.contains { KeyCodes.modifierKeys[$0]?.0 != token.modifier }
        if let code = token.keyCode { return otherModifier || keys.keys.contains { $0 != code } }
        return otherModifier || !keys.keys.isEmpty
    }

    mutating func tapModifierStep(_ change: KeyState.Change, _ now: Double) -> [HoldEvent] {
        var out: [HoldEvent] = []
        for (id, chord) in chords where chord.isTap {
            guard let token = chord.tokens.first, case .modifier(let modifier, let side) = token.kind else {
                counters[id]?.reset() // a modifier between taps of a key
                continue
            }
            guard change.modifier == modifier, side == .any || side == change.side else {
                counters[id]?.reset() // another modifier, or the other side
                continue
            }
            out += change.down ? tapPress(id, chord, token, now).events : tapRelease(id, chord, now)
        }
        return out
    }

    mutating func tapKeyStep(_ keyCode: UInt16, _ now: Double, _ swallow: inout Bool) -> [HoldEvent] {
        var out: [HoldEvent] = []
        for (id, chord) in chords where chord.isTap {
            guard let token = chord.tokens.first, token.keyCode == keyCode else {
                counters[id]?.reset() // another key between taps
                continue
            }
            let press = tapPress(id, chord, token, now)
            out += press.events
            if press.nth { swallow = true } // the first presses type, the Nth one does not
        }
        return out
    }

    /// A press of the tap token. `nth` is true when it is the Nth press of a valid sequence.
    private mutating func tapPress(_ id: HoldID, _ chord: Chord, _ token: Token, _ now: Double) -> (events: [HoldEvent], nth: Bool) {
        guard var counter = counters[id] else { return ([], false) }
        if othersDown(except: token) {
            counter.reset()
            counters[id] = counter
            return ([], false)
        }
        let nth = counter.press(at: now)
        counters[id] = counter
        guard nth, chord.holdAfterTap else { return ([], nth) }
        counters[id]?.reset()
        guard active == nil else { return ([], nth) }
        active = (id, .tapHold)
        return ([HoldEvent(id, .down)], nth)
    }

    /// The tap token went up: ends a push-to-talk hold, or may complete a toggle sequence.
    private mutating func tapRelease(_ id: HoldID, _ chord: Chord, _ now: Double) -> [HoldEvent] {
        if let current = active, current.id == id, current.kind == .tapHold {
            active = nil
            return [HoldEvent(id, .up)]
        }
        guard var counter = counters[id] else { return [] }
        let result = counter.release(at: now)
        counters[id] = counter
        guard case .tap(let count) = result, count == chord.tapCount else { return [] }
        counters[id]?.reset()
        if let current = active {
            guard current.id == id, current.kind == .latch else { return [] }
            active = nil
            return [HoldEvent(id, .up)]
        }
        active = (id, .latch)
        return [HoldEvent(id, .down)]
    }
}
