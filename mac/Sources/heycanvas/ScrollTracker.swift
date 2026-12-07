import AppKit
import CoreImage
import CoreMedia
import CoreVideo
import ScreenCaptureKit
import Vision

/// Tracks scrolling and window movement underneath screen-layer drawings while in pass mode.
///
/// Uses 60fps 1× ScreenCaptureKit frames + pixel-diff active-region detection + Apple Vision
/// (`VNTranslationalImageRegistrationRequest`):
///   1. Pixel-diff scan (~0.15ms on a 12px grid) finds the EXACT changing region on screen,
///      automatically excluding fixed headers (menu bar, browser tabs, YouTube nav/pills),
///      fixed sidebars, and static wallpapers so Vision never locks onto static chrome.
///   2. Verifies the changing region belongs to the drawing (ignoring scrolls in unrelated panes
///      or scrolls under a drawing pinned to a fixed header, while continuing to track once the
///      drawing scrolls past the top/bottom edge of its scrollable column).
///   3. Runs 60fps Vision strictly inside the inset active region with reference-frame accumulation
///      so slow scrolling never drops sub-pixel motion and rubber-band snap-back tracks 1:1.
final class ScrollTracker: NSObject, SCStreamOutput, SCStreamDelegate {
    private let displayID: CGDirectDisplayID
    private let onDelta: (CGFloat, CGFloat) -> Void

    private var active = false
    private var anchorRect: CGRect?
    private var displayFrame: CGRect = .zero

    private let visionQueue = DispatchQueue(label: "heycanvas.scroll.vision", qos: .userInteractive)
    private var stream: SCStream?
    private var startingStream = false
    private var hasVisionStream = false
    private var refBuffer: CVPixelBuffer?
    private var refImage: CIImage?
    private var busy = false
    /// True once the current drawing has been confirmed inside a scrollable/draggable region,
    /// so scrolling it off the top/bottom edge and back still restores its exact position.
    private var anchorLockedToMotion = false

    private let stateLock = NSLock()
    private var lastWheelTime: CFTimeInterval = 0
    private var lastWheelXTime: CFTimeInterval = 0
    private var lastWheelYTime: CFTimeInterval = 0
    private var lastDragTime: CFTimeInterval = 0
    private var lastMouse: NSPoint = .zero

    private var globalMonitor: Any?
    private var workspaceObservers: [NSObjectProtocol] = []

    init(displayID: CGDirectDisplayID, frame: CGRect, onDelta: @escaping (CGFloat, CGFloat) -> Void) {
        self.displayID = displayID
        self.displayFrame = frame
        self.onDelta = onDelta
        super.init()

        let resetOnSwitch: (Notification) -> Void = { [weak self] _ in
            self?.resetState()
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
        stateLock.withLock {
            displayFrame = frame
        }
        resetState()
    }

    func setAnchor(enabled: Bool, rect: CGRect?) {
        stateLock.withLock {
            anchorRect = rect
        }

        if enabled && !active {
            start()
        } else if !enabled && active {
            stop()
        }
    }

    func resetState() {
        stateLock.withLock {
            lastWheelTime = 0
            lastWheelXTime = 0
            lastWheelYTime = 0
            lastDragTime = 0
        }
        visionQueue.async { [weak self] in
            self?.refBuffer = nil
            self?.refImage = nil
            self?.anchorLockedToMotion = false
        }
    }

    private func start() {
        guard !active else { return }
        active = true
        resetState()
        installInputMonitor()
        if CGPreflightScreenCaptureAccess() {
            startVisionStream()
        } else {
            Log.write("scroll tracker started (wheel fallback — no Screen Recording) on display \(displayID)")
        }
    }

    func stop() {
        guard active || stream != nil || globalMonitor != nil else { return }
        active = false
        removeInputMonitor()
        stopVisionStream()
        resetState()
    }

    // MARK: - Activity Monitor (Scroll & Window/Scrollbar Drag)

    private func installInputMonitor() {
        guard globalMonitor == nil else { return }
        globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.scrollWheel, .leftMouseDragged]) { [weak self] event in
            self?.handleInput(event)
        }
    }

    private func removeInputMonitor() {
        if let m = globalMonitor { NSEvent.removeMonitor(m); globalMonitor = nil }
    }

    private func handleInput(_ event: NSEvent) {
        guard active else { return }
        let mouse = NSEvent.mouseLocation
        let now = CFAbsoluteTimeGetCurrent()

        let fallbackDelta: (CGFloat, CGFloat)? = stateLock.withLock {
            let frame = displayFrame
            let usingVision = hasVisionStream || startingStream
            lastMouse = mouse

            if event.type == .leftMouseDragged {
                lastDragTime = now
                return nil
            }

            guard NSMouseInRect(mouse, frame, false) else { return nil }

            let scale: CGFloat = event.hasPreciseScrollingDeltas ? 1.0 : 12.0
            let dx = event.scrollingDeltaX * scale
            let dy = event.scrollingDeltaY * scale
            if abs(dx) > 0.1 || abs(dy) > 0.1 {
                lastWheelTime = now
                if abs(dx) > 1.5 || abs(dx) > abs(dy) * 0.35 { lastWheelXTime = now }
                if abs(dy) > 1.5 || abs(dy) > abs(dx) * 0.35 { lastWheelYTime = now }
            }
            if usingVision { return nil }
            if abs(dx) < 0.15 && abs(dy) < 0.15 { return nil }
            return (dx, dy)
        }

        if let (dx, dy) = fallbackDelta {
            DispatchQueue.main.async { [weak self] in
                guard let self, self.active else { return }
                self.onDelta(dx, dy)
            }
        }
    }

    // MARK: - 60fps Diff-Aware Vision Registration

    private func setVisionState(starting: Bool, running: Bool) {
        stateLock.withLock {
            startingStream = starting
            hasVisionStream = running
        }
    }

    private func startVisionStream() {
        let already = stateLock.withLock { stream != nil || startingStream }
        guard !already else { return }
        setVisionState(starting: true, running: false)

        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                guard self.active else {
                    self.setVisionState(starting: false, running: false)
                    return
                }
                guard let display = content.displays.first(where: { $0.displayID == self.displayID }) ?? content.displays.first else {
                    self.setVisionState(starting: false, running: false)
                    return
                }
                let ours = content.applications.filter { $0.processID == ProcessInfo.processInfo.processIdentifier }
                let filter = SCContentFilter(display: display, excludingApplications: ours, exceptingWindows: [])
                let config = SCStreamConfiguration()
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
                    self.setVisionState(starting: false, running: false)
                    return
                }
                self.stream = scStream
                self.setVisionState(starting: false, running: true)
                Log.write("scroll tracker started (60fps Vision) on display \(self.displayID)")
            } catch {
                self.setVisionState(starting: false, running: false)
                Log.write("scroll tracker Vision unavailable, using wheel fallback: \(error.localizedDescription)")
            }
        }
    }

    private func stopVisionStream() {
        let old = stream
        stream = nil
        setVisionState(starting: false, running: false)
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

        let now = CFAbsoluteTimeGetCurrent()
        let (anchor, scrolling, allowX, allowY, dragging) = stateLock.withLock {
            (
                anchorRect,
                (now - lastWheelTime) < 0.85,
                (now - lastWheelXTime) < 0.85,
                (now - lastWheelYTime) < 0.85,
                (now - lastDragTime) < 0.5
            )
        }

        guard let oldBuffer = refBuffer, let oldImage = refImage else {
            refBuffer = pixelBuffer
            refImage = currImage
            return
        }

        if !scrolling && !dragging {
            refBuffer = pixelBuffer
            refImage = currImage
            return
        }

        // Find the exact changing region (top-left CSS coords) — excludes static headers, tabs, sidebars, and wallpapers.
        guard let cssBox = Self.activeChangingRect(prev: oldBuffer, curr: pixelBuffer) else {
            // Nothing changed yet (hit wall or sub-pixel slow scroll): keep refBuffer for accumulation.
            return
        }

        // Ensure the changing region actually affects the drawing (ignore scrolls in a separate sidebar or under a fixed header).
        if let a = anchor {
            let directHit = a.intersects(cssBox)
            let screenRect = CGRect(x: 0, y: 0, width: imgExtent.width, height: imgExtent.height)
            let scrolledPastEdge = anchorLockedToMotion || !screenRect.contains(a)
            if directHit {
                anchorLockedToMotion = true
            } else if scrolledPastEdge && !dragging {
                // Drawing already scrolled past the top/bottom/side edge of its scrollable column:
                // keep tracking as long as its orthogonal span still matches this scrollable region.
                let xOverlap = a.maxX > cssBox.minX && a.minX < cssBox.maxX
                let yOverlap = a.maxY > cssBox.minY && a.minY < cssBox.maxY
                let colMatches = (allowY && xOverlap) || (allowX && yOverlap)
                if !colMatches {
                    refBuffer = pixelBuffer
                    refImage = currImage
                    return
                }
            } else {
                // Drawing sits on a static header/sidebar or unrelated pane: do not move it.
                refBuffer = pixelBuffer
                refImage = currImage
                return
            }
        }

        // Convert cssBox (top-left origin) to CIImage bottom-left coords and inset slightly to stay clear of static edges.
        let ciBox = CGRect(
            x: cssBox.minX,
            y: imgExtent.height - cssBox.maxY,
            width: cssBox.width,
            height: cssBox.height
        )
        let insetX: CGFloat = ciBox.width > 200 ? 14 : 0
        let insetY: CGFloat = ciBox.height > 200 ? 14 : 0
        let safeBox = ciBox.insetBy(dx: insetX, dy: insetY)
        let cropW = min(512, safeBox.width)
        let cropH = min(512, safeBox.height)
        guard cropW >= 96, cropH >= 96 else { return }

        let cropRect = CGRect(
            x: floor(safeBox.midX - cropW / 2),
            y: floor(safeBox.midY - cropH / 2),
            width: floor(cropW),
            height: floor(cropH)
        ).intersection(imgExtent)
        guard cropRect.width >= 96, cropRect.height >= 96 else { return }

        let originShift = CGAffineTransform(translationX: -cropRect.origin.x, y: -cropRect.origin.y)
        let prevCrop = oldImage.cropped(to: cropRect).transformed(by: originShift)
        let currCrop = currImage.cropped(to: cropRect).transformed(by: originShift)

        let request = VNTranslationalImageRegistrationRequest(targetedCIImage: currCrop, options: [:])
        let handler = VNImageRequestHandler(ciImage: prevCrop, options: [:])
        guard (try? handler.perform([request])) != nil,
              let obs = request.results?.first as? VNImageTranslationAlignmentObservation
        else {
            refBuffer = pixelBuffer
            refImage = currImage
            return
        }

        let t = obs.alignmentTransform
        var dx = -t.tx
        var dy = t.ty

        if !dragging {
            if !allowX { dx = 0 }
            if !allowY { dy = 0 }
        }

        let maxX = cropRect.width * 0.45
        let maxY = cropRect.height * 0.45
        if abs(dx) > maxX || abs(dy) > maxY {
            refBuffer = pixelBuffer
            refImage = currImage
            return
        }

        if hypot(dx, dy) < 0.75 { return }

        refBuffer = pixelBuffer
        refImage = currImage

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
            self.setVisionState(starting: false, running: false)
        }
    }

    /// Scans `prev` and `curr` on a 12px grid (~0.15ms) and returns the bounding box of the
    /// actively moving region in top-left CSS coordinates, filtering out static headers/sidebars
    /// and isolated single-pixel noise (like blinking cursors or clock ticks).
    private static func activeChangingRect(prev: CVPixelBuffer, curr: CVPixelBuffer) -> CGRect? {
        let w = CVPixelBufferGetWidth(curr)
        let h = CVPixelBufferGetHeight(curr)
        guard w == CVPixelBufferGetWidth(prev), h == CVPixelBufferGetHeight(prev), w > 128, h > 128 else { return nil }

        CVPixelBufferLockBaseAddress(prev, .readOnly)
        CVPixelBufferLockBaseAddress(curr, .readOnly)
        defer {
            CVPixelBufferUnlockBaseAddress(prev, .readOnly)
            CVPixelBufferUnlockBaseAddress(curr, .readOnly)
        }

        guard let pBase = CVPixelBufferGetBaseAddress(prev)?.assumingMemoryBound(to: UInt8.self),
              let cBase = CVPixelBufferGetBaseAddress(curr)?.assumingMemoryBound(to: UInt8.self)
        else { return nil }

        let pStride = CVPixelBufferGetBytesPerRow(prev)
        let cStride = CVPixelBufferGetBytesPerRow(curr)
        let step = 12
        let cols = w / step
        let rows = h / step
        guard cols > 8, rows > 8 else { return nil }

        var rowHits = [Int](repeating: 0, count: rows)
        var colHits = [Int](repeating: 0, count: cols)
        var total = 0

        for r in 0..<rows {
            let y = r * step
            let pRow = pBase + y * pStride
            let cRow = cBase + y * cStride
            for c in 0..<cols {
                let off = c * step * 4
                let diff = abs(Int(pRow[off]) - Int(cRow[off]))
                    + abs(Int(pRow[off + 1]) - Int(cRow[off + 1]))
                    + abs(Int(pRow[off + 2]) - Int(cRow[off + 2]))
                if diff > 18 {
                    rowHits[r] += 1
                    colHits[c] += 1
                    total += 1
                }
            }
        }

        guard total >= 10 else { return nil }

        let rowThresh = max(2, (rowHits.max() ?? 0) / 5)
        let colThresh = max(2, (colHits.max() ?? 0) / 5)

        guard let rMin = rowHits.firstIndex(where: { $0 >= rowThresh }),
              let rMax = rowHits.lastIndex(where: { $0 >= rowThresh }),
              let cMin = colHits.firstIndex(where: { $0 >= colThresh }),
              let cMax = colHits.lastIndex(where: { $0 >= colThresh })
        else { return nil }

        let leftX = CGFloat(cMin * step)
        let rightX = CGFloat(min(w, (cMax + 1) * step))
        let topY = CGFloat(rMin * step)
        let botY = CGFloat(min(h, (rMax + 1) * step))
        let rw = rightX - leftX
        let rh = botY - topY
        guard rw >= 96, rh >= 96 else { return nil }
        return CGRect(x: leftX, y: topY, width: rw, height: rh)
    }
}
