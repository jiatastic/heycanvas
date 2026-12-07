import AppKit
import CoreImage
import CoreMedia
import CoreVideo
import ScreenCaptureKit
import Vision

/// Tracks page scrolling and window motion underneath screen-layer drawings while in pass mode.
/// Uses Apple Vision (VNTranslationalImageRegistrationRequest) on a lightweight 1× SCStream cropped around
/// the drawings (or cursor when off-screen) so annotations stick to the exact pixels without boundary drift.
/// Falls back to global scrollWheel events automatically if Screen Recording permission is not granted.
final class ScrollTracker: NSObject, SCStreamOutput, SCStreamDelegate {
    private let displayID: CGDirectDisplayID
    private let onDelta: (CGFloat, CGFloat) -> Void

    private var active = false
    /// Screen-space bounding box (CSS px, top-left origin) of the screen layer's shapes, if any.
    private var anchorRect: CGRect?
    private var displaySize: CGSize = CGSize(width: 1440, height: 900)
    private var displayFrame: CGRect = .zero

    // Vision + ScreenCaptureKit state (all accessed on `visionQueue`).
    private let visionQueue = DispatchQueue(label: "heycanvas.scroll.vision", qos: .userInteractive)
    private var stream: SCStream?
    private var startingStream = false
    private var prevBuffer: CVPixelBuffer?
    private var prevImage: CIImage?
    private var busy = false
    /// Lock for cross-thread access to anchorRect & display geometry.
    private let stateLock = NSLock()

    // Fallback wheel monitor when Screen Recording permission isn't granted.
    private var wheelMonitor: Any?

    // Track user interaction so Vision only emits deltas during real scrolling/dragging (prevents video playback drift).
    private var lastInteractionTime: CFTimeInterval = 0
    private var lastMouse: NSPoint = .zero
    private var interactionMonitor: Any?
    private var localInteractionMonitor: Any?
    private var workspaceObservers: [NSObjectProtocol] = []

    init(displayID: CGDirectDisplayID, frame: CGRect, onDelta: @escaping (CGFloat, CGFloat) -> Void) {
        self.displayID = displayID
        self.displayFrame = frame
        self.displaySize = frame.size
        self.onDelta = onDelta
        super.init()

        let resetOnSwitch: (Notification) -> Void = { [weak self] _ in
            self?.resetReference()
        }
        let nc = NSWorkspace.shared.notificationCenter
        workspaceObservers.append(nc.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main, using: resetOnSwitch))
        workspaceObservers.append(nc.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main, using: resetOnSwitch))
    }

    deinit {
        stop()
        let nc = NSWorkspace.shared.notificationCenter
        workspaceObservers.forEach { nc.removeObserver($0) }
    }

    func updateFrame(_ frame: CGRect) {
        stateLock.lock()
        displayFrame = frame
        displaySize = frame.size
        stateLock.unlock()
        resetReference()
    }

    func setAnchor(enabled: Bool, rect: CGRect?) {
        stateLock.lock()
        anchorRect = rect
        stateLock.unlock()

        if enabled && !active {
            start()
        } else if !enabled && active {
            stop()
        }
    }

    func resetReference() {
        visionQueue.async { [weak self] in
            self?.prevBuffer = nil
            self?.prevImage = nil
        }
    }

    private func start() {
        guard !active else { return }
        active = true
        installInteractionMonitors()

        if CGPreflightScreenCaptureAccess() {
            startVisionStream()
        } else {
            startWheelFallback()
        }
    }

    func stop() {
        guard active || stream != nil || wheelMonitor != nil else { return }
        active = false
        removeInteractionMonitors()
        stopWheelFallback()
        stopVisionStream()
    }

    // MARK: - Interaction window (only apply pixel motion right after scrolling or dragging)

    private func installInteractionMonitors() {
        guard interactionMonitor == nil else { return }
        let mask: NSEvent.EventTypeMask = [.scrollWheel, .leftMouseDragged, .keyDown]
        let record: (NSEvent) -> Void = { [weak self] event in
            guard let self else { return }
            // Only arm tracking when scrolling, dragging a window/scrollbar, or using page/arrow keys.
            if event.type == .keyDown {
                let code = event.keyCode
                let scrollKeys: Set<UInt16> = [116, 121, 125, 126, 49, 115, 119] // PgUp, PgDn, Down, Up, Space, Home, End
                if !scrollKeys.contains(code) { return }
            }
            self.stateLock.lock()
            self.lastInteractionTime = CFAbsoluteTimeGetCurrent()
            self.lastMouse = NSEvent.mouseLocation
            self.stateLock.unlock()
        }
        interactionMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.scrollWheel, .leftMouseDragged], handler: record)
        localInteractionMonitor = NSEvent.addLocalMonitorForEvents(matching: mask) { event in
            record(event)
            return event
        }
    }

    private func removeInteractionMonitors() {
        if let m = interactionMonitor { NSEvent.removeMonitor(m); interactionMonitor = nil }
        if let m = localInteractionMonitor { NSEvent.removeMonitor(m); localInteractionMonitor = nil }
    }

    // MARK: - Fallback: global scrollWheel delta (zero permission)

    private func startWheelFallback() {
        guard wheelMonitor == nil else { return }
        wheelMonitor = NSEvent.addGlobalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
            guard let self, self.active else { return }
            let mouse = NSEvent.mouseLocation
            self.stateLock.lock()
            let frame = self.displayFrame
            self.stateLock.unlock()
            guard NSMouseInRect(mouse, frame, false) else { return }

            let scale: CGFloat = event.hasPreciseScrollingDeltas ? 1.0 : 12.0
            let dx = event.scrollingDeltaX * scale
            let dy = event.scrollingDeltaY * scale
            if abs(dx) < 0.25 && abs(dy) < 0.25 { return }
            DispatchQueue.main.async { [weak self] in
                self?.onDelta(dx, dy)
            }
        }
        Log.write("scroll tracker started (wheel fallback) on display \(displayID)")
    }

    private func stopWheelFallback() {
        if let m = wheelMonitor { NSEvent.removeMonitor(m); wheelMonitor = nil }
    }

    // MARK: - Vision pixel-lock via 1× ScreenCaptureKit stream

    private func startVisionStream() {
        guard stream == nil, !startingStream else { return }
        startingStream = true
        resetReference()

        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                guard self.active else {
                    self.startingStream = false
                    return
                }
                guard let display = content.displays.first(where: { $0.displayID == self.displayID }) ?? content.displays.first else {
                    self.startingStream = false
                    self.startWheelFallback()
                    return
                }
                let ours = content.applications.filter { $0.processID == ProcessInfo.processInfo.processIdentifier }
                let filter = SCContentFilter(display: display, excludingApplications: ours, exceptingWindows: [])
                let config = SCStreamConfiguration()
                // 1× logical point resolution: Vision tx/ty come out directly in CSS px, and matching takes ~2ms.
                config.width = display.width
                config.height = display.height
                config.minimumFrameInterval = CMTime(value: 1, timescale: 60)
                config.pixelFormat = kCVPixelFormatType_32BGRA
                config.showsCursor = false
                config.queueDepth = 3
                config.scalesToFit = true

                let scStream = SCStream(filter: filter, configuration: config, delegate: self)
                try scStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.visionQueue)
                try await scStream.startCapture()

                guard self.active else {
                    try? await scStream.stopCapture()
                    self.startingStream = false
                    return
                }
                self.stream = scStream
                self.startingStream = false
                Log.write("scroll tracker started (Vision) on display \(self.displayID)")
            } catch {
                self.startingStream = false
                Log.write("scroll tracker Vision failed, using wheel fallback: \(error.localizedDescription)")
                if self.active { self.startWheelFallback() }
            }
        }
    }

    private func stopVisionStream() {
        let old = stream
        stream = nil
        startingStream = false
        resetReference()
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

        if busy { return }
        busy = true
        defer { busy = false }

        let currImage = CIImage(cvPixelBuffer: pixelBuffer)
        let imgExtent = currImage.extent
        guard imgExtent.width > 64, imgExtent.height > 64 else { return }

        stateLock.lock()
        let anchor = anchorRect
        let frame = displayFrame
        let lastInput = lastInteractionTime
        let mouse = lastMouse
        stateLock.unlock()

        let now = CFAbsoluteTimeGetCurrent()
        // Only track pixel shifts within 1.4s of a scroll/drag gesture (covers trackpad momentum deceleration,
        // while keeping annotations rock-steady when a video or GIF animates on an untouched screen).
        let trackingArmed = (now - lastInput) < 1.4

        guard let oldImage = prevImage, trackingArmed else {
            prevBuffer = pixelBuffer
            prevImage = currImage
            return
        }

        // Crop a 420×420 pt patch around the drawing (or around the cursor if the drawing scrolled off-screen),
        // normalized to origin (0, 0) for Vision.
        let cropRect = Self.computeCropRect(anchor: anchor, mouse: mouse, displayFrame: frame, imageExtent: imgExtent)
        let originShift = CGAffineTransform(translationX: -cropRect.origin.x, y: -cropRect.origin.y)
        let prevCrop = oldImage.cropped(to: cropRect).transformed(by: originShift)
        let currCrop = currImage.cropped(to: cropRect).transformed(by: originShift)

        // Update reference before returning so next frame compares against this one.
        prevBuffer = pixelBuffer
        prevImage = currImage

        let request = VNTranslationalImageRegistrationRequest(targetedCIImage: currCrop, options: [:])
        let handler = VNImageRequestHandler(ciImage: prevCrop, options: [:])
        guard (try? handler.perform([request])) != nil,
              let obs = request.results?.first as? VNImageTranslationAlignmentObservation
        else { return }

        let t = obs.alignmentTransform
        // Verified empirically on macOS: content shift in CSS top-left coords is dx = -tx, dy = +ty.
        var dx = -t.tx
        let dy = t.ty

        // Reject sub-pixel noise and huge single-frame scene cuts (tab switches / app switches).
        if hypot(dx, dy) < 0.75 { return }
        if abs(dx) > 180 || abs(dy) > 180 { return }
        // Keep vertical scrolling laser-straight when horizontal drift is tiny.
        if abs(dy) >= 2.0 && abs(dx) < 1.5 { dx = 0 }

        DispatchQueue.main.async { [weak self] in
            guard let self, self.active else { return }
            self.onDelta(dx, dy)
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        Log.write("scroll tracker Vision stopped: \(error.localizedDescription)")
        DispatchQueue.main.async { [weak self] in
            guard let self, self.stream === stream else { return }
            self.stream = nil
            if self.active { self.startWheelFallback() }
        }
    }

    /// Computes a clamped CIImage crop rectangle (bottom-left origin) centered on the drawings while on-screen,
    /// or centered on the cursor once drawings scroll out of view (so scrolling back brings them back).
    private static func computeCropRect(anchor: CGRect?, mouse: NSPoint, displayFrame: CGRect, imageExtent: CGRect) -> CGRect {
        let w = imageExtent.width
        let h = imageExtent.height
        let side = min(420, min(w, h) * 0.7)

        // Default center: cursor on this display, or center of screen.
        var cx = w / 2
        var cy = h / 2
        if NSMouseInRect(mouse, displayFrame, false) {
            cx = mouse.x - displayFrame.minX
            cy = mouse.y - displayFrame.minY
        }

        // Prefer centering on the drawings if any part of them is currently visible on screen.
        if let a = anchor {
            let visible = CGRect(x: 0, y: 0, width: w, height: h)
            if a.intersects(visible) {
                let cssCenterX = a.midX
                let cssCenterY = a.midY
                cx = cssCenterX
                cy = h - cssCenterY  // convert CSS top-left Y to CIImage bottom-left Y
            }
        }

        let x = min(max(cx - side / 2, 0), max(0, w - side))
        let y = min(max(cy - side / 2, 0), max(0, h - side))
        return CGRect(x: floor(x), y: floor(y), width: floor(side), height: floor(side))
    }
}
