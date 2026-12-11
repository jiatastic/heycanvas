import AppKit
import ScreenCaptureKit
import ServiceManagement
import UniformTypeIdentifiers
import WebKit

final class OverlayWebView: WKWebView {
    var onMagnify: ((NSEvent) -> Bool)?

    override func magnify(with event: NSEvent) {
        if onMagnify?(event) != true { super.magnify(with: event) }
    }
}

final class OverlayPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

final class DisplayOverlay: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    let displayID: CGDirectDisplayID
    let panel: OverlayPanel
    let webView: OverlayWebView
    private weak var coordinator: OverlayController?

    var webReady = false
    private var outbox: [String] = []
    var drawRects: [CGRect] = []
    var holding = false
    var lastContextKey: String?

    init(screen: NSScreen, displayID: CGDirectDisplayID, coordinator: OverlayController) {
        self.displayID = displayID
        self.coordinator = coordinator

        let config = WKWebViewConfiguration()
        let webRoot = Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/web")
        config.setURLSchemeHandler(BundleSchemeHandler(root: webRoot), forURLScheme: "heycanvas-app")
        webView = OverlayWebView(frame: .zero, configuration: config)
        webView.setValue(false, forKey: "drawsBackground")
        webView.underPageBackgroundColor = .clear
        webView.isInspectable = true
        webView.autoresizingMask = [.width, .height]

        panel = OverlayPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = .screenSaver
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.ignoresMouseEvents = true
        panel.acceptsMouseMovedEvents = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.contentView = webView

        super.init()

        config.userContentController.add(self, name: "native")
        webView.onMagnify = { [weak self] event in
            guard let self, self.coordinator?.drawMode == "draw" else { return false }
            let p = event.locationInWindow
            self.send(["type": "draw.magnify", "m": event.magnification, "x": p.x, "y": self.panel.frame.height - p.y])
            return true
        }
        webView.navigationDelegate = self
        webView.uiDelegate = self

        if let dev = ProcessInfo.processInfo.environment["HEYCANVAS_DEV_URL"], let url = URL(string: dev) {
            webView.load(URLRequest(url: url))
        } else {
            webView.load(URLRequest(url: URL(string: "heycanvas-app://app/index.html")!))
        }
        panel.orderFrontRegardless()
    }

    func updateScreen(_ screen: NSScreen) {
        if panel.frame != screen.frame {
            panel.setFrame(screen.frame, display: true)
        }
    }

    func setIgnoresMouse(_ ignores: Bool) {
        if panel.ignoresMouseEvents != ignores {
            panel.ignoresMouseEvents = ignores
        }
    }

    func tearDown() {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "native")
        panel.orderOut(nil)
        panel.close()
    }

    func send(_ message: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: message),
              let json = String(data: data, encoding: .utf8)
        else { return }
        sendRaw(json)
    }

    private func sendRaw(_ json: String) {
        guard webReady else {
            outbox.append(json)
            return
        }
        webView.evaluateJavaScript("window.__native(\(json))") { _, error in
            if let error { NSLog("heycanvas: JS delivery failed: %@", error.localizedDescription) }
        }
    }

    func flushOutbox() {
        let pending = outbox
        outbox.removeAll()
        pending.forEach(sendRaw)
    }

    func captureJPEG(quality: Double = 0.9) async throws -> Data {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first(where: { $0.displayID == displayID }) ?? content.displays.first else {
            throw NSError(domain: "heycanvas", code: 1, userInfo: [NSLocalizedDescriptionKey: "No display found"])
        }
        let screen = panel.screen ?? NSScreen.screens.first(where: { OverlayController.displayID(for: $0) == displayID }) ?? NSScreen.main
        let ours = content.applications.filter { $0.processID == ProcessInfo.processInfo.processIdentifier }
        let filter = SCContentFilter(display: display, excludingApplications: ours, exceptingWindows: [])
        let config = SCStreamConfiguration()
        let scale = screen?.backingScaleFactor ?? 2
        config.width = Int(CGFloat(display.width) * scale)
        config.height = Int(CGFloat(display.height) * scale)
        config.showsCursor = false
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        guard let jpeg = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: quality]) else {
            throw NSError(domain: "heycanvas", code: 2, userInfo: [NSLocalizedDescriptionKey: "Couldn't encode the screenshot"])
        }
        return jpeg
    }

    func capture(reqId: String) async {
        do {
            let jpeg = try await captureJPEG()
            send(["type": "capture.result", "reqId": reqId, "ok": true, "dataUrl": "data:image/jpeg;base64," + jpeg.base64EncodedString()])
        } catch {
            let noPermission = !CGPreflightScreenCaptureAccess()
            send([
                "type": "capture.result", "reqId": reqId, "ok": false, "permission": noPermission,
                "error": noPermission ? "heycanvas needs Screen Recording permission (reopen heycanvas after allowing it)." : "Screenshot failed: \(error.localizedDescription)",
            ])
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any] else { return }
        coordinator?.handleMessage(from: self, body: body)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.navigationType == .linkActivated, let url = action.request.url, url.scheme == "http" || url.scheme == "https" {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
        } else {
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { NSWorkspace.shared.open(url) }
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        NSLog("heycanvas: web content process died on display %u, reloading", displayID)
        webReady = false
        drawRects = []
        holding = false
        setIgnoresMouse(true)
        webView.reload()
    }
}

final class OverlayController: NSObject {
    private var overlays: [CGDirectDisplayID: DisplayOverlay] = [:]
    private var activeDisplayID: CGDirectDisplayID?
    private var previousApp: NSRunningApplication?
    private var pollTimer: Timer?
    private var screenSyncWork: DispatchWorkItem?
    private var contextTickCount = 0
    private var onboardingTickCount = 0
    private var waitOptionRelease = false
    private var optionHoldStart: CFTimeInterval?
    private var lastToolSync: [String: Any]?
    private(set) var onboardingActive = false
    private var onboardingDisplayID: CGDirectDisplayID?
    private var lastOnboardingScreenRecording = false
    private var lastOnboardingLaunchAtLogin = false

    var autoHideOnSwitch: Bool {
        didSet {
            UserDefaults.standard.set(autoHideOnSwitch, forKey: "autoHideOnSwitch")
            if autoHideOnSwitch && drawMode != "off" {
                syncContexts(force: true)
            }
        }
    }

    private(set) var drawMode = "off"
    var drawing: Bool { drawMode != "off" }
    var onDrawModeChange: ((String) -> Void)?

    override init() {
        self.autoHideOnSwitch = (UserDefaults.standard.object(forKey: "autoHideOnSwitch") as? Bool) ?? true
        super.init()
        syncScreens()

        if let app = NSWorkspace.shared.frontmostApplication, app != NSRunningApplication.current { previousApp = app }
        let ws = NSWorkspace.shared.notificationCenter
        ws.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] note in
            guard let self, let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
                  app != NSRunningApplication.current else { return }
            self.previousApp = app
            if self.drawMode != "off" { self.syncContexts() }
        }
        ws.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self, self.drawMode != "off" else { return }
            self.syncContexts()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
                guard let self, self.drawMode != "off" else { return }
                self.syncContexts()
            }
        }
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

    static func displayID(for screen: NSScreen) -> CGDirectDisplayID {
        (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? CGMainDisplayID()
    }

    private static func insets(_ screen: NSScreen) -> [String: CGFloat] {
        let full = screen.frame, visible = screen.visibleFrame
        return [
            "top": max(full.maxY - visible.maxY, screen.safeAreaInsets.top),
            "bottom": visible.minY - full.minY,
            "left": visible.minX - full.minX,
            "right": full.maxX - visible.maxX,
        ]
    }

    private func screen(for displayID: CGDirectDisplayID) -> NSScreen? {
        NSScreen.screens.first(where: { Self.displayID(for: $0) == displayID })
    }

    private func displayID(at point: NSPoint) -> CGDirectDisplayID? {
        if let hit = NSScreen.screens.first(where: { NSMouseInRect(point, $0.frame, false) }) {
            let id = Self.displayID(for: hit)
            if overlays[id] != nil { return id }
        }
        if let main = NSScreen.main {
            let id = Self.displayID(for: main)
            if overlays[id] != nil { return id }
        }
        return overlays.keys.first
    }

    private func syncScreens() {
        var live = Set<CGDirectDisplayID>()
        for screen in NSScreen.screens {
            let id = Self.displayID(for: screen)
            live.insert(id)
            if let existing = overlays[id] {
                existing.updateScreen(screen)
                if drawMode != "off" {
                    existing.send(["type": "display.active", "active": id == activeDisplayID, "insets": Self.insets(screen)])
                }
            } else {
                let overlay = DisplayOverlay(screen: screen, displayID: id, coordinator: self)
                overlays[id] = overlay
                if drawMode != "off" {
                    let isActive = activeDisplayID == nil || id == activeDisplayID
                    if activeDisplayID == nil { activeDisplayID = id }
                    overlay.setIgnoresMouse(drawMode != "draw")
                    overlay.send(["type": "draw", "mode": drawMode, "insets": Self.insets(screen), "active": isActive])
                    if let lastToolSync { overlay.send(lastToolSync) }
                }
            }
        }

        for id in overlays.keys where !live.contains(id) {
            overlays.removeValue(forKey: id)?.tearDown()
        }

        if let current = activeDisplayID, overlays[current] == nil {
            activeDisplayID = displayID(at: NSEvent.mouseLocation)
            if let next = activeDisplayID, drawMode != "off" {
                activateDisplay(next)
            }
        }
        if drawMode != "off" { syncContexts() }
        Log.write("displays synced (\(overlays.count))")
    }

    private static func normalizeWindowTitle(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return "" }
        s = s.replacingOccurrences(of: #"^(?:(?:\(\d+\+?\)|\[\d+\+?\])\s*)+"#, with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: #"^[•●◉*]\s+"#, with: "", options: .regularExpression)
        s = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return s.count > 160 ? String(s.prefix(160)) : s
    }

    private func contextKeysByDisplay() -> [CGDirectDisplayID: String] {
        let displayRects: [(id: CGDirectDisplayID, bounds: CGRect)] = overlays.keys.map { ($0, CGDisplayBounds($0)) }
        var result: [CGDirectDisplayID: String] = [:]
        guard !displayRects.isEmpty else { return result }

        let selfPID = ProcessInfo.processInfo.processIdentifier
        let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
        guard let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] else {
            for d in displayRects { result[d.id] = "desktop" }
            return result
        }

        var policyCache: [pid_t: (regular: Bool, bundle: String)] = [:]

        for win in list {
            if result.count == displayRects.count { break }
            let layer = (win[kCGWindowLayer as String] as? Int) ?? -1
            guard layer == 0 else { continue }
            let alpha = (win[kCGWindowAlpha as String] as? Double) ?? 1.0
            guard alpha > 0.05 else { continue }
            guard let pid = win[kCGWindowOwnerPID as String] as? Int32, pid != selfPID else { continue }

            var bounds = CGRect.zero
            guard let boundsDict = win[kCGWindowBounds as String] as? NSDictionary,
                  CGRectMakeWithDictionaryRepresentation(boundsDict, &bounds),
                  bounds.width >= 120, bounds.height >= 120 else { continue }

            let appInfo: (regular: Bool, bundle: String)
            if let cached = policyCache[pid] {
                appInfo = cached
            } else {
                let app = NSRunningApplication(processIdentifier: pid)
                let fallback = (win[kCGWindowOwnerName as String] as? String) ?? "pid-\(pid)"
                let info = (app?.activationPolicy == .regular, app?.bundleIdentifier ?? fallback)
                policyCache[pid] = info
                appInfo = info
            }
            guard appInfo.regular else { continue }

            var bestID: CGDirectDisplayID?
            var bestArea: CGFloat = 0
            for d in displayRects {
                let inter = bounds.intersection(d.bounds)
                guard !inter.isNull, inter.width >= 80, inter.height >= 80 else { continue }
                let area = inter.width * inter.height
                if area > bestArea {
                    bestArea = area
                    bestID = d.id
                }
            }
            guard let targetID = bestID, result[targetID] == nil else { continue }

            let wid = (win[kCGWindowNumber as String] as? Int) ?? 0
            let title = Self.normalizeWindowTitle((win[kCGWindowName as String] as? String) ?? "")
            result[targetID] = title.isEmpty ? "\(appInfo.bundle):\(wid)" : "\(appInfo.bundle):\(wid):\(title)"
        }

        for d in displayRects where result[d.id] == nil {
            result[d.id] = "desktop"
        }
        return result
    }

    private func syncContexts(force: Bool = false) {
        guard autoHideOnSwitch, drawMode != "off" else { return }
        let keys = contextKeysByDisplay()
        for (id, overlay) in overlays {
            guard let key = keys[id] else { continue }
            if force || overlay.lastContextKey != key {
                overlay.lastContextKey = key
                overlay.send(["type": "context.change", "key": key])
            }
        }
    }

    private func startPolling() {
        stopPolling()
        pollTick()
        let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in self?.pollTick() }
        RunLoop.main.add(timer, forMode: .common)
        pollTimer = timer
    }

    private func stopPolling() {
        pollTimer?.invalidate()
        pollTimer = nil
    }

    private func activateDisplay(_ id: CGDirectDisplayID) {
        guard let next = overlays[id] else { return }
        let prev = activeDisplayID.flatMap { overlays[$0] }
        activeDisplayID = id

        if let prev, prev.displayID != id {
            prev.send(["type": "display.active", "active": false])
        }
        var msg: [String: Any] = ["type": "display.active", "active": true]
        if let scr = screen(for: id) { msg["insets"] = Self.insets(scr) }
        next.send(msg)

        if drawMode == "draw" {
            next.panel.orderFrontRegardless()
            next.panel.makeKey()
            next.panel.makeFirstResponder(next.webView)
        }
    }

    private func pollTick() {
        let mouse = NSEvent.mouseLocation
        let buttons = NSEvent.pressedMouseButtons != 0

        if drawMode == "draw" {
            if !buttons, overlays.count > 1, let hovered = displayID(at: mouse), hovered != activeDisplayID {
                activateDisplay(hovered)
            }
            tickOnboardingStatus()
            return
        }

        if drawMode == "off" {
            guard onboardingActive else { return }
            tickOnboardingStatus()
            for overlay in overlays.values {
                let frame = overlay.panel.frame
                let p = CGPoint(x: mouse.x - frame.minX, y: frame.maxY - mouse.y)
                let inside = overlay.drawRects.contains { $0.insetBy(dx: -2, dy: -2).contains(p) }
                overlay.setIgnoresMouse(!inside)
            }
            return
        }

        guard drawMode == "pass" else { return }
        tickOnboardingStatus()

        contextTickCount += 1
        if contextTickCount >= 12 {
            contextTickCount = 0
            if !buttons && !overlays.values.contains(where: { $0.holding }) {
                syncContexts()
            }
        }

        let flags = NSEvent.modifierFlags.intersection([.option, .command, .control])
        let hoveredID = displayID(at: mouse)
        let now = CFAbsoluteTimeGetCurrent()

        if waitOptionRelease {
            optionHoldStart = nil
            if !flags.contains(.option) { waitOptionRelease = false }
        } else if let held = overlays.values.first(where: { $0.holding }) {
            optionHoldStart = nil
            let keep = (flags == .option) || buttons
            if !keep {
                held.holding = false
                held.send(["type": "draw.hold", "on": false])
            }
        } else if flags == .option && !buttons {
            if let started = optionHoldStart {
                if now - started >= 0.095, let hoveredID, let target = overlays[hoveredID] {
                    optionHoldStart = nil
                    target.holding = true
                    target.send(["type": "draw.hold", "on": true])
                }
            } else {
                optionHoldStart = now
            }
        } else {
            optionHoldStart = nil
        }

        for overlay in overlays.values {
            if overlay.holding {
                overlay.setIgnoresMouse(false)
                continue
            }
            let frame = overlay.panel.frame
            let p = CGPoint(x: mouse.x - frame.minX, y: frame.maxY - mouse.y)
            let inside = overlay.drawRects.contains { $0.insetBy(dx: -2, dy: -2).contains(p) }
            overlay.setIgnoresMouse(!inside)
        }
    }

    func setDrawMode(_ m: String) {
        let mode = ["draw", "pass"].contains(m) ? m : "off"
        guard mode != drawMode else { return }
        drawMode = mode
        optionHoldStart = nil

        if mode == "draw" {
            activeDisplayID = displayID(at: NSEvent.mouseLocation)
        }

        let anyKey = overlays.values.contains { $0.panel.isKeyWindow }

        switch mode {
        case "draw":
            for (id, overlay) in overlays {
                overlay.holding = false
                overlay.panel.orderFrontRegardless()
                overlay.setIgnoresMouse(false)
                var msg: [String: Any] = ["type": "draw", "mode": "draw", "active": id == activeDisplayID]
                if let scr = screen(for: id) { msg["insets"] = Self.insets(scr) }
                overlay.send(msg)
            }
            syncContexts()
            if let activeID = activeDisplayID, let active = overlays[activeID] {
                active.panel.makeKey()
                active.panel.makeFirstResponder(active.webView)
            }
            startPolling()
        case "pass":
            contextTickCount = 0
            waitOptionRelease = NSEvent.modifierFlags.contains(.option)
            for (id, overlay) in overlays {
                overlay.holding = false
                var msg: [String: Any] = ["type": "draw", "mode": "pass", "active": id == activeDisplayID]
                if let scr = screen(for: id) { msg["insets"] = Self.insets(scr) }
                overlay.send(msg)
            }
            syncContexts()
            if anyKey { previousApp?.activate() }
            startPolling()
        default:
            if !onboardingActive { stopPolling() }
            for overlay in overlays.values {
                overlay.holding = false
                overlay.lastContextKey = nil
                if !onboardingActive {
                    overlay.drawRects = []
                    overlay.setIgnoresMouse(true)
                }
                overlay.send(["type": "draw", "mode": "off", "active": false])
            }
            if anyKey { previousApp?.activate() }
        }
        Log.write("draw \(mode) (displays: \(overlays.count))")
        onDrawModeChange?(mode)
    }

    func toggleDrawKey() {
        setDrawMode(drawMode == "draw" ? "pass" : "draw")
    }

    private var statusItemMidX: (() -> CGFloat?)?

    func setStatusItemLocator(_ locator: @escaping () -> CGFloat?) {
        statusItemMidX = locator
    }

    func startOnboarding() {
        if drawMode != "off" { setDrawMode("off") }
        guard let targetID = displayID(at: NSEvent.mouseLocation), let target = overlays[targetID] else { return }
        onboardingActive = true
        onboardingDisplayID = targetID
        onboardingTickCount = 0
        lastOnboardingScreenRecording = CGPreflightScreenCaptureAccess()
        lastOnboardingLaunchAtLogin = SMAppService.mainApp.status == .enabled
        target.panel.orderFrontRegardless()
        var msg: [String: Any] = [
            "type": "onboarding.show",
            "screenRecording": lastOnboardingScreenRecording,
            "launchAtLogin": lastOnboardingLaunchAtLogin,
        ]
        if let scr = screen(for: targetID) {
            msg["insets"] = Self.insets(scr)
            if let globalX = statusItemMidX?(), globalX >= scr.frame.minX && globalX <= scr.frame.maxX {
                msg["menuX"] = globalX - scr.frame.minX
            }
        }
        target.send(msg)
        startPolling()
        Log.write("onboarding started on display \(targetID)")
    }

    private func sendOnboardingStatus(force: Bool = false) {
        guard onboardingActive, let id = onboardingDisplayID, let target = overlays[id] else { return }
        let sr = CGPreflightScreenCaptureAccess()
        let login = SMAppService.mainApp.status == .enabled
        if !force && sr == lastOnboardingScreenRecording && login == lastOnboardingLaunchAtLogin { return }
        lastOnboardingScreenRecording = sr
        lastOnboardingLaunchAtLogin = login
        target.send(["type": "onboarding.status", "screenRecording": sr, "launchAtLogin": login])
    }

    private func tickOnboardingStatus() {
        guard onboardingActive else { return }
        onboardingTickCount += 1
        if onboardingTickCount >= 45 {
            onboardingTickCount = 0
            sendOnboardingStatus()
        }
    }

    private func finishOnboarding() {
        onboardingActive = false
        onboardingDisplayID = nil
        UserDefaults.standard.set(true, forKey: "completedOnboarding")
        if drawMode == "off" {
            stopPolling()
            for overlay in overlays.values {
                overlay.drawRects = []
                overlay.setIgnoresMouse(true)
            }
        }
        Log.write("onboarding completed")
    }

    static func readPasteboard() -> [String: Any] {
        let pb = NSPasteboard.general
        let fileOptions: [NSPasteboard.ReadingOptionKey: Any] = [
            .urlReadingFileURLsOnly: true, .urlReadingContentsConformToTypes: [UTType.image.identifier],
        ]
        if let url = (pb.readObjects(forClasses: [NSURL.self], options: fileOptions) as? [URL])?.first,
           let data = try? Data(contentsOf: url), let image = dataURL(data, type: UTType(filenameExtension: url.pathExtension)) {
            return ["image": image]
        }
        if let text = pb.string(forType: .string) { return ["text": text] }
        if let data = pb.data(forType: .png), let image = dataURL(data, type: .png) { return ["image": image] }
        if let data = pb.data(forType: .tiff), let image = dataURL(data, type: .tiff) { return ["image": image] }
        return [:]
    }

    private static func dataURL(_ data: Data, type: UTType?) -> String? {
        for (t, mime) in [(UTType.png, "image/png"), (.jpeg, "image/jpeg"), (.gif, "image/gif")] where type?.conforms(to: t) == true {
            return "data:\(mime);base64," + data.base64EncodedString()
        }
        guard let image = NSImage(data: data), let tiff = image.tiffRepresentation,
              let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else { return nil }
        return "data:image/png;base64," + png.base64EncodedString()
    }

    static let boardURL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("heycanvas/board.json")
    private static let boardQueue = DispatchQueue(label: "heycanvas.board")

    private static func decodeDataURL(_ s: String) -> Data? {
        guard s.hasPrefix("data:image/"), let comma = s.firstIndex(of: ",") else { return nil }
        return Data(base64Encoded: String(s[s.index(after: comma)...]))
    }

    private static func savePicture(name: String, dataUrl: String) -> [String: Any] {
        guard let data = decodeDataURL(dataUrl) else { return ["ok": false, "error": "That picture couldn't be read"] }
        let safe = name.replacingOccurrences(of: #"[/:\\\n\r\t]"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces).prefix(100)
        let base = String(safe.isEmpty ? "heycanvas.png" : safe).replacingOccurrences(of: ".png", with: "")
        let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Pictures/heycanvas")
        var url = dir.appendingPathComponent(base + ".png")
        var n = 2
        while FileManager.default.fileExists(atPath: url.path) {
            url = dir.appendingPathComponent("\(base) \(n).png")
            n += 1
        }
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try data.write(to: url)
            Log.write("exported a picture (\(data.count / 1024) KB)")
            return ["ok": true, "path": url.path]
        } catch {
            return ["ok": false, "error": "Couldn't save the picture: \(error.localizedDescription)"]
        }
    }

    static func openSettings(_ pane: String) {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)") {
            NSWorkspace.shared.open(url)
        }
    }

    private static func rects(_ body: [String: Any]) -> [CGRect] {
        (body["rects"] as? [[String: Any]] ?? []).compactMap { r -> CGRect? in
            guard let x = r["x"] as? Double, let y = r["y"] as? Double, let w = r["w"] as? Double, let h = r["h"] as? Double else { return nil }
            return CGRect(x: x, y: y, width: w, height: h)
        }
    }

    func handleMessage(from sender: DisplayOverlay, body: [String: Any]) {
        guard let type = body["type"] as? String else { return }
        switch type {
        case "ready":
            sender.webReady = true
            Log.write("web UI ready on display \(sender.displayID) (\(sender.webView.url?.scheme ?? "?"))")
            sender.flushOutbox()
            if drawMode != "off" {
                var msg: [String: Any] = ["type": "draw", "mode": drawMode, "active": sender.displayID == activeDisplayID]
                if let scr = screen(for: sender.displayID) { msg["insets"] = Self.insets(scr) }
                sender.send(msg)
                if let key = sender.lastContextKey {
                    sender.send(["type": "context.change", "key": key])
                }
            }
            if let lastToolSync { sender.send(lastToolSync) }
        case "draw":
            setDrawMode(body["mode"] as? String ?? "off")
        case "draw.rects":
            sender.drawRects = Self.rects(body)
        case "onboarding.done":
            finishOnboarding()
        case "onboarding.requestScreenRecording":
            CGRequestScreenCaptureAccess()
            Self.openSettings("Privacy_ScreenCapture")
            sendOnboardingStatus(force: true)
        case "onboarding.toggleLaunchAtLogin":
            do {
                if SMAppService.mainApp.status == .enabled {
                    try SMAppService.mainApp.unregister()
                } else {
                    try SMAppService.mainApp.register()
                }
            } catch {
                Log.write("launch at login toggle failed: \(error.localizedDescription)")
            }
            sendOnboardingStatus(force: true)
        case "tool.sync":
            var msg: [String: Any] = ["type": "tool.sync"]
            if let tool = body["tool"] as? String { msg["tool"] = tool }
            if let color = body["color"] as? String { msg["color"] = color }
            if let weight = body["weight"] as? Int { msg["weight"] = weight }
            else if let weight = body["weight"] as? Double { msg["weight"] = Int(weight) }
            lastToolSync = msg
            for (id, overlay) in overlays where id != sender.displayID {
                overlay.send(msg)
            }
        case "pasteboard.read":
            guard let reqId = body["reqId"] as? String else { return }
            var result = Self.readPasteboard()
            result["type"] = "pasteboard.result"
            result["reqId"] = reqId
            sender.send(result)
        case "pasteboard.write":
            let pb = NSPasteboard.general
            if let image = body["image"] as? String, let data = Self.decodeDataURL(image) {
                pb.clearContents()
                pb.setData(data, forType: .png)
            } else if let text = body["text"] as? String {
                pb.clearContents()
                pb.setString(text, forType: .string)
            }
        case "board.save":
            guard let json = body["json"] as? String else { return }
            Self.boardQueue.async {
                do {
                    try FileManager.default.createDirectory(at: Self.boardURL.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try json.write(to: Self.boardURL, atomically: true, encoding: .utf8)
                } catch { Log.write("board save failed: \(error.localizedDescription)") }
            }
            for (id, overlay) in overlays where id != sender.displayID {
                overlay.send(["type": "board.data", "json": json])
            }
        case "board.load":
            Self.boardQueue.async {
                let json = (try? String(contentsOf: Self.boardURL, encoding: .utf8)) ?? ""
                DispatchQueue.main.async { sender.send(["type": "board.data", "json": json]) }
            }
        case "file.save":
            guard let reqId = body["reqId"] as? String else { return }
            sender.send(Self.savePicture(name: body["name"] as? String ?? "", dataUrl: body["dataUrl"] as? String ?? "").merging(["type": "file.saved", "reqId": reqId]) { $1 })
        case "capture":
            guard let reqId = body["reqId"] as? String else { return }
            Task { @MainActor in await sender.capture(reqId: reqId) }
        case "openPermissionSettings":
            Self.openSettings("Privacy_ScreenCapture")
        case "log":
            Log.write("web[\(sender.displayID)]: \(String(describing: body["message"] ?? ""))")
        default:
            break
        }
    }
}
