import CoreFoundation
import Foundation

/// Pure rules of the pointer overlay. No AppKit. The overlay is a visual cue only.
public struct PointerPoint: Equatable {
  public var x: Double
  public var y: Double
  public init(x: Double, y: Double) {
    self.x = x
    self.y = y
  }
}

/// A rectangle. Screen frames use AppKit coordinates (origin bottom-left of the primary screen).
public struct PointerRect: Equatable {
  public var x: Double
  public var y: Double
  public var width: Double
  public var height: Double
  public init(x: Double, y: Double, width: Double, height: Double) {
    self.x = x
    self.y = y
    self.width = width
    self.height = height
  }
  public var maxX: Double { x + width }
  public var maxY: Double { y + height }
  public func contains(_ p: PointerPoint) -> Bool {
    p.x >= x && p.x < maxX && p.y >= y && p.y < maxY
  }
}

public enum PointerKind: String { case move, click, type, point }
public enum PointerShape: String { case ring, box, underline, arrow }

/// A validated `pointer` command. x and y are global screen points, origin top-left of the primary screen.
public struct PointerRequest: Equatable {
  public let x: Double
  public let y: Double
  public let kind: PointerKind
  public let w: Double?
  public let h: Double?
  public let label: String?
  public let shape: PointerShape

  public init(fields: [String: Any]) throws {
    guard let x = Self.number(fields["x"]), let y = Self.number(fields["y"]),
      abs(x) <= 1_000_000, abs(y) <= 1_000_000,
      let kindText = fields["kind"] as? String, let kind = PointerKind(rawValue: kindText)
    else { throw ScreenFault.badField }
    func size(_ key: String) throws -> Double? {
      guard let raw = fields[key] else { return nil }
      guard let value = Self.number(raw), (0...4000).contains(value) else {
        throw ScreenFault.badField
      }
      return value
    }
    self.w = try size("w")
    self.h = try size("h")
    var label: String?
    if let raw = fields["label"] {
      guard kind == .point, let text = raw as? String, PointerMath.isValidLabel(text) else {
        throw ScreenFault.badField
      }
      label = text
    }
    var shape = PointerShape.ring
    if let raw = fields["shape"] {
      guard kind == .point, let text = raw as? String, let parsed = PointerShape(rawValue: text)
      else { throw ScreenFault.badField }
      shape = parsed
    }
    self.x = x
    self.y = y
    self.kind = kind
    self.label = label
    self.shape = shape
  }
  private static func number(_ value: Any?) -> Double? {
    guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite
    else { return nil }
    return n.doubleValue
  }
}

public struct PointerPlacement: Equatable {
  public let screen: Int  // index into the frames
  public let x: Double  // global top-left, after clamping
  public let y: Double
  public let local: PointerPoint  // layer coordinates inside that screen (y up)
}

public enum PointerMath {
  /// The one accent colour of the overlay.
  public static let accentHex: UInt32 = 0x5B8DEF
  public static let nearScreenSlack = 40.0
  public static let holdSeconds = 1.2
  public static let fadeSeconds = 0.3
  public static let reducedFadeInSeconds = 0.12
  public static let hardTimeoutSeconds = 10.0

  public static func isValidLabel(_ text: String) -> Bool {
    guard (1...60).contains(text.count) else { return false }
    return text.unicodeScalars.allSatisfy {
      !CharacterSet.controlCharacters.contains($0)
        && ![0x202A, 0x202B, 0x202C, 0x202D, 0x202E, 0x2066, 0x2067, 0x2068, 0x2069].contains(
          Int($0.value))
    }
  }

  /// The primary screen is the one whose frame starts at (0, 0).
  public static func primaryHeight(_ frames: [PointerRect]) -> Double? {
    (frames.first { $0.x == 0 && $0.y == 0 } ?? frames.first)?.height
  }

  public static func local(x: Double, y: Double, frame: PointerRect, primaryHeight: Double)
    -> PointerPoint
  {
    PointerPoint(x: x - frame.x, y: (primaryHeight - y) - frame.y)
  }

  /// Chooses the screen. A point on no screen but within 40 points of one moves onto that screen. Else nil.
  public static func place(x: Double, y: Double, frames: [PointerRect]) -> PointerPlacement? {
    guard x.isFinite, y.isFinite, let height = primaryHeight(frames) else { return nil }
    let p = PointerPoint(x: x, y: height - y)
    if let i = frames.firstIndex(where: { $0.contains(p) }) {
      return PointerPlacement(
        screen: i, x: x, y: y, local: local(x: x, y: y, frame: frames[i], primaryHeight: height))
    }
    var best: (index: Int, distance: Double)?
    for (i, f) in frames.enumerated() {
      let dx = max(f.x - p.x, 0, p.x - f.maxX)
      let dy = max(f.y - p.y, 0, p.y - f.maxY)
      let d = (dx * dx + dy * dy).squareRoot()
      if best == nil || d < best!.distance { best = (i, d) }
    }
    guard let best, best.distance <= nearScreenSlack else { return nil }
    let f = frames[best.index]
    let cx = min(max(p.x, f.x), f.maxX - 1)
    let cy = min(max(p.y, f.y), f.maxY - 1)
    let gy = height - cy
    return PointerPlacement(
      screen: best.index, x: cx, y: gy,
      local: local(x: cx, y: gy, frame: f, primaryHeight: height))
  }

  public static func flightDuration(distance: Double, reduceMotion: Bool) -> Double {
    guard !reduceMotion else { return 0 }
    return min(max(0.18 + distance / 2400, 0.18), 0.45)
  }
  public static func bend(distance: Double) -> Double { min(max(0.06 * distance, 6), 28) }
  public static func easeOutCubic(_ t: Double) -> Double {
    let c = min(max(t, 0), 1)
    return 1 - (1 - c) * (1 - c) * (1 - c)
  }
  /// Cubic Bezier from `from` to `to` with both control points pushed sideways by `bend`.
  public static func bezier(from a: PointerPoint, to b: PointerPoint, bend: Double, t: Double)
    -> PointerPoint
  {
    let dx = b.x - a.x
    let dy = b.y - a.y
    let length = (dx * dx + dy * dy).squareRoot()
    guard length > 1e-9 else { return b }
    let nx = -dy / length * bend
    let ny = dx / length * bend
    let c1 = PointerPoint(x: a.x + dx / 3 + nx, y: a.y + dy / 3 + ny)
    let c2 = PointerPoint(x: a.x + 2 * dx / 3 + nx, y: a.y + 2 * dy / 3 + ny)
    let u = min(max(t, 0), 1)
    let m = 1 - u
    let w0 = m * m * m
    let w1 = 3 * m * m * u
    let w2 = 3 * m * u * u
    let w3 = u * u * u
    return PointerPoint(
      x: w0 * a.x + w1 * c1.x + w2 * c2.x + w3 * b.x,
      y: w0 * a.y + w1 * c1.y + w2 * c2.y + w3 * b.y)
  }

  /// Bottom-left origin of the label bubble in AppKit layer coordinates. It sits on the side of
  /// `target` with the most room and stays inside `bounds`.
  public static func labelOrigin(
    target: PointerRect, width: Double, height: Double, bounds: PointerRect,
    gap: Double = 10, margin: Double = 8
  ) -> PointerPoint {
    let rooms: [(side: Int, room: Double, need: Double)] = [
      (0, bounds.maxX - target.maxX, width + gap),  // right
      (1, target.x - bounds.x, width + gap),  // left
      (2, bounds.maxY - target.maxY, height + gap),  // above
      (3, target.y - bounds.y, height + gap),  // below
    ]
    let fitting = rooms.filter { $0.room >= $0.need }
    let pick = (fitting.isEmpty ? rooms : fitting).max { $0.room < $1.room }!
    var o = PointerPoint(x: 0, y: 0)
    switch pick.side {
    case 0: o = PointerPoint(x: target.maxX + gap, y: target.y + target.height / 2 - height / 2)
    case 1: o = PointerPoint(x: target.x - gap - width, y: target.y + target.height / 2 - height / 2)
    case 2: o = PointerPoint(x: target.x + target.width / 2 - width / 2, y: target.maxY + gap)
    default: o = PointerPoint(x: target.x + target.width / 2 - width / 2, y: target.y - gap - height)
    }
    let maxX = bounds.maxX - margin - width
    let maxY = bounds.maxY - margin - height
    return PointerPoint(
      x: max(bounds.x + margin, min(o.x, maxX)), y: max(bounds.y + margin, min(o.y, maxY)))
  }
}

/// For `--selftest`: fixed cases of the pure pointer rules.
public func pointerSelfTest() -> Bool {
  let frames = [
    PointerRect(x: 0, y: 0, width: 1440, height: 900),
    PointerRect(x: -1920, y: 0, width: 1920, height: 1080),
  ]
  let a = PointerPoint(x: 10, y: 20)
  let b = PointerPoint(x: 700, y: 300)
  return PointerMath.place(x: -100, y: 100, frames: frames)?.local == PointerPoint(x: 1820, y: 800)
    && PointerMath.place(x: 5000, y: 5000, frames: frames) == nil
    && PointerMath.bezier(from: a, to: b, bend: 20, t: 0) == a
    && PointerMath.bezier(from: a, to: b, bend: 20, t: 1) == b
    && PointerMath.flightDuration(distance: 500, reduceMotion: true) == 0
    && PointerMath.flightDuration(distance: 1e9, reduceMotion: false) == 0.45
    && (try? PointerRequest(fields: ["x": 1, "y": 2, "kind": "click"])) != nil
    && (try? PointerRequest(fields: ["x": 1, "y": 2, "kind": "move", "label": "x"])) == nil
}
