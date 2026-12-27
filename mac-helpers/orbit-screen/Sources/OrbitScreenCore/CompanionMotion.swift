import Foundation

/// Sprite poses for the voice companion. The six generated cells are ordered by row.
public enum CompanionPose: Int, Equatable {
  case blink = 0, stepLeft, stepRight, listen, think, speak
  case idle
}

public enum CompanionLocomotion: Equatable {
  case walk, flutter, inch
}

public struct CompanionGestureFrame: Equatable {
  public var pose: CompanionPose = .idle
  public var x = 0.0
  public var y = 0.0
  public var angle = 0.0
  public var mirrored = false
}

public enum CompanionGesture: CaseIterable {
  case lanternBow, moonSurvey, tideSway, dawnDash, mossCrouch, emberStomp
  case catPounce, dogHop, butterflyLoop, caterpillarCrawl

  /// A short idle gesture that ends at the companion's drop position.
  public func frame(phase: CompanionVoicePhase, at time: Double, reduceMotion: Bool) -> CompanionGestureFrame? {
    guard !reduceMotion, phase == .ready || phase == .off || phase == .setup || phase == .permission || phase == .connecting
    else { return nil }
    let cycle = time.truncatingRemainder(dividingBy: 12)
    guard cycle >= 8, cycle < 10 else { return nil }
    let progress = (cycle - 8) / 2
    let ease = sin(.pi * progress)
    let pose: CompanionPose = progress.truncatingRemainder(dividingBy: 0.22) < 0.11 ? .stepLeft : .stepRight
    switch self {
    case .lanternBow:
      return CompanionGestureFrame(pose: .think, y: -3 * ease, angle: -0.13 * ease)
    case .moonSurvey:
      return CompanionGestureFrame(pose: .listen, angle: 0.13 * sin(2 * .pi * progress), mirrored: progress >= 0.5)
    case .tideSway:
      return CompanionGestureFrame(pose: .speak, x: 4 * sin(2 * .pi * progress),
        y: 2 * ease, angle: 0.12 * sin(2 * .pi * progress))
    case .dawnDash:
      return CompanionGestureFrame(pose: pose, x: 15 * ease, y: 4 * ease,
        angle: -0.1 * sin(2 * .pi * progress), mirrored: progress >= 0.5)
    case .mossCrouch:
      return CompanionGestureFrame(pose: .think, x: 3 * ease, y: -4 * pow(ease, 4), angle: 0.1 * ease)
    case .emberStomp:
      let stomp = abs(sin(2 * .pi * progress))
      return CompanionGestureFrame(pose: pose, y: 6 * stomp * stomp, angle: -0.07 * stomp)
    case .catPounce:
      let leap = progress < 0.30 ? 0 : sin(.pi * (progress - 0.30) / 0.70)
      return CompanionGestureFrame(pose: progress < 0.30 ? .think : .stepRight,
        x: 9 * leap, y: progress < 0.30 ? -2 * ease : 9 * leap, angle: -0.09 * ease)
    case .dogHop:
      let hop = abs(sin(2 * .pi * progress))
      return CompanionGestureFrame(pose: hop > 0.3 ? .stepLeft : .listen,
        y: 7 * hop, angle: 0.08 * sin(2 * .pi * progress))
    case .butterflyLoop:
      return CompanionGestureFrame(pose: pose, x: 9 * sin(2 * .pi * progress),
        y: 4 + 12 * ease, angle: 0.17 * sin(2 * .pi * progress))
    case .caterpillarCrawl:
      let inch = abs(sin(4 * .pi * progress))
      return CompanionGestureFrame(pose: inch > 0.5 ? .stepRight : .stepLeft,
        x: (8 + inch) * ease, mirrored: progress >= 0.5)
    }
  }
}

public enum CompanionVoicePhase: String, Equatable {
  case off, connecting, permission, setup, ready, preparing, listening, transcribing, thinking, speaking, error

  /// Local time is measured since the latest voice transition or drag ended.
  public func pose(at time: Double, reduceMotion: Bool, locomotion: CompanionLocomotion = .walk) -> CompanionPose {
    switch self {
    case .listening, .preparing: return .listen
    case .thinking: return .think
    case .speaking: return reduceMotion || time.truncatingRemainder(dividingBy: 0.58) < 0.34 ? .speak : .idle
    case .transcribing: return reduceMotion ? .think : step(time, interval: locomotion == .inch ? 0.24 : 0.11)
    default:
      if reduceMotion { return .idle }
      if locomotion == .flutter { return step(time, interval: 0.16) }
      let cycle = time.truncatingRemainder(dividingBy: 12)
      if cycle >= 8 && cycle < 10 { return step(cycle, interval: locomotion == .inch ? 0.26 : 0.17) }
      return cycle >= 3 && cycle < 3.2 || cycle >= 11 && cycle < 11.2 ? .blink : .idle
    }
  }

  public func offset(at time: Double, reduceMotion: Bool, locomotion: CompanionLocomotion = .walk)
    -> (x: Double, y: Double, mirrored: Bool)
  {
    if reduceMotion { return (0, 0, false) }
    if locomotion == .flutter {
      let angle = time * (self == .transcribing ? 6 : 3)
      return (4 * sin(angle / 2), 7 + 3 * cos(angle), false)
    }
    let inching = locomotion == .inch
    switch self {
    case .transcribing:
      let period = inching ? 2.4 : 1.2
      let cycle = time.truncatingRemainder(dividingBy: period) / period
      return (10 * sin(cycle * 2 * .pi), inching ? 0 : 1.5 * abs(sin(time * 20)), cos(cycle * 2 * .pi) < 0)
    case .ready, .off, .connecting, .permission, .setup:
      let cycle = time.truncatingRemainder(dividingBy: 12)
      guard cycle >= 8, cycle < 10 else { return (0, inching ? 0 : sin(time * 2), false) }
      let elapsed = cycle - 8
      return (10 * sin(elapsed * .pi / 2), inching ? 0 : 1.5 * abs(sin(elapsed * 18)), elapsed >= 1)
    case .speaking: return (0, inching ? 0 : 2 * abs(sin(time * 9)), false)
    default: return (0, inching ? 0 : sin(time * 3), false)
    }
  }

  private func step(_ time: Double, interval: Double) -> CompanionPose {
    time.truncatingRemainder(dividingBy: interval * 2) < interval ? .stepLeft : .stepRight
  }
}
