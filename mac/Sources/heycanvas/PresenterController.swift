import AppKit
import Carbon
import CoreMedia
import CoreVideo
import IOSurface
import QuartzCore
import ScreenCaptureKit

/// Pure native CoreAnimation overlay for one physical display. Always click-through, 0% idle CPU.
/// Uses standard unflipped AppKit/CoreAnimation coordinates (bottom-left origin, matching NSEvent.mouseLocation
/// and IOSurface contentsRect on macOS) so text, shapes, and live zoom frames all stay right-side up.
private final class PresenterDisplayOverlay {
    let displayID: CGDirectDisplayID
    let panel: NSPanel
    private let rootView: NSView
    private let rootLayer: CALayer

    // Spotlight: full-screen dimming layer with even-odd circular cutout + subtle rim.
    private let spotlightMask = CAShapeLayer()
    private let spotlightRim = CAShapeLayer()

    // Cursor highlight: warm amber halo + crisp click ripples.
    private let haloLayer = CAShapeLayer()

    // Zoom loupe: rounded floating lens backed by zero-copy SCStream IOSurface.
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
        // Below .popUpMenu so menu bar dropdowns and context menus always stay visible and clickable on top.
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
        // Spotlight dim + cutout
        spotlightMask.fillRule = .evenOdd
        spotlightMask.fillColor = NSColor(calibratedWhite: 0, alpha: 0.56).cgColor
        spotlightMask.opacity = 0
        rootLayer.addSublayer(spotlightMask)

        spotlightRim.fillColor = nil
        spotlightRim.strokeColor = NSColor(calibratedWhite: 1, alpha: 0.32).cgColor
        spotlightRim.lineWidth = 1.5
        spotlightRim.opacity = 0
        rootLayer.addSublayer(spotlightRim)

        // Cursor halo
        let d: CGFloat = 44
        haloLayer.bounds = CGRect(x: 0, y: 0, width: d, height: d)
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

        // Zoom loupe
        let r: CGFloat = 22
        loupeShadow.bounds = CGRect(origin: .zero, size: loupeSize)
        loupeShadow.cornerRadius = r
        loupeShadow.backgroundColor = NSColor(calibratedWhite: 0.08, alpha: 1).cgColor
        loupeShadow.shadowColor = NSColor.black.cgColor
        loupeShadow.shadowOpacity = 0.36
        loupeShadow.shadowRadius = 22
        loupeShadow.shadowOffset = CGSize(width: 0, height: -8)
        loupeShadow.isHidden = true

        loupeClip.frame = loupeShadow.bounds
        loupeClip.cornerRadius = r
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

        // 1. Spotlight (dims all monitors; cuts a glowing hole on the display containing the cursor)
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

        // 2. Cursor Highlight Halo
        if haloOn, let p = localCursor {
            haloLayer.isHidden = false
            haloLayer.position = p
        } else {
            haloLayer.isHidden = true
        }

        // 3. Zoom Loupe (stays hidden until the first live frame arrives, and steps aside in the top menu bar strip)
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

            // Normalized crop rect in unflipped CALayer/IOSurface space (y=0 bottom, y=1 top), clamped to [0, 1].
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

/// Manages Cursor Highlight (⌃1), Spotlight (⌃2), and Screen Zoom Loupe (⌃3) across all connected displays.
final class PresenterController: NSObject, SCStreamOutput, SCStreamDelegate {
    private(set) var haloOn = false
    private(set) var spotlightOn = false
    private(set) var zoomOn = false

    private var spotlightRadius: CGFloat = 125
    private let zoomLevels: [CGFloat] = [1.5, 2.0, 2.5, 3.0, 4.0]
    private var zoomIndex = 1  // 2.0× default
    private var zoomLevel: CGFloat { zoomLevels[zoomIndex] }

    private var overlays: [CGDirectDisplayID: PresenterDisplayOverlay] = [:]
    private var globalMonitor: Any?
    private var localMonitor: Any?
    private var pollTimer: Timer?
    private var lastMouse: NSPoint = .zero

    // Temporary hotkeys registered ONLY while Spotlight or Zoom is active (never stolen when off).
    private var growKey: HotKey?
    private var shrinkKey: HotKey?
    private var escapeKey: HotKey?

    // Live ScreenCaptureKit stream for the Zoom Loupe (only runs while zoomOn == true).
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
    }

    override init() {
        super.init()
        syncScreens()
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            self?.syncScreens()
        }
    }

    deinit {
        stopTracking()
        stopZoomStream()
    }

    // MARK: - Toggles & adjustments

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

    func dismissFocusTools() {
        guard spotlightOn || zoomOn else { return }
        spotlightOn = false
        zoomOn = false
        Log.write("presenter focus tools dismissed via Esc")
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
        refreshAtCurrentMouse(force: true)
    }

    // MARK: - State coordination

    private func applyState() {
        if anyActive {
            for overlay in overlays.values { overlay.show() }
            startTracking()
        } else {
            stopTracking()
            for overlay in overlays.values { overlay.hide() }
        }

        syncTemporaryHotKeys()

        if zoomOn {
            ensureZoomStream(for: displayID(at: NSEvent.mouseLocation))
        } else {
            stopZoomStream()
        }

        refreshAtCurrentMouse(force: true)
        onStateChange?()
    }

    private func syncTemporaryHotKeys() {
        if spotlightOn || zoomOn {
            if growKey == nil {
                growKey = HotKey(keyCode: kVK_ANSI_Equal, modifiers: controlKey) { [weak self] in self?.increaseSize() }
            }
            if shrinkKey == nil {
                shrinkKey = HotKey(keyCode: kVK_ANSI_Minus, modifiers: controlKey) { [weak self] in self?.decreaseSize() }
            }
            // Only claim Esc outside draw mode so draw mode keeps its own Esc behavior.
            if !inDrawMode && escapeKey == nil {
                escapeKey = HotKey(keyCode: kVK_Escape, modifiers: 0) { [weak self] in self?.dismissFocusTools() }
            } else if inDrawMode {
                escapeKey = nil
            }
        } else {
            growKey = nil
            shrinkKey = nil
            escapeKey = nil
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
        if anyActive { refreshAtCurrentMouse(force: true) }
    }

    private func displayID(at point: NSPoint) -> CGDirectDisplayID? {
        if let hit = NSScreen.screens.first(where: { NSMouseInRect(point, $0.frame, false) }) {
            let id = OverlayController.displayID(for: hit)
            if overlays[id] != nil { return id }
        }
        return overlays.keys.first
    }

    // MARK: - 1:1 Pointer tracking & click feedback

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
            // Backup 60Hz sync for apps or Spaces transitions that suppress global mouseMoved events.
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

    // MARK: - Live ScreenCaptureKit stream for Zoom Loupe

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
