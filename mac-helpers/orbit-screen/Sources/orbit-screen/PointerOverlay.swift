import AppKit
import OrbitScreenCore
import QuartzCore

/// A click-through visual cue. It draws only. It sends no input, never moves the system mouse,
/// never takes focus and never blocks a click. All calls come from the main thread.
private final class OverlayPanel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

private let accent = NSColor(
  srgbRed: CGFloat((PointerMath.accentHex >> 16) & 0xFF) / 255,
  green: CGFloat((PointerMath.accentHex >> 8) & 0xFF) / 255,
  blue: CGFloat(PointerMath.accentHex & 0xFF) / 255, alpha: 1)

extension PointerRect {
  fileprivate init(_ r: NSRect) {
    self.init(x: r.minX, y: r.minY, width: r.width, height: r.height)
  }
}

/// The layers of one screen. All paths are built once. Layer coordinates are y up.
private final class Surface {
  let panel: OverlayPanel
  let frame: PointerRect
  let root = CALayer()
  let cursor = CALayer()  // zero size, positioned on the arrow tip
  let ring = CAShapeLayer()
  let pulse = CAShapeLayer()
  let arrow = CAShapeLayer()
  let mark = CAShapeLayer()
  let bubble = CALayer()
  let text = CATextLayer()

  init(screen: NSScreen) {
    let scale = screen.backingScaleFactor
    frame = PointerRect(screen.frame)
    panel = OverlayPanel(
      contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered,
      defer: false)
    panel.isReleasedWhenClosed = false
    panel.level = .screenSaver
    panel.ignoresMouseEvents = true
    panel.hasShadow = false
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hidesOnDeactivate = false
    panel.animationBehavior = .none
    panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
    let view = NSView(frame: NSRect(origin: .zero, size: screen.frame.size))
    view.wantsLayer = true
    panel.contentView = view
    root.frame = view.bounds
    root.opacity = 0
    view.layer?.addSublayer(root)

    ring.path = CGPath(ellipseIn: CGRect(x: -14, y: -14, width: 28, height: 28), transform: nil)
    ring.fillColor = nil
    ring.strokeColor = accent.withAlphaComponent(0.35).cgColor
    ring.lineWidth = 1
    pulse.path = CGPath(ellipseIn: CGRect(x: -5, y: -5, width: 10, height: 10), transform: nil)
    pulse.fillColor = nil
    pulse.strokeColor = accent.cgColor
    pulse.lineWidth = 1.5
    pulse.opacity = 0
    let tip = CGMutablePath()
    tip.move(to: .zero)
    for (x, y) in [(0, -16), (4.2, -12.2), (7.4, -18), (9.8, -17), (6.6, -11.2), (11.6, -11)] {
      tip.addLine(to: CGPoint(x: x, y: y))
    }
    tip.closeSubpath()
    arrow.path = tip
    arrow.fillColor = NSColor.white.cgColor
    arrow.strokeColor = accent.cgColor
    arrow.lineWidth = 1.5
    arrow.lineJoin = .round
    arrow.shadowColor = NSColor.black.cgColor
    arrow.shadowOpacity = 0.3
    arrow.shadowRadius = 3
    arrow.shadowOffset = CGSize(width: 0, height: -1)
    arrow.shadowPath = tip
    mark.fillColor = nil
    mark.strokeColor = accent.cgColor
    mark.lineWidth = 2
    mark.lineCap = .round
    mark.isHidden = true
    bubble.backgroundColor = accent.cgColor
    bubble.cornerRadius = 6
    bubble.isHidden = true
    text.isWrapped = true
    text.truncationMode = .end
    text.alignmentMode = .left
    bubble.addSublayer(text)
    for l in [ring, pulse, arrow] { cursor.addSublayer(l) }
    for l in [mark, cursor, bubble] { root.addSublayer(l) }
    for l in [root, cursor, ring, pulse, arrow, mark, bubble, text] as [CALayer] {
      l.contentsScale = scale
    }
    panel.setFrame(screen.frame, display: false)
    panel.orderFrontRegardless()
  }

  func clearDecorations() {
    mark.isHidden = true
    bubble.isHidden = true
    for l in [root, cursor, ring, pulse, arrow, mark, bubble] { l.removeAllAnimations() }
    pulse.opacity = 0
    arrow.opacity = 1
  }
}

final class PointerOverlay {
  private var surfaces: [Surface] = []
  private var observer: NSObjectProtocol?
  private var current: PointerPoint?  // drawn position, global top-left
  private var flight: Timer?
  private var fadeTimer: Timer?
  private var generation = 0
  private var frames: [PointerRect] { surfaces.map(\.frame) }
  private var primaryHeight: Double { PointerMath.primaryHeight(frames) ?? 0 }

  func show(_ r: PointerRequest) throws {
    ensureSurfaces()
    guard let place = PointerMath.place(x: r.x, y: r.y, frames: frames) else {
      throw ReadFailure(code: "off_screen")
    }
    stopMotion()
    for s in surfaces { s.clearDecorations() }
    let gen = generation
    let reduce = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion  // read at each command
    let target = PointerPoint(x: place.x, y: place.y)
    let start = current ?? PointerPoint(x: target.x - 90, y: target.y - 70)
    let distance = hypot(target.x - start.x, target.y - start.y)
    let duration = PointerMath.flightDuration(distance: distance, reduceMotion: reduce)
    setVisible(fadeIn: reduce ? PointerMath.reducedFadeInSeconds : 0.08)
    // Hard limit: a pointer fades out ten seconds after its last command.
    scheduleFade(after: PointerMath.hardTimeoutSeconds - PointerMath.fadeSeconds, gen: gen)
    guard duration > 0 else {
      current = target
      moveCursor(to: target)
      landed(r, place, reduce: reduce, gen: gen)
      return
    }
    current = start
    moveCursor(to: start)
    let t0 = CACurrentMediaTime()
    let bend = PointerMath.bend(distance: distance)
    let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] timer in
      guard let self, self.generation == gen else {
        timer.invalidate()
        return
      }
      let raw = min(1, (CACurrentMediaTime() - t0) / duration)
      let p = PointerMath.bezier(
        from: start, to: target, bend: bend, t: PointerMath.easeOutCubic(raw))
      self.current = p
      self.moveCursor(to: p)
      if raw >= 1 {
        timer.invalidate()
        self.flight = nil
        self.landed(r, place, reduce: false, gen: gen)
      }
    }
    flight = timer
    RunLoop.main.add(timer, forMode: .common)  // stopped when idle: it lives only during a flight
  }

  /// Hides everything at once.
  func hide() {
    stopMotion()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for s in surfaces {
      s.clearDecorations()
      s.root.removeAllAnimations()
      s.root.opacity = 0
    }
    CATransaction.commit()
  }

  /// Hides, then removes the panels. Runs on disarm, halt, lease expiry and quit.
  func teardown() {
    hide()
    closeSurfaces()
    current = nil
    if let observer { NotificationCenter.default.removeObserver(observer) }
    observer = nil
  }

  // MARK: surfaces

  private func ensureSurfaces() {
    guard surfaces.isEmpty else { return }
    surfaces = NSScreen.screens.map(Surface.init)
    guard observer == nil else { return }
    observer = NotificationCenter.default.addObserver(
      forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
    ) { [weak self] _ in
      guard let self, !self.surfaces.isEmpty else { return }
      self.hide()  // a display change drops the cue; the next command redraws it
      self.closeSurfaces()
      self.surfaces = NSScreen.screens.map(Surface.init)
    }
  }
  private func closeSurfaces() {
    for s in surfaces { s.panel.orderOut(nil) }
    surfaces = []
  }

  // MARK: motion

  private func stopMotion() {
    generation += 1
    flight?.invalidate()
    flight = nil
    fadeTimer?.invalidate()
    fadeTimer = nil
  }
  private func scheduleFade(after seconds: Double, gen: Int) {
    fadeTimer?.invalidate()
    fadeTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
      guard let self, self.generation == gen else { return }
      self.fadeOut(gen)
    }
  }
  private func fadeOut(_ gen: Int) {
    for s in surfaces { Self.fade(s.root, to: 0, seconds: PointerMath.fadeSeconds) }
    DispatchQueue.main.asyncAfter(deadline: .now() + PointerMath.fadeSeconds + 0.02) { [weak self] in
      guard let self, self.generation == gen else { return }
      for s in self.surfaces { s.clearDecorations() }
    }
  }
  private func setVisible(fadeIn seconds: Double) {
    for s in surfaces { Self.fade(s.root, to: 1, seconds: seconds) }
  }
  private static func fade(_ layer: CALayer, to value: Float, seconds: Double) {
    let from = layer.presentation()?.opacity ?? layer.opacity
    layer.removeAllAnimations()
    layer.opacity = value
    let a = CABasicAnimation(keyPath: "opacity")
    a.fromValue = from
    a.toValue = value
    a.duration = seconds
    layer.add(a, forKey: "fade")
  }
  private func moveCursor(to p: PointerPoint) {
    let height = primaryHeight
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for s in surfaces {
      let l = PointerMath.local(x: p.x, y: p.y, frame: s.frame, primaryHeight: height)
      s.cursor.position = CGPoint(x: l.x, y: l.y)
      s.cursor.isHidden = !s.frame.contains(PointerPoint(x: l.x + s.frame.x, y: l.y + s.frame.y))
    }
    CATransaction.commit()
  }

  // MARK: after landing

  private func landed(_ r: PointerRequest, _ place: PointerPlacement, reduce: Bool, gen: Int) {
    guard generation == gen, place.screen < surfaces.count else { return }
    let s = surfaces[place.screen]
    switch r.kind {
    case .move: break
    case .click:
      if !reduce { Self.pulseOnce(s.pulse) }
    case .type:
      s.arrow.opacity = 0.6
      if !reduce { Self.animate(s.arrow, "opacity", from: 1, to: 0.6, seconds: 0.8) }
    case .point:
      drawPoint(r, place, on: s, reduce: reduce)
      return  // a point stays until the next command, hide, disarm or the hard timeout
    }
    scheduleFade(after: PointerMath.holdSeconds, gen: gen)
  }
  private static func animate(
    _ l: CALayer, _ key: String, from: Float, to: Float, seconds: Double
  ) {
    let a = CABasicAnimation(keyPath: key)
    a.fromValue = from
    a.toValue = to
    a.duration = seconds
    l.add(a, forKey: key)
  }
  private static func pulseOnce(_ l: CALayer) {
    let grow = CABasicAnimation(keyPath: "transform.scale")
    grow.fromValue = 1
    grow.toValue = 2.6  // 10 pt to 26 pt
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 1
    fade.toValue = 0
    let group = CAAnimationGroup()
    group.animations = [grow, fade]
    group.duration = 0.28
    group.timingFunction = CAMediaTimingFunction(name: .easeOut)
    l.add(group, forKey: "pulse")
  }
  private static func breathe(_ l: CALayer) {
    let a = CABasicAnimation(keyPath: "transform.scale")
    a.fromValue = 1.0
    a.toValue = 1.035
    a.duration = 0.7  // 1.4 s for the full cycle
    a.autoreverses = true
    a.repeatCount = .infinity
    a.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
    l.add(a, forKey: "breathe")
  }

  private func drawPoint(_ r: PointerRequest, _ place: PointerPlacement, on s: Surface, reduce: Bool) {
    let w = max(r.w ?? 32, 16)
    let h = max(r.h ?? 32, 16)
    let c = CGPoint(x: place.local.x, y: place.local.y)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    if r.shape != .arrow {
      let pad: Double = r.shape == .ring ? 6 : 4
      let bw = w + 2 * pad
      let bh = h + 2 * pad
      let box = CGRect(x: 0, y: 0, width: bw, height: bh)
      switch r.shape {
      case .ring: s.mark.path = CGPath(ellipseIn: box, transform: nil)
      case .box:
        let radius = min(6, bw / 2, bh / 2)
        s.mark.path = CGPath(
          roundedRect: box, cornerWidth: radius, cornerHeight: radius, transform: nil)
      default:
        let line = CGMutablePath()
        line.move(to: CGPoint(x: pad, y: 1))
        line.addLine(to: CGPoint(x: bw - pad, y: 1))
        s.mark.path = line
      }
      s.mark.bounds = box
      s.mark.position = c
      s.mark.isHidden = false
    }
    if let label = r.label { showBubble(label, around: place, w: w, h: h, on: s) }
    CATransaction.commit()
    if !reduce {
      Self.breathe(s.cursor)
      if r.shape != .arrow { Self.breathe(s.mark) }
    }
  }

  private func showBubble(
    _ label: String, around place: PointerPlacement, w: Double, h: Double, on s: Surface
  ) {
    let attr = NSAttributedString(
      string: label,
      attributes: [
        .font: NSFont.systemFont(ofSize: 12, weight: .medium), .foregroundColor: NSColor.white,
      ])
    let size = attr.boundingRect(
      with: NSSize(width: 224, height: 1000), options: [.usesLineFragmentOrigin, .usesFontLeading])
    let bw = ceil(size.width) + 16
    let bh = ceil(size.height) + 10
    // The area to keep clear: the shape and padding, and the arrow body that hangs below the tip.
    let hw = max(w, 28) / 2 + 6
    let hh = max(h, 28) / 2 + 6
    let x = place.local.x
    let y = place.local.y
    let minY = min(y - hh, y - 20)
    let maxX = max(x + hw, x + 14)
    let target = PointerRect(x: x - hw, y: minY, width: maxX - (x - hw), height: y + hh - minY)
    let bounds = PointerRect(x: 0, y: 0, width: s.frame.width, height: s.frame.height)
    let o = PointerMath.labelOrigin(target: target, width: bw, height: bh, bounds: bounds)
    s.bubble.frame = CGRect(x: o.x, y: o.y, width: bw, height: bh)
    s.text.string = attr
    s.text.frame = CGRect(x: 8, y: 5, width: bw - 16, height: bh - 10)
    s.bubble.isHidden = false
  }
}
