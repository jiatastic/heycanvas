import AppKit
import ScreenCaptureKit
import WebKit

/// Borderless, transparent, above everything (including full-screen apps), and able to take
/// keyboard focus without activating our app — so the app you were in stays "frontmost".
final class OverlayPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

/// An always-present, normally click-through overlay hosting the shared web UI.
/// The web UI decides where it wants the mouse (nowhere / everywhere / just the panel);
/// this class only enforces that, relays to the core, takes screenshots and hands focus around.
final class OverlayController: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    private let core: CoreProcess
    private let panel: OverlayPanel
    private let webView: WKWebView
    private var webReady = false
    private var outbox: [String] = []

    /// The app the learner is working in (never us); gets the keyboard back after they type into the panel.
    private var previousApp: NSRunningApplication?
    private var hitRects: [CGRect] = []
    private var hitTimer: Timer?
    /// AppDelegate wires this to the click watcher (only active while a step waits, or while recording).
    var onWatchUser: ((Bool) -> Void)?

    // MARK: - Recording a tutorial (the author does it once; each action becomes a step with a screenshot)

    private(set) var recording = false
    var onRecordingChanged: ((Bool) -> Void)?
    /// Grabbed the moment the mouse went down, for the click being reported.
    private var pressShot: Task<Data?, Never>?
    private var pressElement: [String: Any]?
    /// Events go to the web UI in the order they happened, even though screenshots take a moment.
    private var recordChain: Task<Void, Never>?

    func startRecording() {
        guard !recording else { return }
        recording = true
        var m = prepareScreen()
        m["type"] = "record.state"
        m["on"] = true
        send(m)
        onWatchUser?(true)
        onRecordingChanged?(true)
        Log.write("recording: started")
    }

    /// Stopped from the menu (notify the web UI) or from the web UI's own button (it knows).
    func stopRecording(notifyWeb: Bool) {
        guard recording else { return }
        recording = false
        onWatchUser?(false)
        onRecordingChanged?(false)
        pressShot = nil
        pressElement = nil
        if notifyWeb {
            let prev = recordChain
            Task { @MainActor in
                await prev?.value // every step recorded so far arrives first
                self.send(["type": "record.state", "on": false])
            }
        }
        Log.write("recording: stopped")
    }

    func pressed(at p: CGPoint) {
        guard recording else { return }
        pressElement = AXProbe.element(at: p)
        pressShot = Task { @MainActor in try? await self.captureJPEG(maxWidth: 2200, quality: 0.82) }
    }

    /// Global top-left rect → overlay CSS px.
    private func local(_ f: Any?) -> [String: Double]? {
        guard let f = f as? [String: Any], let x = f["x"] as? CGFloat, let y = f["y"] as? CGFloat, let w = f["w"] as? CGFloat, let h = f["h"] as? CGFloat else { return nil }
        let frame = panel.frame
        let primaryHeight = NSScreen.screens.first?.frame.height ?? frame.height
        return ["x": x - frame.minX, "y": y - (primaryHeight - frame.maxY), "w": w, "h": h]
    }

    private func withLocalFrame(_ el: [String: Any]?) -> [String: Any]? {
        guard var el else { return nil }
        el["frame"] = local(el["frame"])
        return el
    }

    private func record(_ e: UserEvent) {
        let frame = panel.frame
        let primaryHeight = NSScreen.screens.first?.frame.height ?? frame.height
        let pt = { (p: CGPoint) -> [String: Double] in ["x": p.x - frame.minX, "y": p.y - (primaryHeight - frame.maxY)] }
        let ctx = frontmostContext()
        var ev: [String: Any] = ["type": "record.event", "app": ctx["app"] ?? "", "window": ctx["windowTitle"] ?? ""]
        var shot: Task<Data?, Never>? = nil
        switch e {
        case let .click(p, count):
            ev["kind"] = "click"
            ev["count"] = count
            ev["at"] = pt(p)
            ev["element"] = withLocalFrame(pressElement)
            shot = pressShot
        case let .rightClick(p):
            ev["kind"] = "rightclick"
            ev["at"] = pt(p)
            ev["element"] = withLocalFrame(pressElement)
            shot = pressShot
        case let .drag(from, to):
            ev["kind"] = "drag"
            ev["at"] = pt(from)
            ev["to"] = pt(to)
            ev["element"] = withLocalFrame(pressElement)
            ev["toElement"] = withLocalFrame(AXProbe.element(at: to))
            shot = pressShot
        case .typed:
            // What's in the field now (never a password field's contents), and how it looks.
            ev["kind"] = "typed"
            ev["element"] = withLocalFrame(AXProbe.focused())
            shot = Task { @MainActor in try? await self.captureJPEG(maxWidth: 2200, quality: 0.82) }
        case .submit:
            ev["kind"] = "submit"
        case let .keys(k):
            ev["kind"] = "keys"
            ev["keys"] = k
            shot = Task { @MainActor in
                try? await Task.sleep(nanoseconds: 350_000_000) // what the shortcut did
                return try? await self.captureJPEG(maxWidth: 2200, quality: 0.82)
            }
        case .scrolled:
            return
        }
        let prev = recordChain
        recordChain = Task { @MainActor in
            await prev?.value
            if let data = await shot?.value {
                ev["shot"] = "data:image/jpeg;base64," + data.base64EncodedString()
            }
            self.send(ev)
        }
    }

    /// Save a recorded tutorial: ~/Documents/heycanvas 教程/<name>/ with tutorial.md and its images. Shown in Finder.
    private func saveRecording(folder: String, files: [[String: Any]]) {
        let safe = folder.replacingOccurrences(of: #"[/:\\\n\r\t]"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces).prefix(60)
        let base = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Documents/heycanvas 教程")
        var dir = base.appendingPathComponent(safe.isEmpty ? "新教程" : String(safe))
        var n = 2
        while FileManager.default.fileExists(atPath: dir.path) {
            dir = base.appendingPathComponent("\(safe.isEmpty ? "新教程" : String(safe)) \(n)")
            n += 1
        }
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            for f in files {
                guard let name = f["name"] as? String, name.range(of: #"^[A-Za-z0-9._-]{1,60}$"#, options: .regularExpression) != nil else { continue }
                let url = dir.appendingPathComponent(name)
                if let text = f["text"] as? String {
                    try text.write(to: url, atomically: true, encoding: .utf8)
                } else if let dataUrl = f["dataUrl"] as? String, let comma = dataUrl.firstIndex(of: ","),
                          let data = Data(base64Encoded: String(dataUrl[dataUrl.index(after: comma)...])) {
                    try data.write(to: url)
                }
            }
            NSWorkspace.shared.activateFileViewerSelecting([dir.appendingPathComponent("tutorial.md")])
            send(["type": "record.saved", "ok": true, "path": dir.path])
            Log.write("recording: saved \(files.count) files")
        } catch {
            send(["type": "record.saved", "ok": false, "error": error.localizedDescription])
        }
    }

    /// The learner did something while a step waits: report it, points in overlay CSS px.
    func user(_ e: UserEvent) {
        if recording { return record(e) }
        let frame = panel.frame
        let primaryHeight = NSScreen.screens.first?.frame.height ?? frame.height
        let local = { (p: CGPoint) -> [String: Any] in ["x": p.x - frame.minX, "y": p.y - (primaryHeight - frame.maxY)] }
        let at = { (type: String, p: CGPoint, extra: [String: Any]) -> [String: Any] in
            local(p).merging(extra) { a, _ in a }.merging(["type": type]) { _, b in b }
        }
        switch e {
        case let .click(p, count):
            send(at("user.click", p, ["count": count]))
        case let .rightClick(p):
            send(at("user.rightclick", p, [:]))
        case let .drag(from, to):
            send(["type": "user.drag", "from": local(from), "to": local(to)])
        case .submit:
            send(["type": "user.return"])
        case let .keys(k):
            send(["type": "user.keys", "keys": k])
        case let .typed(n):
            send(["type": "user.typed", "count": n])
        case .scrolled:
            send(["type": "user.scroll"])
        }
    }

    init(core: CoreProcess) {
        self.core = core

        let config = WKWebViewConfiguration()
        let webRoot = Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/web")
        config.setURLSchemeHandler(BundleSchemeHandler(root: webRoot), forURLScheme: "canvas")
        webView = WKWebView(frame: .zero, configuration: config)
        webView.setValue(false, forKey: "drawsBackground")
        webView.underPageBackgroundColor = .clear
        webView.isInspectable = true  // Safari > Develop > [this Mac] > heycanvas
        webView.autoresizingMask = [.width, .height]

        let frame = NSScreen.main?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        panel = OverlayPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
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
        webView.navigationDelegate = self
        webView.uiDelegate = self

        // CANVAS_DEV_URL=http://localhost:5173 to iterate on the UI with Vite hot reload.
        if let dev = ProcessInfo.processInfo.environment["CANVAS_DEV_URL"], let url = URL(string: dev) {
            webView.load(URLRequest(url: url))
        } else {
            webView.load(URLRequest(url: URL(string: "canvas://app/index.html")!))
        }
        panel.orderFrontRegardless()  // invisible and click-through until a lesson opens

        // Keep track of the app the learner is in, so find_ui reads the right one and typing goes back to it.
        if let app = NSWorkspace.shared.frontmostApplication, app != NSRunningApplication.current { previousApp = app }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] note in
            guard let self, let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
                  app != NSRunningApplication.current else { return }
            self.previousApp = app
            self.send(["type": "context", "context": self.frontmostContext()])
        }
    }

    // MARK: - Lessons

    /// Show a tutorial on the screen the learner is looking at (the one under the mouse).
    func openLesson(_ lesson: LessonLoader.Loaded) {
        var message = prepareScreen()
        message["type"] = "lesson.open"
        message["source"] = lesson.source
        message["text"] = lesson.text
        message["trusted"] = lesson.trusted
        send(message)
        CuaHost.shared.prewarm()  // ready by the time the tutor first reads the screen
    }

    /// Move the overlay to the screen under the mouse and gather what the web UI needs.
    private func prepareScreen() -> [String: Any] {
        let context = frontmostContext()
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main!
        if panel.frame != screen.frame { panel.setFrame(screen.frame, display: true) }
        panel.orderFrontRegardless()
        let primaryHeight = NSScreen.screens.first?.frame.height ?? screen.frame.height
        return [
            "context": context,
            // Top-left of this display in global top-left coordinates (what Cua's element frames use).
            "origin": ["x": screen.frame.minX, "y": primaryHeight - screen.frame.maxY],
            "insets": Self.insets(screen),
            "cursor": ["x": mouse.x - screen.frame.minX, "y": screen.frame.maxY - mouse.y],
        ]
    }

    /// Areas covered by the menu bar / notch and the Dock, so the web UI can avoid them.
    private static func insets(_ screen: NSScreen) -> [String: CGFloat] {
        let full = screen.frame, visible = screen.visibleFrame
        return [
            "top": max(full.maxY - visible.maxY, screen.safeAreaInsets.top),
            "bottom": visible.minY - full.minY,
            "left": visible.minX - full.minX,
            "right": full.maxX - visible.maxX,
        ]
    }

    // MARK: - Mouse pass-through

    /// none: every click goes to the apps underneath. all: the overlay takes the mouse.
    /// rects: only those areas (CSS px, top-left origin) take the mouse; polled since AppKit
    /// has no per-region ignoresMouseEvents.
    private func setInteractive(mode: String, rects: [CGRect]) {
        hitTimer?.invalidate()
        hitTimer = nil
        switch mode {
        case "all":
            panel.ignoresMouseEvents = false
        case "rects":
            hitRects = rects
            updateHitTest()
            let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in self?.updateHitTest() }
            RunLoop.main.add(timer, forMode: .common)
            hitTimer = timer
        default:
            panel.ignoresMouseEvents = true
        }
    }

    private func updateHitTest() {
        let mouse = NSEvent.mouseLocation
        let frame = panel.frame
        let p = CGPoint(x: mouse.x - frame.minX, y: frame.maxY - mouse.y)
        let inside = hitRects.contains { $0.insetBy(dx: -2, dy: -2).contains(p) }
        if panel.ignoresMouseEvents == inside { panel.ignoresMouseEvents = !inside }
    }

    // MARK: - Keyboard

    private func setFocus(_ on: Bool) {
        if on {
            panel.makeKey()
            panel.makeFirstResponder(webView)
            send(["type": "focus.ok"])
        } else if panel.isKeyWindow {
            previousApp?.activate()
        }
    }

    // MARK: - Context

    private func frontmostContext() -> [String: Any] {
        let front = NSWorkspace.shared.frontmostApplication
        guard let app = front == NSRunningApplication.current ? previousApp : front, !app.isTerminated else { return [:] }
        var ctx: [String: Any] = ["app": app.localizedName ?? "", "pid": Int(app.processIdentifier), "cua": CuaHost.shared.available]
        if let id = app.bundleIdentifier { ctx["bundleId"] = id }
        // Window titles are only visible with Screen Recording permission.
        if let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
           let window = windows.first(where: {
               ($0[kCGWindowOwnerPID as String] as? Int32) == app.processIdentifier && ($0[kCGWindowLayer as String] as? Int) == 0
           }),
           let title = window[kCGWindowName as String] as? String, !title.isEmpty {
            ctx["windowTitle"] = title
        }
        return ctx
    }

    // MARK: - Screenshot

    /// This display as a JPEG, without our overlay. maxWidth caps the pixel width (recordings don't need 5K).
    private func captureJPEG(maxWidth: CGFloat? = nil, quality: Double = 0.9) async throws -> Data {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let screen = panel.screen ?? NSScreen.main!
        let displayID = (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
        guard let display = content.displays.first(where: { $0.displayID == displayID }) ?? content.displays.first else {
            throw NSError(domain: "Canvas", code: 1, userInfo: [NSLocalizedDescriptionKey: "找不到显示器"])
        }
        let ours = content.applications.filter { $0.processID == ProcessInfo.processInfo.processIdentifier }
        let filter = SCContentFilter(display: display, excludingApplications: ours, exceptingWindows: [])
        let config = SCStreamConfiguration()
        var scale = screen.backingScaleFactor
        if let maxWidth { scale = min(scale, maxWidth / CGFloat(display.width)) }
        config.width = Int(CGFloat(display.width) * scale)
        config.height = Int(CGFloat(display.height) * scale)
        config.showsCursor = false
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        guard let jpeg = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: quality]) else {
            throw NSError(domain: "Canvas", code: 2, userInfo: [NSLocalizedDescriptionKey: "截图编码失败"])
        }
        return jpeg
    }

    private func capture(reqId: String) async {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            let screen = panel.screen ?? NSScreen.main!
            let displayID = (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
            guard let display = content.displays.first(where: { $0.displayID == displayID }) ?? content.displays.first else {
                throw NSError(domain: "Canvas", code: 1, userInfo: [NSLocalizedDescriptionKey: "找不到显示器"])
            }
            // Leave our own overlay (panel, drawings) out: the tutor sees the learner's screen as it is.
            let ours = content.applications.filter { $0.processID == ProcessInfo.processInfo.processIdentifier }
            let filter = SCContentFilter(display: display, excludingApplications: ours, exceptingWindows: [])

            let config = SCStreamConfiguration()
            let scale = screen.backingScaleFactor
            config.width = Int(CGFloat(display.width) * scale)
            config.height = Int(CGFloat(display.height) * scale)
            config.showsCursor = false

            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
            guard let jpeg = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: 0.9]) else {
                throw NSError(domain: "Canvas", code: 2, userInfo: [NSLocalizedDescriptionKey: "截图编码失败"])
            }
            // Which app/window this screenshot shows (tab titles included): actions are refused later if it changed.
            send(["type": "context", "context": frontmostContext()])
            send(["type": "capture.result", "reqId": reqId, "ok": true, "dataUrl": "data:image/jpeg;base64," + jpeg.base64EncodedString()])
        } catch {
            let noPermission = !CGPreflightScreenCaptureAccess()
            send([
                "type": "capture.result", "reqId": reqId, "ok": false, "permission": noPermission,
                "error": noPermission ? "需要屏幕录制权限（授权后重启 heycanvas）。" : "截图失败：\(error.localizedDescription)",
            ])
        }
    }

    // MARK: - Scroll (the agent's hand)

    /// Scroll whatever is under (x, y) (CSS px in the overlay) by dy px, in small steps like a trackpad.
    /// Posting events needs Accessibility. The cursor hops there and back so the right window gets it.
    private func scroll(reqId: String, x: Double, y: Double, dy: Double) {
        guard AXIsProcessTrusted() else {
            AppDelegate.askForAccessibility(force: true)
            send(["type": "scroll.result", "reqId": reqId, "ok": false, "error": "需要「辅助功能」权限才能滚动（授权后重启 heycanvas）。"])
            return
        }
        let frame = panel.frame
        let primaryHeight = NSScreen.screens.first?.frame.height ?? frame.height
        let target = CGPoint(x: frame.minX + x, y: primaryHeight - frame.maxY + y)
        let original = CGEvent(source: nil)?.location ?? target

        CGWarpMouseCursorPosition(target)
        var remaining = -dy  // wheel: positive = content moves down (scroll up)
        let steps = max(1, Int((abs(dy) / 90).rounded(.up)))
        let per = remaining / Double(steps)
        for i in 0..<steps {
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(14 * i)) {
                let amount = i == steps - 1 ? remaining : per
                remaining -= amount
                let ev = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(amount.rounded()), wheel2: 0, wheel3: 0)
                ev?.location = target
                ev?.post(tap: .cghidEventTap)
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(14 * steps + 30)) { [weak self] in
            CGWarpMouseCursorPosition(original)
            self?.send(["type": "scroll.result", "reqId": reqId, "ok": true])
        }
    }

    // MARK: - Click / type (the agent's hand; the web UI got the user's approval first)

    private func globalPoint(_ x: Double, _ y: Double) -> CGPoint {
        let frame = panel.frame
        let primaryHeight = NSScreen.screens.first?.frame.height ?? frame.height
        return CGPoint(x: frame.minX + x, y: primaryHeight - frame.maxY + y)
    }

    private func click(reqId: String, x: Double, y: Double) {
        guard AXIsProcessTrusted() else {
            AppDelegate.askForAccessibility(force: true)
            send(["type": "click.result", "reqId": reqId, "ok": false, "error": "需要「辅助功能」权限才能点击（授权后重启 heycanvas）。"])
            return
        }
        let target = globalPoint(x, y)
        // Let the click fall through to the app underneath, whatever the overlay is showing.
        let wasIgnoring = panel.ignoresMouseEvents
        panel.ignoresMouseEvents = true
        hitTimer?.invalidate()
        let src = CGEventSource(stateID: .hidSystemState)
        CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: target, mouseButton: .left)?.post(tap: .cghidEventTap)
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(40)) {
            CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: target, mouseButton: .left)?.post(tap: .cghidEventTap)
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(50)) { [weak self] in
                CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: target, mouseButton: .left)?.post(tap: .cghidEventTap)
                Log.write("agent click at \(Int(target.x)),\(Int(target.y))")
                guard let self else { return }
                self.panel.ignoresMouseEvents = wasIgnoring
                if !self.hitRects.isEmpty { self.setInteractive(mode: "rects", rects: self.hitRects) }
                self.send(["type": "click.result", "reqId": reqId, "ok": true])
            }
        }
    }

    private func typeText(reqId: String, text: String, submit: Bool) {
        guard AXIsProcessTrusted() else {
            AppDelegate.askForAccessibility(force: true)
            send(["type": "type.result", "reqId": reqId, "ok": false, "error": "需要「辅助功能」权限才能输入（授权后重启 heycanvas）。"])
            return
        }
        // Keystrokes must reach the app the user is in, not our overlay.
        if panel.isKeyWindow { previousApp?.activate() }
        let src = CGEventSource(stateID: .hidSystemState)
        let chars = Array(text.utf16)
        var i = 0
        func postChunk() {
            guard i < chars.count else {
                if submit {
                    CGEvent(keyboardEventSource: src, virtualKey: 36, keyDown: true)?.post(tap: .cghidEventTap)
                    CGEvent(keyboardEventSource: src, virtualKey: 36, keyDown: false)?.post(tap: .cghidEventTap)
                }
                Log.write("agent typed \(chars.count) chars\(submit ? " + return" : "")")
                send(["type": "type.result", "reqId": reqId, "ok": true])
                return
            }
            let chunk = Array(chars[i..<min(i + 16, chars.count)])
            i += chunk.count
            for down in [true, false] {
                let ev = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: down)
                chunk.withUnsafeBufferPointer { ev?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: $0.baseAddress) }
                ev?.post(tap: .cghidEventTap)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(25)) { postChunk() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(120)) { postChunk() }
    }

    // MARK: - Open a web page (the tutorial's start page; or a step, after the learner approved)

    private func openURL(reqId: String, url: String) {
        guard let u = URL(string: url), u.scheme == "https" || u.scheme == "http" else {
            send(["type": "open.result", "reqId": reqId, "ok": false, "error": "只能打开 http(s) 网址"])
            return
        }
        NSWorkspace.shared.open(u)
        send(["type": "open.result", "reqId": reqId, "ok": true])
    }

    // MARK: - Cua Driver (embedded: accessibility-tree eyes and background hands)

    private func runCua(reqId: String, tool: String, args: Any) {
        let json = (try? JSONSerialization.data(withJSONObject: args)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        CuaHost.shared.call(tool, json: json) { [weak self] ok, text in
            self?.send(["type": "cua.result", "reqId": reqId, "ok": ok, "text": text])
        }
    }

    static func openSettings(_ pane: String) {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)") {
            NSWorkspace.shared.open(url)
        }
    }

    // MARK: - Messaging

    /// A JSON line from the core, wrapped and passed to the web UI untouched.
    func forwardFromCore(_ line: String) {
        guard line.hasPrefix("{") else {
            NSLog("[core stdout] %@", line)
            return
        }
        // What the tutor does, for debugging a lesson (tool names and arguments, errors; not its words or screenshots).
        if line.contains("\"type\":\"tool.call\"") || line.contains("\"type\":\"error\"") || line.contains("\"type\":\"turn.done\"") {
            Log.write("core: " + String(line.prefix(300)))
        }
        sendRaw("{\"type\":\"core\",\"payload\":\(line)}")
    }

    private func send(_ message: [String: Any]) {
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
            if let error { NSLog("Canvas: JS delivery failed: %@", error.localizedDescription) }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "ready":
            webReady = true
            let pending = outbox
            outbox.removeAll()
            pending.forEach(sendRaw)
        case "interactive":
            let rects = (body["rects"] as? [[String: Any]] ?? []).compactMap { r -> CGRect? in
                guard let x = r["x"] as? Double, let y = r["y"] as? Double, let w = r["w"] as? Double, let h = r["h"] as? Double else { return nil }
                return CGRect(x: x, y: y, width: w, height: h)
            }
            setInteractive(mode: body["mode"] as? String ?? "none", rects: rects)
        case "focus":
            setFocus(body["on"] as? Bool ?? false)
        case "cua":
            guard let reqId = body["reqId"] as? String, let tool = body["tool"] as? String else { return }
            runCua(reqId: reqId, tool: tool, args: body["args"] ?? [:])
        case "click":
            guard let reqId = body["reqId"] as? String else { return }
            click(reqId: reqId, x: body["x"] as? Double ?? 0, y: body["y"] as? Double ?? 0)
        case "type":
            guard let reqId = body["reqId"] as? String else { return }
            typeText(reqId: reqId, text: body["text"] as? String ?? "", submit: body["submit"] as? Bool ?? false)
        case "openURL":
            guard let reqId = body["reqId"] as? String else { return }
            openURL(reqId: reqId, url: body["url"] as? String ?? "")
        case "scroll":
            guard let reqId = body["reqId"] as? String else { return }
            scroll(reqId: reqId, x: body["x"] as? Double ?? 0, y: body["y"] as? Double ?? 0, dy: body["dy"] as? Double ?? 0)
        case "capture":
            guard let reqId = body["reqId"] as? String else { return }
            Task { @MainActor in await self.capture(reqId: reqId) }
        case "core":
            guard let payload = body["payload"],
                  let data = try? JSONSerialization.data(withJSONObject: payload),
                  let json = String(data: data, encoding: .utf8)
            else { return }
            core.send(json)
        case "watchUser":
            // A lesson's step ending doesn't stop the watching a recording needs.
            onWatchUser?((body["on"] as? Bool ?? false) || recording)
        case "record.stop":
            stopRecording(notifyWeb: false)
        case "record.save":
            saveRecording(folder: body["folder"] as? String ?? "", files: body["files"] as? [[String: Any]] ?? [])
        case "openPermissionSettings":
            Self.openSettings("Privacy_ScreenCapture")
        case "log":
            Log.write("web: \(String(describing: body["message"] ?? ""))")
        default:
            break
        }
    }

    // MARK: - Links open in the browser, not in the overlay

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
        NSLog("Canvas: web content process died, reloading")
        webReady = false
        setInteractive(mode: "none", rects: [])
        webView.reload()
    }
}
