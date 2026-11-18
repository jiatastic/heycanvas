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
/// The web UI decides where it wants the mouse (nowhere / everywhere / just the card);
/// this class only enforces that, relays to the core, takes screenshots and hands focus around.
final class OverlayController: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    private let core: CoreProcess
    private let panel: OverlayPanel
    private let webView: WKWebView
    private var webReady = false
    private var outbox: [String] = []

    /// The app the user was in when they started a hold; gets the keyboard back afterwards.
    private var previousApp: NSRunningApplication?
    private var hitRects: [CGRect] = []
    private var hitTimer: Timer?
    private let voice = VoiceInput()
    let speaker = Speaker()
    /// Teaching mode: AppDelegate wires this to the event tap (only active while a step waits).
    var onWatchUser: ((Bool) -> Void)?

    /// The user clicked while a teaching step waits: report it in overlay CSS px.
    func userClicked(at global: CGPoint) {
        let frame = panel.frame
        let primaryHeight = NSScreen.screens.first?.frame.height ?? frame.height
        send(["type": "user.click", "x": global.x - frame.minX, "y": global.y - (primaryHeight - frame.maxY)])
    }

    func userPressedReturn() {
        send(["type": "user.return"])
    }

    /// Voice mode listens unless Claude is busy answering (web) or talking (speaker).
    private var webBusy = false

    init(core: CoreProcess) {
        self.core = core

        let config = WKWebViewConfiguration()
        let webRoot = Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/web")
        config.setURLSchemeHandler(BundleSchemeHandler(root: webRoot), forURLScheme: "canvas")
        webView = WKWebView(frame: .zero, configuration: config)
        webView.setValue(false, forKey: "drawsBackground")
        webView.underPageBackgroundColor = .clear
        webView.isInspectable = true  // Safari > Develop > [this Mac] > Canvas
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

        voice.onPartial = { [weak self] text in self?.send(["type": "voice.partial", "text": text]) }
        voice.onLevel = { [weak self] level in self?.send(["type": "voice.level", "level": level]) }
        voice.onSpeechStart = { [weak self] in
            guard let self, SpeechEngine.chosen == .whisper else { return } // SenseVoice can't take a prompt
            let mouse = NSEvent.mouseLocation
            let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main!
            let started = Date()
            ScreenVocabulary.capture(screen: screen) { terms in
                self.voice.vocabulary = terms
                Log.write(String(format: "vocabulary: %d terms in %.0fms", terms.count, Date().timeIntervalSince(started) * 1000))
            }
        }
        voice.onUtterance = { [weak self] text in
            guard let self else { return }
            var message = self.prepareScreen()
            message["type"] = "voice.utterance"
            message["text"] = text
            self.send(message)
        }
        speaker.onSpeaking = { [weak self] speaking in
            guard let self else { return }
            self.voice.setPaused(speaking || self.webBusy)
            self.send(["type": "speaking", "on": speaking])
        }
        config.userContentController.add(self, name: "native")
        webView.navigationDelegate = self
        webView.uiDelegate = self

        // CANVAS_DEV_URL=http://localhost:5173 to iterate on the UI with Vite hot reload.
        if let dev = ProcessInfo.processInfo.environment["CANVAS_DEV_URL"], let url = URL(string: dev) {
            webView.load(URLRequest(url: url))
        } else {
            webView.load(URLRequest(url: URL(string: "canvas://app/index.html")!))
        }
        panel.orderFrontRegardless()  // invisible and click-through until a hold
    }

    // MARK: - Hold ⌃⌥

    func holdStart() {
        var message = prepareScreen()
        message["type"] = "hold.start"
        setInteractive(mode: "all", rects: [])  // right away, before the web round-trip
        speaker.stop()  // pressing ⌃⌥ interrupts Claude
        send(message)
        voice.start()  // talk while you draw
    }

    /// Menu bar "pen mode" (double-tap ⌃⌥ is detected in the web UI and needs no native help).
    func togglePen() {
        var message = prepareScreen()
        message["type"] = "pen.toggle"
        send(message)
    }

    /// Move the overlay to the screen under the mouse and gather what the web UI needs.
    private func prepareScreen() -> [String: Any] {
        let context = frontmostContext()
        if let app = NSWorkspace.shared.frontmostApplication, app != NSRunningApplication.current {
            previousApp = app
        }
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

    func holdEnd(after seconds: TimeInterval) {
        let ms = Int(seconds * 1000)
        // While the final transcript settles, give the mouse back to the apps underneath.
        if voice.heardSomething { setInteractive(mode: "none", rects: []) }
        voice.stop { [weak self] transcript in
            self?.send(["type": "hold.end", "ms": ms, "transcript": transcript])
        }
    }

    func holdCancel() {
        voice.cancel()
        send(["type": "hold.cancel"])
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
        guard let app = NSWorkspace.shared.frontmostApplication,
              app.bundleIdentifier != Bundle.main.bundleIdentifier
        else { return [:] }
        var ctx: [String: Any] = ["app": app.localizedName ?? "", "pid": Int(app.processIdentifier), "cua": Self.cuaPath != nil]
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

    private func capture(reqId: String) async {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            let screen = panel.screen ?? NSScreen.main!
            let displayID = (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
            guard let display = content.displays.first(where: { $0.displayID == displayID }) ?? content.displays.first else {
                throw NSError(domain: "Canvas", code: 1, userInfo: [NSLocalizedDescriptionKey: "找不到显示器"])
            }
            // Our overlay (ink + card) is composited by the web UI itself, so leave it out.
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
            send(["type": "capture.result", "reqId": reqId, "ok": true, "dataUrl": "data:image/jpeg;base64," + jpeg.base64EncodedString()])
        } catch {
            let noPermission = !CGPreflightScreenCaptureAccess()
            send([
                "type": "capture.result", "reqId": reqId, "ok": false, "permission": noPermission,
                "error": noPermission ? "需要屏幕录制权限（授权后重启 Canvas）。" : "截图失败：\(error.localizedDescription)",
            ])
        }
    }

    // MARK: - Scroll (the agent's hand)

    /// Scroll whatever is under (x, y) (CSS px in the overlay) by dy px, in small steps like a trackpad.
    /// Posting events needs Accessibility. The cursor hops there and back so the right window gets it.
    private func scroll(reqId: String, x: Double, y: Double, dy: Double) {
        guard AXIsProcessTrusted() else {
            AppDelegate.askForAccessibility(force: true)
            send(["type": "scroll.result", "reqId": reqId, "ok": false, "error": "需要「辅助功能」权限才能滚动（授权后重启 Canvas）。"])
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
            send(["type": "click.result", "reqId": reqId, "ok": false, "error": "需要「辅助功能」权限才能点击（授权后重启 Canvas）。"])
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
            send(["type": "type.result", "reqId": reqId, "ok": false, "error": "需要「辅助功能」权限才能输入（授权后重启 Canvas）。"])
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

    // MARK: - Cua Driver (accessibility-tree eyes and background hands, if installed)

    static let cuaPath: String? = [
        NSHomeDirectory() + "/.local/bin/cua-driver",
        "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
    ].first { FileManager.default.isExecutableFile(atPath: $0) }

    private func runCua(reqId: String, tool: String, args: Any) {
        guard let path = Self.cuaPath else {
            send(["type": "cua.result", "reqId": reqId, "ok": false, "text": "Cua Driver isn't installed."])
            return
        }
        let json = (try? JSONSerialization.data(withJSONObject: args)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        DispatchQueue.global(qos: .userInitiated).async {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: path)
            p.arguments = ["call", tool, json]
            let out = Pipe()
            p.standardOutput = out
            p.standardError = out
            var text = ""
            var ok = false
            do {
                try p.run()
                let data = out.fileHandleForReading.readDataToEndOfFile()
                p.waitUntilExit()
                text = String(data: data, encoding: .utf8) ?? ""
                ok = p.terminationStatus == 0
            } catch {
                text = error.localizedDescription
            }
            DispatchQueue.main.async { [weak self] in
                self?.send(["type": "cua.result", "reqId": reqId, "ok": ok, "text": text])
            }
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
            onWatchUser?(body["on"] as? Bool ?? false)
        case "voiceMode":
            voice.setVoiceMode(body["on"] as? Bool ?? false)
        case "busy":
            webBusy = body["on"] as? Bool ?? false
            voice.setPaused(webBusy || speaker.isSpeaking)
        case "speak":
            if let text = body["text"] as? String { speaker.say(text) }
        case "speak.stop":
            speaker.stop()
        case "openPermissionSettings":
            Self.openSettings("Privacy_ScreenCapture")
        case "log":
            NSLog("[web] %@", String(describing: body["message"] ?? ""))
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
