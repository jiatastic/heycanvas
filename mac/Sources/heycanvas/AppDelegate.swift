import AppKit
import UniformTypeIdentifiers

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private var core: CoreProcess!
    private var overlay: OverlayController!
    private let watcher = UserWatcher()
    private var accessibilityItem: NSMenuItem!
    private var recordItem: NSMenuItem!
    /// Links that arrived before the overlay was ready (heycanvas:// launched the app).
    private var pendingLinks: [URL] = []

    func applicationWillFinishLaunching(_ notification: Notification) {
        // Register for heycanvas:// before launch finishes, so the link that started us isn't lost.
        NSAppleEventManager.shared().setEventHandler(
            self, andSelector: #selector(handleURLEvent(_:reply:)),
            forEventClass: AEEventClass(kInternetEventClass), andEventID: AEEventID(kAEGetURL))
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        core = CoreProcess()
        overlay = OverlayController(core: core)
        core.onLine = { [weak self] line in self?.overlay.forwardFromCore(line) }
        core.start()

        watcher.onEvent = { [weak self] e in self?.overlay.user(e) }
        watcher.onPress = { [weak self] p in self?.overlay.recorder.pressed(at: p) }
        overlay.onWatchUser = { [weak self] on in self?.watcher.watching = on }

        setUpStatusItem()
        Self.askForAccessibility(force: false)

        // Ask for Screen Recording once, up front (the tutor has to see the screen). Later failures show a settings link in the panel.
        let asked = "askedScreenRecording"
        if !CGPreflightScreenCaptureAccess(), !UserDefaults.standard.bool(forKey: asked) {
            UserDefaults.standard.set(true, forKey: asked)
            CGRequestScreenCaptureAccess()
        }

        let links = pendingLinks
        pendingLinks.removeAll()
        links.forEach(openLink)
    }

    func applicationWillTerminate(_ notification: Notification) {
        core.stop()
        CuaHost.shared.stop()
    }

    // MARK: - Opening tutorials

    @objc private func handleURLEvent(_ event: NSAppleEventDescriptor, reply: NSAppleEventDescriptor) {
        guard let s = event.paramDescriptor(forKeyword: keyDirectObject)?.stringValue, let url = URL(string: s) else { return }
        if overlay == nil { pendingLinks.append(url) } else { openLink(url) }
    }

    private func openLink(_ url: URL) {
        Log.write("open link: \(url.scheme ?? "")://\(url.host ?? "")\(url.path)")
        // heycanvas://record starts recording a tutorial (the website's "录一个" button, or a test).
        if url.host == "record" { return overlay.recorder.on ? () : toggleRecording() }
        LessonLoader.open(link: url) { [weak self] result in self?.show(result) }
    }

    private func show(_ result: Result<LessonLoader.Loaded, Error>) {
        switch result {
        case .success(let lesson):
            overlay.openLesson(lesson)
        case .failure(let error):
            Log.write("lesson failed: \(error.localizedDescription)")
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.messageText = "打不开这个教程"
            alert.informativeText = error.localizedDescription
            alert.runModal()
        }
    }

    @objc private func openSample(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        // Let the menu close first so the panel isn't under it.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { self.show(Result { try LessonLoader.sample(id) }) }
    }

    @objc private func openFile() {
        NSApp.activate(ignoringOtherApps: true)
        let panel = NSOpenPanel()
        panel.title = "打开教程"
        panel.allowedContentTypes = [UTType(filenameExtension: "md") ?? .plainText, .plainText]
        panel.allowsMultipleSelection = false
        guard panel.runModal() == .OK, let url = panel.url else { return }
        show(Result { try LessonLoader.file(url) })
    }

    @objc private func openLinkFromClipboard() {
        guard let s = NSPasteboard.general.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else {
            return show(.failure(LessonLoader.Failure.badLink))
        }
        // Accept a heycanvas:// link, a heycanvas web page link (…/t#…), or a plain https link to a tutorial file.
        if s.hasPrefix("heycanvas://"), let url = URL(string: s) { return openLink(url) }
        if let url = URL(string: s), let app = LessonLoader.appLink(fromWeb: url) { return openLink(app) }
        var c = URLComponents(string: "heycanvas://lesson")!
        c.queryItems = [URLQueryItem(name: "src", value: s)]
        openLink(c.url!)
    }

    // MARK: - Menu

    private func setUpStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = NSImage(systemSymbolName: "scribble.variable", accessibilityDescription: "heycanvas")

        let menu = NSMenu()
        let how = menu.addItem(withTitle: "点开别人发来的教程链接就会开始", action: nil, keyEquivalent: "")
        how.isEnabled = false
        menu.addItem(withTitle: "打开剪贴板里的教程链接", action: #selector(openLinkFromClipboard), keyEquivalent: "").target = self
        menu.addItem(withTitle: "打开教程文件…", action: #selector(openFile), keyEquivalent: "o").target = self
        let samples = NSMenu()
        for s in LessonLoader.samples() {
            let item = samples.addItem(withTitle: s.title, action: #selector(openSample(_:)), keyEquivalent: "")
            item.representedObject = s.id
            item.target = self
        }
        menu.setSubmenu(samples, for: menu.addItem(withTitle: "示例教程", action: nil, keyEquivalent: ""))
        menu.addItem(.separator())
        recordItem = menu.addItem(withTitle: "录制教程…", action: #selector(toggleRecording), keyEquivalent: "r")
        recordItem.target = self
        menu.addItem(.separator())
        accessibilityItem = menu.addItem(withTitle: "", action: #selector(openAccessibility), keyEquivalent: "")
        accessibilityItem.target = self
        menu.addItem(withTitle: "屏幕录制权限…", action: #selector(openScreenRecording), keyEquivalent: "").target = self
        menu.addItem(withTitle: "重启 AI 核心", action: #selector(restartCore), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "退出 heycanvas", action: #selector(quit), keyEquivalent: "q").target = self
        menu.delegate = self
        statusItem.menu = menu
    }

    /// Accessibility lets heycanvas read buttons, notice Return, and (when the learner asks) click and type.
    static func askForAccessibility(force: Bool) {
        let key = "askedAccessibility"
        guard !AXIsProcessTrusted(), force || !UserDefaults.standard.bool(forKey: key) else { return }
        UserDefaults.standard.set(true, forKey: key)
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(opts)
    }

    /// Record a tutorial: do the task once, each action becomes a step with a screenshot.
    @objc private func toggleRecording() {
        if overlay.recorder.on { return overlay.recorder.stop(notifyWeb: true) }
        guard AXIsProcessTrusted(), CGPreflightScreenCaptureAccess() else {
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.messageText = "录制需要两个权限"
            alert.informativeText = "「屏幕录制」用来给每一步截图，「辅助功能」用来认出你点的是哪个按钮。在系统设置里打开后，退出并重新打开 heycanvas。"
            alert.addButton(withTitle: "打开系统设置")
            alert.addButton(withTitle: "取消")
            if alert.runModal() == .alertFirstButtonReturn { OverlayController.openSettings(AXIsProcessTrusted() ? "Privacy_ScreenCapture" : "Privacy_Accessibility") }
            return
        }
        overlay.recorder.start()
    }

    @objc private func openAccessibility() {
        OverlayController.openSettings("Privacy_Accessibility")
    }

    @objc private func openScreenRecording() {
        OverlayController.openSettings("Privacy_ScreenCapture")
    }

    @objc private func restartCore() {
        core.restart()
    }

    @objc private func quit() {
        NSApp.terminate(nil)
    }
}

extension AppDelegate: NSMenuDelegate {
    func menuWillOpen(_ menu: NSMenu) {
        recordItem.title = overlay.recorder.on ? "停止录制" : "录制教程…"
        accessibilityItem.title = AXIsProcessTrusted() ? "辅助功能权限：已开启" : "⚠️ 需要「辅助功能」权限…"
    }
}
