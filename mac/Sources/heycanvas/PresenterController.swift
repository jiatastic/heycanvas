import AppKit
import Carbon
import CoreMedia
import CoreVideo
import IOSurface
import QuartzCore
import ScreenCaptureKit

private final class PresenterDisplayOverlay {
    let displayID: CGDirectDisplayID
    let panel: NSPanel
    private let rootView: NSView
    private let rootLayer: CALayer

    private let spotlightMask = CAShapeLayer()
    private let spotlightRim = CAShapeLayer()
    private let haloLayer = CAShapeLayer()

    private let loupeShadow = CALayer()
    private let loupeClip = CALayer()
    private let loupeImage = CALayer()
    private let loupeBadgeBg = CALayer()
    private let loupeBadge = CATextLayer()
    private let loupeSize = CGSize(width: 320, height: 220)
    private var zoomVisible = false
    private var retainedBuffer: CVPixelBuffer?

    init(screen: NSScreen, displayID: CGDirectDisplayID) {
        self.displayID = displayID

        rootView = NSView(frame: NSRect(origin: .zero, size: screen.frame.size))
        rootView.wantsLayer = true
        rootView.autoresizingMask = [.width, .height]
        rootLayer = rootView.layer!
        rootLayer.backgroundColor = NSColor.clear.cgColor

        panel = NSPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue - 1)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.ignoresMouseEvents = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.contentView = rootView

        setUpLayers(scale: screen.backingScaleFactor)
    }

    private func setUpLayers(scale: CGFloat) {
        spotlightMask.fillRule = .evenOdd
        spotlightMask.fillColor = NSColor(calibratedWhite: 0, alpha: 0.56).cgColor
        spotlightMask.opacity = 0
        rootLayer.addSublayer(spotlightMask)

        spotlightRim.fillColor = nil
        spotlightRim.strokeColor = NSColor(calibratedWhite: 1, alpha: 0.32).cgColor
        spotlightRim.lineWidth = 1.5
        spotlightRim.opacity = 0
        rootLayer.addSublayer(spotlightRim)

        let haloDiameter: CGFloat = 44
        haloLayer.bounds = CGRect(x: 0, y: 0, width: haloDiameter, height: haloDiameter)
        haloLayer.path = CGPath(ellipseIn: haloLayer.bounds, transform: nil)
        haloLayer.fillColor = NSColor(calibratedRed: 0.96, green: 0.72, blue: 0.0, alpha: 0.22).cgColor
        haloLayer.strokeColor = NSColor(calibratedRed: 0.96, green: 0.72, blue: 0.0, alpha: 0.88).cgColor
        haloLayer.lineWidth = 3
        haloLayer.shadowColor = NSColor.black.cgColor
        haloLayer.shadowOpacity = 0.28
        haloLayer.shadowRadius = 4
        haloLayer.shadowOffset = CGSize(width: 0, height: 1)
        haloLayer.isHidden = true
        rootLayer.addSublayer(haloLayer)

        let cornerRadius: CGFloat = 22
        loupeShadow.bounds = CGRect(origin: .zero, size: loupeSize)
        loupeShadow.cornerRadius = cornerRadius
        loupeShadow.backgroundColor = NSColor(calibratedWhite: 0.08, alpha: 1).cgColor
        loupeShadow.shadowColor = NSColor.black.cgColor
        loupeShadow.shadowOpacity = 0.36
        loupeShadow.shadowRadius = 22
        loupeShadow.shadowOffset = CGSize(width: 0, height: -8)
        loupeShadow.isHidden = true

        loupeClip.frame = loupeShadow.bounds
        loupeClip.cornerRadius = cornerRadius
        loupeClip.masksToBounds = true
        loupeClip.borderWidth = 2
        loupeClip.borderColor = NSColor(calibratedWhite: 1, alpha: 0.92).cgColor

        loupeImage.frame = loupeClip.bounds
        loupeImage.contentsGravity = .resize
        loupeImage.magnificationFilter = .linear
        loupeImage.minificationFilter = .trilinear
        loupeClip.addSublayer(loupeImage)

        loupeBadgeBg.frame = CGRect(x: loupeSize.width - 54, y: 10, width: 44, height: 20)
        loupeBadgeBg.cornerRadius = 6
        loupeBadgeBg.backgroundColor = NSColor(calibratedWhite: 0.08, alpha: 0.72).cgColor
        loupeBadge.frame = CGRect(x: 0, y: 3, width: 44, height: 14)
        loupeBadge.foregroundColor = NSColor.white.cgColor
        loupeBadge.alignmentMode = .center
        loupeBadge.font = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .semibold)
        loupeBadge.fontSize = 11
        loupeBadge.contentsScale = scale
        loupeBadgeBg.addSublayer(loupeBadge)
        loupeClip.addSublayer(loupeBadgeBg)

        loupeShadow.addSublayer(loupeClip)
        rootLayer.addSublayer(loupeShadow)
    }

    func updateScreen(_ screen: NSScreen) {
        if panel.frame != screen.frame {
            panel.setFrame(screen.frame, display: true)
            rootView.frame = NSRect(origin: .zero, size: screen.frame.size)
        }
        loupeBadge.contentsScale = screen.backingScaleFactor
    }

    func show() {
        panel.orderFrontRegardless()
    }

    func hide() {
        retainedBuffer = nil
        loupeImage.contents = nil
        panel.orderOut(nil)
    }

    func tearDown() {
        hide()
        panel.close()
    }

    func update(
        localCursor: CGPoint?,
        haloOn: Bool,
        spotlightOn: Bool,
        spotlightRadius: CGFloat,
        zoomOn: Bool,
        zoomLevel: CGFloat
    ) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)

        let bounds = rootLayer.bounds

        if spotlightOn {
            let path = CGMutablePath()
            path.addRect(bounds)
            if let p = localCursor {
                let hole = CGRect(x: p.x - spotlightRadius, y: p.y - spotlightRadius, width: spotlightRadius * 2, height: spotlightRadius * 2)
                path.addEllipse(in: hole)
                spotlightRim.path = CGPath(ellipseIn: hole, transform: nil)
                spotlightRim.opacity = 1
            } else {
                spotlightRim.path = nil
                spotlightRim.opacity = 0
            }
            spotlightMask.path = path
            spotlightMask.opacity = 1
        } else {
            spotlightMask.opacity = 0
            spotlightRim.opacity = 0
        }

        if haloOn, let p = localCursor {
            haloLayer.isHidden = false
            haloLayer.position = p
        } else {
            haloLayer.isHidden = true
        }

        let inMenuBar = localCursor.map { $0.y > bounds.height - 32 } ?? false
        zoomVisible = zoomOn && !inMenuBar && localCursor != nil && bounds.width > 0 && bounds.height > 0
        if zoomVisible, let p = localCursor {
            loupeShadow.isHidden = retainedBuffer == nil
            let pad: CGFloat = 14
            let halfW = loupeSize.width / 2
            let halfH = loupeSize.height / 2
            let cx = min(max(p.x, halfW + pad), bounds.width - halfW - pad)
            let cy = min(max(p.y, halfH + pad), bounds.height - halfH - pad)
            loupeShadow.position = CGPoint(x: cx, y: cy)

            let srcW = min(1.0, (loupeSize.width / zoomLevel) / bounds.width)
            let srcH = min(1.0, (loupeSize.height / zoomLevel) / bounds.height)
            let nx = min(max(p.x / bounds.width - srcW / 2, 0), 1 - srcW)
            let ny = min(max(p.y / bounds.height - srcH / 2, 0), 1 - srcH)
            loupeImage.contentsRect = CGRect(x: nx, y: ny, width: srcW, height: srcH)
            loupeBadge.string = String(format: "%.1f×", zoomLevel)
        } else {
            loupeShadow.isHidden = true
        }

        CATransaction.commit()
    }

    func setLoupeFrame(_ pixelBuffer: CVPixelBuffer) {
        guard let surfaceRef = CVPixelBufferGetIOSurface(pixelBuffer) else { return }
        retainedBuffer = pixelBuffer
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        loupeImage.contents = surfaceRef.takeUnretainedValue()
        if zoomVisible { loupeShadow.isHidden = false }
        CATransaction.commit()
    }

    func clearLoupeFrame() {
        retainedBuffer = nil
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        loupeImage.contents = nil
        loupeShadow.isHidden = true
        CATransaction.commit()
    }

    func pulseClick(at p: CGPoint, rightClick: Bool) {
        let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        let strokeColor = rightClick
            ? NSColor(calibratedRed: 0.12, green: 0.25, blue: 0.82, alpha: 0.9).cgColor
            : NSColor(calibratedRed: 0.96, green: 0.72, blue: 0.0, alpha: 0.95).cgColor

        let d: CGFloat = 44
        let ripple = CAShapeLayer()
        ripple.bounds = CGRect(x: 0, y: 0, width: d, height: d)
        ripple.position = p
        ripple.path = CGPath(ellipseIn: ripple.bounds, transform: nil)
        ripple.fillColor = nil
        ripple.strokeColor = strokeColor
        ripple.lineWidth = 3
        rootLayer.addSublayer(ripple)

        let ease = CAMediaTimingFunction(controlPoints: 0.23, 1.0, 0.32, 1.0)
        let dur: CFTimeInterval = reduceMotion ? 0.16 : 0.28

        CATransaction.begin()
        CATransaction.setCompletionBlock { ripple.removeFromSuperlayer() }

        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0.9
        fade.toValue = 0.0
        fade.duration = dur
        fade.timingFunction = ease
        fade.fillMode = .forwards
        fade.isRemovedOnCompletion = false
        ripple.add(fade, forKey: "fade")

        if !reduceMotion {
            let scale = CABasicAnimation(keyPath: "transform.scale")
            scale.fromValue = 0.92
            scale.toValue = 1.9
            scale.duration = dur
            scale.timingFunction = ease
            scale.fillMode = .forwards
            scale.isRemovedOnCompletion = false
            ripple.add(scale, forKey: "scale")

            let press = CABasicAnimation(keyPath: "transform.scale")
            press.fromValue = 0.84
            press.toValue = 1.0
            press.duration = 0.16
            press.timingFunction = ease
            haloLayer.add(press, forKey: "press")
        }

        CATransaction.commit()
    }
}

private final class PresenterStatusPill: NSObject {
    private let panel: NSPanel
    private let effectView: NSVisualEffectView
    private let stack: NSStackView
    private let dotView = NSView()
    private let titleLabel = NSTextField(labelWithString: "")
    private let hintLabel = NSTextField(labelWithString: "")
    private let exitButton = NSButton()
    private let onExit: () -> Void

    init(onExit: @escaping () -> Void) {
        self.onExit = onExit
        effectView = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: 220, height: 36))
        effectView.material = .hudWindow
        effectView.state = .active
        effectView.blendingMode = .behindWindow
        effectView.appearance = NSAppearance(named: .darkAqua)
        effectView.wantsLayer = true
        effectView.layer?.cornerRadius = 18
        effectView.layer?.masksToBounds = true
        effectView.layer?.borderWidth = 1
        effectView.layer?.borderColor = NSColor(calibratedWhite: 1, alpha: 0.16).cgColor

        dotView.wantsLayer = true
        dotView.translatesAutoresizingMaskIntoConstraints = false
        dotView.layer?.cornerRadius = 4
        NSLayoutConstraint.activate([
            dotView.widthAnchor.constraint(equalToConstant: 8),
            dotView.heightAnchor.constraint(equalToConstant: 8),
        ])

        titleLabel.font = NSFont.systemFont(ofSize: 12.5, weight: .semibold)
        titleLabel.textColor = .white
        titleLabel.lineBreakMode = .byTruncatingTail

        hintLabel.font = NSFont.monospacedDigitSystemFont(ofSize: 11.5, weight: .medium)
        hintLabel.textColor = NSColor(calibratedWhite: 1, alpha: 0.65)
        hintLabel.stringValue = "⌃+ / ⌃−"

        exitButton.isBordered = false
        exitButton.bezelStyle = .regularSquare
        exitButton.wantsLayer = true
        exitButton.layer?.cornerRadius = 12
        exitButton.layer?.backgroundColor = NSColor(calibratedWhite: 1, alpha: 0.16).cgColor
        exitButton.translatesAutoresizingMaskIntoConstraints = false
        exitButton.heightAnchor.constraint(equalToConstant: 24).isActive = true

        stack = NSStackView(views: [dotView, titleLabel, hintLabel, exitButton])
        stack.orientation = .horizontal
        stack.alignment = .centerY
        stack.spacing = 8
        stack.edgeInsets = NSEdgeInsets(top: 0, left: 13, bottom: 0, right: 6)
        stack.translatesAutoresizingMaskIntoConstraints = false
        effectView.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: effectView.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: effectView.trailingAnchor),
            stack.topAnchor.constraint(equalTo: effectView.topAnchor),
            stack.bottomAnchor.constraint(equalTo: effectView.bottomAnchor),
        ])

        panel = NSPanel(contentRect: effectView.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = .popUpMenu
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.isFloatingPanel = true
        panel.becomesKeyOnlyIfNeeded = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.ignoresMouseEvents = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.contentView = effectView

        super.init()
        exitButton.target = self
        exitButton.action = #selector(exitTapped)
    }

    @objc private func exitTapped() {
        onExit()
    }

    func update(haloOn: Bool, spotlightOn: Bool, zoomOn: Bool, zoomLevel: CGFloat, inDrawMode: Bool, screen: NSScreen) {
        var parts: [String] = []
        if haloOn { parts.append(spotlightOn || zoomOn ? "Halo" : "Cursor Halo") }
        if spotlightOn { parts.append("Spotlight") }
        if zoomOn { parts.append(String(format: "Zoom %.1f×", zoomLevel)) }
        titleLabel.stringValue = parts.joined(separator: " + ")

        let accent = (spotlightOn || zoomOn)
            ? NSColor(calibratedRed: 0.23, green: 0.51, blue: 0.96, alpha: 1)
            : NSColor(calibratedRed: 0.96, green: 0.72, blue: 0.0, alpha: 1)
        dotView.layer?.backgroundColor = accent.cgColor

        hintLabel.isHidden = !(spotlightOn || zoomOn)

        let escExits = (spotlightOn || zoomOn) && !inDrawMode
        let exitText = escExits ? "  Exit  Esc  " : "  Exit ✕  "
        exitButton.attributedTitle = NSAttributedString(
            string: exitText,
            attributes: [
                .foregroundColor: NSColor.white,
                .font: NSFont.systemFont(ofSize: 11.5, weight: .semibold),
            ]
        )

        effectView.layoutSubtreeIfNeeded()
        let size = NSSize(width: max(150, ceil(stack.fittingSize.width)), height: 36)
        let vf = screen.visibleFrame
        let origin = NSPoint(x: round(vf.midX - size.width / 2), y: round(vf.minY + 18))
        let target = NSRect(origin: origin, size: size)
        if panel.frame != target {
            panel.setFrame(target, display: true)
            effectView.frame = NSRect(origin: .zero, size: size)
        }
        panel.orderFrontRegardless()
    }

    func hide() {
        panel.orderOut(nil)
    }

    func tearDown() {
        panel.orderOut(nil)
        panel.close()
    }
}

final class PresenterController: NSObject, SCStreamOutput, SCStreamDelegate {
    private(set) var haloOn = false
    private(set) var spotlightOn = false
    private(set) var zoomOn = false

    private var spotlightRadius: CGFloat = 125
    private let zoomLevels: [CGFloat] = [1.5, 2.0, 2.5, 3.0, 4.0]
    private var zoomIndex = 1
    private var zoomLevel: CGFloat { zoomLevels[zoomIndex] }

    private var overlays: [CGDirectDisplayID: PresenterDisplayOverlay] = [:]
    private var statusPill: PresenterStatusPill!
    private var lastPillDisplayID: CGDirectDisplayID?
    private var globalMonitor: Any?
    private var localMonitor: Any?
    private var localKeyMonitor: Any?
    private var pollTimer: Timer?
    private var screenSyncWork: DispatchWorkItem?
    private var lastMouse: NSPoint = .zero

    private var growKey: HotKey?
    private var shrinkKey: HotKey?
    private var escapeKey: HotKey?

    private var stream: SCStream?
    private var streamDisplayID: CGDirectDisplayID?
    private let streamQueue = DispatchQueue(label: "heycanvas.loupe.stream", qos: .userInteractive)
    private var startingStream = false

    var anyActive: Bool { haloOn || spotlightOn || zoomOn }
    private var inDrawMode = false
    var onStateChange: (() -> Void)?

    func setInDrawMode(_ drawing: Bool) {
        guard inDrawMode != drawing else { return }
        inDrawMode = drawing
        syncTemporaryHotKeys()
        updateStatusPill()
    }

    override init() {
        super.init()
        statusPill = PresenterStatusPill { [weak self] in self?.turnAllOff() }
        syncScreens()
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            self?.scheduleSyncScreens()
        }
    }

    private func scheduleSyncScreens() {
        screenSyncWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.syncScreens() }
        screenSyncWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08, execute: work)
    }

    deinit {
        stopTracking()
        stopZoomStream()
        statusPill?.tearDown()
    }

    func toggleHalo() {
        haloOn.toggle()
        Log.write("presenter halo \(haloOn ? "on" : "off")")
        applyState()
    }

    func toggleSpotlight() {
        spotlightOn.toggle()
        Log.write("presenter spotlight \(spotlightOn ? "on" : "off")")
        applyState()
    }

    func toggleZoom() {
        if !zoomOn {
            if !CGPreflightScreenCaptureAccess() {
                CGRequestScreenCaptureAccess()
                OverlayController.openSettings("Privacy_ScreenCapture")
                Log.write("presenter zoom blocked: missing Screen Recording permission")
                return
            }
            zoomOn = true
        } else {
            zoomOn = false
        }
        Log.write("presenter zoom \(zoomOn ? "on" : "off")")
        applyState()
    }

    func turnAllOff() {
        guard anyActive else { return }
        haloOn = false
        spotlightOn = false
        zoomOn = false
        Log.write("presenter all off")
        applyState()
    }

    func increaseSize() {
        if zoomOn {
            zoomIndex = min(zoomLevels.count - 1, zoomIndex + 1)
            Log.write("presenter zoom level \(zoomLevel)x")
        } else if spotlightOn {
            spotlightRadius = min(340, spotlightRadius + 25)
            Log.write("presenter spotlight radius \(Int(spotlightRadius))")
        }
        updateStatusPill()
        refreshAtCurrentMouse(force: true)
    }

    func decreaseSize() {
        if zoomOn {
            zoomIndex = max(0, zoomIndex - 1)
            Log.write("presenter zoom level \(zoomLevel)x")
        } else if spotlightOn {
            spotlightRadius = max(60, spotlightRadius - 25)
            Log.write("presenter spotlight radius \(Int(spotlightRadius))")
        }
        updateStatusPill()
        refreshAtCurrentMouse(force: true)
    }

    private func applyState() {
        if anyActive {
            for overlay in overlays.values { overlay.show() }
            startTracking()
        } else {
            stopTracking()
            for overlay in overlays.values { overlay.hide() }
            statusPill.hide()
            lastPillDisplayID = nil
        }

        syncTemporaryHotKeys()

        if zoomOn {
            ensureZoomStream(for: displayID(at: NSEvent.mouseLocation))
        } else {
            stopZoomStream()
        }

        updateStatusPill()
        refreshAtCurrentMouse(force: true)
        onStateChange?()
    }

    private func updateStatusPill() {
        guard anyActive else {
            statusPill.hide()
            lastPillDisplayID = nil
            return
        }
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first(where: { NSMouseInRect(mouse, $0.frame, false) }) ?? NSScreen.main ?? NSScreen.screens.first
        guard let screen else { return }
        lastPillDisplayID = OverlayController.displayID(for: screen)
        statusPill.update(
            haloOn: haloOn,
            spotlightOn: spotlightOn,
            zoomOn: zoomOn,
            zoomLevel: zoomLevel,
            inDrawMode: inDrawMode,
            screen: screen
        )
    }

    private func syncTemporaryHotKeys() {
        if spotlightOn || zoomOn {
            if growKey == nil {
                growKey = HotKey(keyCode: kVK_ANSI_Equal, modifiers: controlKey) { [weak self] in self?.increaseSize() }
            }
            if shrinkKey == nil {
                shrinkKey = HotKey(keyCode: kVK_ANSI_Minus, modifiers: controlKey) { [weak self] in self?.decreaseSize() }
            }
        } else {
            growKey = nil
            shrinkKey = nil
        }

        // Global Esc only while a focus tool (spotlight/zoom) owns the screen. Halo alone is often
        // left on for a whole talk, so it must not steal Esc from every other app.
        if (spotlightOn || zoomOn) && !inDrawMode {
            if escapeKey == nil {
                escapeKey = HotKey(keyCode: kVK_Escape, modifiers: 0) { [weak self] in self?.turnAllOff() }
            }
        } else {
            escapeKey = nil
        }

        if anyActive && !inDrawMode {
            if localKeyMonitor == nil {
                localKeyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                    guard let self, self.anyActive, !self.inDrawMode, Int(event.keyCode) == kVK_Escape else { return event }
                    self.turnAllOff()
                    return nil
                }
            }
        } else {
            if let m = localKeyMonitor { NSEvent.removeMonitor(m); localKeyMonitor = nil }
        }
    }

    private func syncScreens() {
        var live = Set<CGDirectDisplayID>()
        for screen in NSScreen.screens {
            let id = OverlayController.displayID(for: screen)
            live.insert(id)
            if let existing = overlays[id] {
                existing.updateScreen(screen)
            } else {
                let overlay = PresenterDisplayOverlay(screen: screen, displayID: id)
                overlays[id] = overlay
                if anyActive { overlay.show() }
            }
        }
        for id in overlays.keys where !live.contains(id) {
            overlays.removeValue(forKey: id)?.tearDown()
            if streamDisplayID == id { stopZoomStream() }
        }
        if anyActive {
            updateStatusPill()
            refreshAtCurrentMouse(force: true)
        }
    }

    private func displayID(at point: NSPoint) -> CGDirectDisplayID? {
        if let hit = NSScreen.screens.first(where: { NSMouseInRect(point, $0.frame, false) }) {
            let id = OverlayController.displayID(for: hit)
            if overlays[id] != nil { return id }
        }
        return overlays.keys.first
    }

    private func startTracking() {
        if globalMonitor == nil {
            let mask: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .leftMouseDown, .rightMouseDown]
            globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: mask) { [weak self] event in
                self?.handlePointerEvent(event)
            }
            localMonitor = NSEvent.addLocalMonitorForEvents(matching: mask) { [weak self] event in
                self?.handlePointerEvent(event)
                return event
            }
        }
        if pollTimer == nil {
            let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in
                self?.refreshAtCurrentMouse(force: false)
            }
            RunLoop.main.add(timer, forMode: .common)
            pollTimer = timer
        }
    }

    private func stopTracking() {
        if let m = globalMonitor { NSEvent.removeMonitor(m); globalMonitor = nil }
        if let m = localMonitor { NSEvent.removeMonitor(m); localMonitor = nil }
        if let m = localKeyMonitor { NSEvent.removeMonitor(m); localKeyMonitor = nil }
        pollTimer?.invalidate()
        pollTimer = nil
    }

    private func handlePointerEvent(_ event: NSEvent) {
        guard anyActive else { return }
        refreshAtCurrentMouse(force: false)
        if haloOn, event.type == .leftMouseDown || event.type == .rightMouseDown {
            let mouse = NSEvent.mouseLocation
            if let id = displayID(at: mouse), let overlay = overlays[id] {
                let frame = overlay.panel.frame
                let p = CGPoint(x: mouse.x - frame.minX, y: mouse.y - frame.minY)
                overlay.pulseClick(at: p, rightClick: event.type == .rightMouseDown)
            }
        }
    }

    private func refreshAtCurrentMouse(force: Bool) {
        guard anyActive else { return }
        let mouse = NSEvent.mouseLocation
        if !force && mouse == lastMouse { return }
        lastMouse = mouse

        let activeID = displayID(at: mouse)
        if let activeID, activeID != lastPillDisplayID {
            updateStatusPill()
        }
        if zoomOn, let activeID, activeID != streamDisplayID {
            ensureZoomStream(for: activeID)
        }

        for (id, overlay) in overlays {
            let local: CGPoint?
            if id == activeID {
                let frame = overlay.panel.frame
                local = CGPoint(x: mouse.x - frame.minX, y: mouse.y - frame.minY)
            } else {
                local = nil
            }
            overlay.update(
                localCursor: local,
                haloOn: haloOn,
                spotlightOn: spotlightOn,
                spotlightRadius: spotlightRadius,
                zoomOn: zoomOn,
                zoomLevel: zoomLevel
            )
        }
    }

    private func ensureZoomStream(for displayID: CGDirectDisplayID?) {
        guard zoomOn, let targetID = displayID else { return }
        if streamDisplayID == targetID && (stream != nil || startingStream) { return }
        stopZoomStream()
        streamDisplayID = targetID
        startingStream = true

        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                guard self.zoomOn, self.streamDisplayID == targetID else {
                    self.startingStream = false
                    return
                }
                guard let display = content.displays.first(where: { $0.displayID == targetID }) ?? content.displays.first else {
                    self.startingStream = false
                    return
                }
                let screen = NSScreen.screens.first(where: { OverlayController.displayID(for: $0) == targetID }) ?? NSScreen.main
                let ours = content.applications.filter { $0.processID == ProcessInfo.processInfo.processIdentifier }
                let filter = SCContentFilter(display: display, excludingApplications: ours, exceptingWindows: [])
                let config = SCStreamConfiguration()
                let scale = screen?.backingScaleFactor ?? 2
                config.width = Int(CGFloat(display.width) * scale)
                config.height = Int(CGFloat(display.height) * scale)
                config.minimumFrameInterval = CMTime(value: 1, timescale: 60)
                config.pixelFormat = kCVPixelFormatType_32BGRA
                config.showsCursor = true
                config.queueDepth = 3
                config.scalesToFit = false

                let scStream = SCStream(filter: filter, configuration: config, delegate: self)
                try scStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.streamQueue)
                try await scStream.startCapture()

                guard self.zoomOn, self.streamDisplayID == targetID else {
                    try? await scStream.stopCapture()
                    self.startingStream = false
                    return
                }
                self.stream = scStream
                self.startingStream = false
                Log.write("presenter zoom stream started on display \(targetID)")
            } catch {
                self.startingStream = false
                self.streamDisplayID = nil
                self.zoomOn = false
                self.applyState()
                Log.write("presenter zoom stream failed: \(error.localizedDescription)")
            }
        }
    }

    private func stopZoomStream() {
        let old = stream
        stream = nil
        streamDisplayID = nil
        startingStream = false
        for overlay in overlays.values { overlay.clearLoupeFrame() }
        if let old {
            Task { try? await old.stopCapture() }
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else { return }
        let statusKey = CMSampleBuffer.PerSampleAttachmentsDictionary.Key(rawValue: SCStreamFrameInfo.status.rawValue as CFString)
        guard let attachments = sampleBuffer.sampleAttachments.first,
              let statusRaw = (attachments[statusKey] as? NSNumber)?.intValue,
              let status = SCFrameStatus(rawValue: statusRaw),
              status == .complete,
              let pixelBuffer = sampleBuffer.imageBuffer
        else { return }

        DispatchQueue.main.async { [weak self] in
            guard let self, self.zoomOn, self.stream === stream,
                  let id = self.streamDisplayID, let overlay = self.overlays[id]
            else { return }
            overlay.setLoupeFrame(pixelBuffer)
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        Log.write("presenter zoom stream stopped: \(error.localizedDescription)")
        DispatchQueue.main.async { [weak self] in
            guard let self, self.stream === stream else { return }
            self.zoomOn = false
            self.applyState()
        }
    }
}
