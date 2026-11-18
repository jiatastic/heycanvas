import AppKit

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private var core: CoreProcess!
    private var overlay: OverlayController!
    private let hold = HoldKeyMonitor()
    private var holdRetry: Timer?
    private var inputMonitoringItem: NSMenuItem!
    private var languageItems: [NSMenuItem] = []
    private var speakItem: NSMenuItem!
    private var fishItem: NSMenuItem!
    private var systemVoiceItem: NSMenuItem!
    private var fishVoiceItem: NSMenuItem!
    private var fishKeyItem: NSMenuItem!
    private var fishPresetItems: [NSMenuItem] = []
    private var builtInMicItem: NSMenuItem!
    private var senseVoiceItem: NSMenuItem!
    private var whisperItem: NSMenuItem!
    private var systemMicItem: NSMenuItem!
    private let languages: [(title: String, id: String?)] = [("自动（中英都行）", nil), ("中文（普通话）", "zh-CN"), ("English", "en-US")]

    func applicationDidFinishLaunching(_ notification: Notification) {
        core = CoreProcess()
        overlay = OverlayController(core: core)
        core.onLine = { [weak self] line in self?.overlay.forwardFromCore(line) }
        core.start()

        hold.onStart = { [weak self] in self?.overlay.holdStart() }
        hold.onEnd = { [weak self] seconds in self?.overlay.holdEnd(after: seconds) }
        hold.onCancel = { [weak self] in self?.overlay.holdCancel() }
        hold.onMouseDown = { [weak self] p in self?.overlay.userClicked(at: p) }
        hold.onReturn = { [weak self] in self?.overlay.userPressedReturn() }
        overlay.onWatchUser = { [weak self] on in self?.hold.watchUser = on }

        setUpStatusItem()
        overlay.speaker.onError = { [weak self] message in
            Log.write("speaker: \(message)")
            self?.refreshMenu()
        }
        startHoldMonitor()

        VoiceInput.requestPermissions()
        startSpeechEngine()
        Self.askForAccessibility(force: false)

        // Ask for Screen Recording once, up front. Later failures show a settings link in the card.
        let asked = "askedScreenRecording"
        if !CGPreflightScreenCaptureAccess(), !UserDefaults.standard.bool(forKey: asked) {
            UserDefaults.standard.set(true, forKey: asked)
            CGRequestScreenCaptureAccess()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        core.stop()
        Whisper.shared.stop()
    }

    /// The ⌃⌥ tap needs Input Monitoring. Without it, tapCreate can still *succeed* but the
    /// real keyboard's events are silently filtered out — so check the permission itself,
    /// ask for it, and (re)create the tap once it's granted.
    private func startHoldMonitor() {
        let allowed = CGPreflightListenEventAccess()
        Log.write("input monitoring allowed=\(allowed) accessibility=\(AXIsProcessTrusted())")
        if allowed, hold.start() {
            Log.write("⌃⌥ monitor running")
            holdRetry?.invalidate()
            holdRetry = nil
        } else {
            if !allowed { CGRequestListenEventAccess() }
            if holdRetry == nil {
                holdRetry = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
                    guard let self, CGPreflightListenEventAccess() else { return }
                    self.hold.stop()
                    guard self.hold.start() else { return }
                    Log.write("input monitoring granted, ⌃⌥ monitor running")
                    self.holdRetry?.invalidate()
                    self.holdRetry = nil
                    self.refreshMenu()
                }
            }
        }
        refreshMenu()
    }

    private func setUpStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = NSImage(systemSymbolName: "scribble.variable", accessibilityDescription: "Canvas")

        let menu = NSMenu()
        let tapTo = menu.addItem(withTitle: "轻点 ⌃⌥：语音模式（一直听）", action: nil, keyEquivalent: "")
        tapTo.isEnabled = false
        let howTo = menu.addItem(withTitle: "按住 ⌃⌥：画圈、说话，松开提问", action: nil, keyEquivalent: "")
        howTo.isEnabled = false
        menu.addItem(withTitle: "画笔模式（不按键也能画）", action: #selector(togglePen), keyEquivalent: "").target = self
        speakItem = menu.addItem(withTitle: "用语音回答", action: #selector(toggleSpeak), keyEquivalent: "")
        speakItem.target = self
        let ttsMenu = NSMenu()
        fishItem = ttsMenu.addItem(withTitle: "Fish Audio（像真人）", action: #selector(pickVoiceEngine(_:)), keyEquivalent: "")
        fishItem.representedObject = VoiceEngine.fish.rawValue
        fishItem.target = self
        systemVoiceItem = ttsMenu.addItem(withTitle: "系统声音（离线）", action: #selector(pickVoiceEngine(_:)), keyEquivalent: "")
        systemVoiceItem.representedObject = VoiceEngine.system.rawValue
        systemVoiceItem.target = self
        ttsMenu.addItem(.separator())
        fishVoiceItem = ttsMenu.addItem(withTitle: "", action: nil, keyEquivalent: "")
        fishVoiceItem.isEnabled = false
        fishKeyItem = ttsMenu.addItem(withTitle: "", action: #selector(enterFishKey), keyEquivalent: "")
        fishKeyItem.target = self
        for (i, v) in Speaker.presets.enumerated() {
            let item = ttsMenu.addItem(withTitle: "    " + v.title, action: #selector(pickFishPreset(_:)), keyEquivalent: "")
            item.tag = i
            item.target = self
            fishPresetItems.append(item)
        }
        ttsMenu.addItem(withTitle: "    其他声音（粘贴声音 ID）…", action: #selector(enterFishVoice), keyEquivalent: "").target = self
        ttsMenu.addItem(withTitle: "打开 Fish 声音库", action: #selector(openFishLibrary), keyEquivalent: "").target = self
        let ttsItem = menu.addItem(withTitle: "回答的声音", action: nil, keyEquivalent: "")
        menu.setSubmenu(ttsMenu, for: ttsItem)
        menu.addItem(.separator())
        let langMenu = NSMenu()
        for (i, lang) in languages.enumerated() {
            let item = langMenu.addItem(withTitle: lang.title, action: #selector(pickLanguage(_:)), keyEquivalent: "")
            item.target = self
            item.tag = i
            languageItems.append(item)
        }
        let langItem = menu.addItem(withTitle: "语音语言", action: nil, keyEquivalent: "")
        menu.setSubmenu(langMenu, for: langItem)
        let micMenu = NSMenu()
        builtInMicItem = micMenu.addItem(withTitle: "内置麦克风（推荐）", action: #selector(pickMic(_:)), keyEquivalent: "")
        builtInMicItem.tag = 1
        builtInMicItem.target = self
        systemMicItem = micMenu.addItem(withTitle: "跟随系统（含蓝牙耳机）", action: #selector(pickMic(_:)), keyEquivalent: "")
        systemMicItem.tag = 0
        systemMicItem.target = self
        let micItem = menu.addItem(withTitle: "麦克风", action: nil, keyEquivalent: "")
        menu.setSubmenu(micMenu, for: micItem)
        let engineMenu = NSMenu()
        senseVoiceItem = engineMenu.addItem(withTitle: "SenseVoice（快，默认）", action: #selector(pickEngine(_:)), keyEquivalent: "")
        senseVoiceItem.representedObject = SpeechEngine.senseVoice.rawValue
        senseVoiceItem.target = self
        whisperItem = engineMenu.addItem(withTitle: "Whisper（更准，较慢）", action: #selector(pickEngine(_:)), keyEquivalent: "")
        whisperItem.representedObject = SpeechEngine.whisper.rawValue
        whisperItem.target = self
        let engineItem = menu.addItem(withTitle: "识别引擎", action: nil, keyEquivalent: "")
        menu.setSubmenu(engineMenu, for: engineItem)
        menu.addItem(.separator())
        inputMonitoringItem = menu.addItem(withTitle: "", action: #selector(openInputMonitoring), keyEquivalent: "")
        inputMonitoringItem.target = self
        menu.addItem(withTitle: "屏幕录制权限…", action: #selector(openScreenRecording), keyEquivalent: "").target = self
        menu.addItem(withTitle: "重启 AI 核心", action: #selector(restartCore), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "退出 Canvas", action: #selector(quit), keyEquivalent: "q").target = self
        statusItem.menu = menu
        refreshMenu()
    }

    /// Accessibility lets Canvas post scroll (and later click) events for the agent. Prompt once, or on demand.
    static func askForAccessibility(force: Bool) {
        let key = "askedAccessibility"
        guard !AXIsProcessTrusted(), force || !UserDefaults.standard.bool(forKey: key) else { return }
        UserDefaults.standard.set(true, forKey: key)
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(opts)
    }

    /// Only the chosen engine runs: Whisper's server holds ~600MB, SenseVoice ~250MB on the Neural Engine.
    private func startSpeechEngine() {
        switch SpeechEngine.chosen {
        case .senseVoice:
            Whisper.shared.stop()
            SenseVoiceRunner.shared.load()
        case .whisper:
            Whisper.shared.start()
        }
    }

    @objc private func pickEngine(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String, let engine = SpeechEngine(rawValue: raw) else { return }
        SpeechEngine.chosen = engine
        Log.write("speech engine: \(raw)")
        startSpeechEngine()
        refreshMenu()
    }

    @objc private func pickMic(_ sender: NSMenuItem) {
        VoiceInput.preferBuiltInMic = sender.tag == 1
        refreshMenu()
    }

    @objc private func pickVoiceEngine(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String, let engine = VoiceEngine(rawValue: raw) else { return }
        VoiceEngine.chosen = engine
        if engine == .fish, Speaker.fishKey == nil { enterFishKey() }
        refreshMenu()
    }

    /// One text field in a small alert; nil when cancelled.
    private func ask(_ title: String, _ info: String, secure: Bool, value: String = "") -> String? {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = info
        let field: NSTextField = secure ? NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24)) : NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24))
        field.stringValue = value
        alert.accessoryView = field
        alert.addButton(withTitle: "保存")
        alert.addButton(withTitle: "取消")
        alert.window.initialFirstResponder = field
        guard alert.runModal() == .alertFirstButtonReturn else { return nil }
        return field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    @objc private func enterFishKey() {
        guard let key = ask("Fish Audio API Key", "在 fish.audio → Developers → API Keys 创建，粘贴到这里。只存在这台 Mac 的钥匙串里。留空 = 删除。", secure: true) else { return }
        Keychain.set(Speaker.fishKeyAccount, key.isEmpty ? nil : key)
        if !key.isEmpty {
            VoiceEngine.chosen = .fish
            if (UserDefaults.standard.string(forKey: Speaker.fishVoiceKey) ?? "").isEmpty {
                Speaker.pickDefaultVoice { _ in self.refreshMenu() }
            }
        }
        refreshMenu()
    }

    @objc private func enterFishVoice() {
        let current = UserDefaults.standard.string(forKey: Speaker.fishVoiceKey) ?? ""
        guard let id = ask("Fish Audio 声音 ID", "在 Fish 声音库里挑一个声音，复制它网址里的 ID（一串字母数字）粘贴到这里。留空 = 自动挑。", secure: false, value: current) else { return }
        UserDefaults.standard.set(id, forKey: Speaker.fishVoiceKey)
        UserDefaults.standard.set(id.isEmpty ? nil : "自选 \(id.prefix(8))…", forKey: Speaker.fishVoiceTitleKey)
        if id.isEmpty { Speaker.pickDefaultVoice { _ in self.refreshMenu() } }
        refreshMenu()
    }

    @objc private func pickFishPreset(_ sender: NSMenuItem) {
        let v = Speaker.presets[sender.tag]
        UserDefaults.standard.set(v.id, forKey: Speaker.fishVoiceKey)
        UserDefaults.standard.set(v.title, forKey: Speaker.fishVoiceTitleKey)
        VoiceEngine.chosen = .fish
        overlay.speaker.stop()
        overlay.speaker.say(v.id == Speaker.presets[0].id ? "你好，我是 Canvas。Let me show you where to click." : "换好了，以后用这个声音回答你。")
        refreshMenu()
    }

    @objc private func openFishLibrary() {
        NSWorkspace.shared.open(URL(string: "https://fish.audio/discovery/")!)
    }

    @objc private func toggleSpeak() {
        Speaker.enabled.toggle()
        if !Speaker.enabled { overlay.speaker.stop() }
        refreshMenu()
    }

    @objc private func pickLanguage(_ sender: NSMenuItem) {
        VoiceInput.chosenLocale = languages[sender.tag].id
        Log.write("speech language: \(languages[sender.tag].id ?? "system")")
        refreshMenu()
    }

    private func refreshMenu() {
        for (i, item) in languageItems.enumerated() { item.state = languages[i].id == VoiceInput.chosenLocale ? .on : .off }
        speakItem?.state = Speaker.enabled ? .on : .off
        let hasKey = Speaker.fishKey != nil
        fishItem?.state = VoiceEngine.chosen == .fish ? .on : .off
        systemVoiceItem?.state = VoiceEngine.chosen == .system ? .on : .off
        fishKeyItem?.title = hasKey ? "Fish Audio Key：已保存（点这里更换）" : "填 Fish Audio API Key…"
        let voiceId = UserDefaults.standard.string(forKey: Speaker.fishVoiceKey) ?? ""
        fishVoiceItem?.title = "声音：" + (UserDefaults.standard.string(forKey: Speaker.fishVoiceTitleKey) ?? Speaker.presets[0].title)
        for item in fishPresetItems {
            let id = Speaker.presets[item.tag].id
            item.state = id == voiceId || (voiceId.isEmpty && item.tag == 0) ? .on : .off
        }
        builtInMicItem?.state = VoiceInput.preferBuiltInMic ? .on : .off
        senseVoiceItem?.state = SpeechEngine.chosen == .senseVoice ? .on : .off
        whisperItem?.state = SpeechEngine.chosen == .whisper ? .on : .off
        systemMicItem?.state = VoiceInput.preferBuiltInMic ? .off : .on
        let ready = hold.isRunning && CGPreflightListenEventAccess()
        inputMonitoringItem?.title = ready ? "⌃⌥ 已就绪" : "⚠️ 需要「输入监控」权限才能用 ⌃⌥…"
    }

    @objc private func togglePen() {
        // Let the menu close first so it isn't under the pen.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { self.overlay.togglePen() }
    }

    @objc private func openInputMonitoring() {
        OverlayController.openSettings("Privacy_ListenEvent")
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
