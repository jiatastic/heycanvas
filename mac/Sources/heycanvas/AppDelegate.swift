import AppKit
import Carbon
import ServiceManagement

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private var overlay: OverlayController!
    private var presenter: PresenterController!

    private var drawItem: NSMenuItem!
    private var autoHideItem: NSMenuItem!
    private var haloItem: NSMenuItem!
    private var spotlightItem: NSMenuItem!
    private var zoomItem: NSMenuItem!
    private var offAllItem: NSMenuItem!
    private var launchAtLoginItem: NSMenuItem!

    private var drawKey: HotKey?
    private var doubleTapOption: DoubleTapOption?
    private var haloKey: HotKey?
    private var spotlightKey: HotKey?
    private var zoomKey: HotKey?

    func applicationDidFinishLaunching(_ notification: Notification) {
        overlay = OverlayController()
        presenter = PresenterController()
        overlay.onDrawModeChange = { [weak self] mode in
            self?.presenter.setInDrawMode(mode == "draw")
        }

        doubleTapOption = DoubleTapOption { [weak self] in self?.overlay.toggleDrawKey() }
        drawKey = HotKey(keyCode: kVK_ANSI_D, modifiers: optionKey) { [weak self] in
            self?.doubleTapOption?.cancel()
            self?.overlay.toggleDrawKey()
        }
        haloKey = HotKey(keyCode: kVK_ANSI_1, modifiers: controlKey) { [weak self] in self?.presenter.toggleHalo() }
        spotlightKey = HotKey(keyCode: kVK_ANSI_2, modifiers: controlKey) { [weak self] in self?.presenter.toggleSpotlight() }
        zoomKey = HotKey(keyCode: kVK_ANSI_3, modifiers: controlKey) { [weak self] in self?.presenter.toggleZoom() }

        setUpStatusItem()
        overlay.setStatusItemLocator { [weak self] in
            self?.statusItem?.button?.window?.frame.midX
        }

        let forceTour = ProcessInfo.processInfo.environment["HEYCANVAS_ONBOARDING"] == "1"
        if forceTour || !UserDefaults.standard.bool(forKey: "completedOnboarding") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
                self?.overlay.startOnboarding()
            }
        }
    }

    private func setUpStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = NSImage(systemSymbolName: "scribble.variable", accessibilityDescription: "heycanvas")

        let menu = NSMenu()
        drawItem = menu.addItem(withTitle: "Draw on Screen", action: #selector(toggleDrawingFromMenu), keyEquivalent: "d")
        drawItem.keyEquivalentModifierMask = [.option]
        drawItem.target = self

        autoHideItem = menu.addItem(withTitle: "Auto-Hide on App / Tab Switch", action: #selector(toggleAutoHideFromMenu), keyEquivalent: "")
        autoHideItem.target = self

        menu.addItem(.separator())

        haloItem = menu.addItem(withTitle: "Highlight Cursor", action: #selector(toggleHaloFromMenu), keyEquivalent: "1")
        haloItem.keyEquivalentModifierMask = [.control]
        haloItem.target = self

        spotlightItem = menu.addItem(withTitle: "Spotlight", action: #selector(toggleSpotlightFromMenu), keyEquivalent: "2")
        spotlightItem.keyEquivalentModifierMask = [.control]
        spotlightItem.target = self

        zoomItem = menu.addItem(withTitle: "Zoom Loupe", action: #selector(toggleZoomFromMenu), keyEquivalent: "3")
        zoomItem.keyEquivalentModifierMask = [.control]
        zoomItem.target = self

        offAllItem = menu.addItem(withTitle: "Turn Off All Effects", action: #selector(turnAllOffFromMenu), keyEquivalent: "")
        offAllItem.target = self
        offAllItem.isHidden = true

        let sizeHint = menu.addItem(withTitle: "Wake: Double-tap ⌥ or ⌥D   Resize: ⌃=  ⌃−   Exit: Esc", action: nil, keyEquivalent: "")
        sizeHint.isEnabled = false

        let conflicts: [String] = [
            (drawKey, "⌥D"),
            (haloKey, "⌃1"),
            (spotlightKey, "⌃2"),
            (zoomKey, "⌃3"),
        ].compactMap { key, label -> String? in key?.registered == false ? label : nil }
        if !conflicts.isEmpty {
            let warn = menu.addItem(withTitle: "In use by another app: \(conflicts.joined(separator: ", "))", action: nil, keyEquivalent: "")
            warn.isEnabled = false
        }

        menu.addItem(.separator())
        menu.addItem(withTitle: "Interactive Tour…", action: #selector(startTourFromMenu), keyEquivalent: "").target = self
        launchAtLoginItem = menu.addItem(withTitle: "Launch at Login", action: #selector(toggleLaunchAtLogin), keyEquivalent: "")
        launchAtLoginItem.target = self
        menu.addItem(withTitle: "Open Pictures Folder", action: #selector(openPictures), keyEquivalent: "").target = self
        menu.addItem(withTitle: "Screen Recording Permission…", action: #selector(openScreenRecording), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit heycanvas", action: #selector(quit), keyEquivalent: "q").target = self
        menu.delegate = self
        statusItem.menu = menu
    }

    @objc private func toggleDrawingFromMenu() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { self.overlay.setDrawMode(self.overlay.drawing ? "off" : "draw") }
    }

    @objc private func toggleAutoHideFromMenu() {
        overlay.autoHideOnSwitch.toggle()
    }

    @objc private func toggleHaloFromMenu() {
        presenter.toggleHalo()
    }

    @objc private func toggleSpotlightFromMenu() {
        presenter.toggleSpotlight()
    }

    @objc private func toggleZoomFromMenu() {
        presenter.toggleZoom()
    }

    @objc private func turnAllOffFromMenu() {
        presenter.turnAllOff()
    }

    @objc private func startTourFromMenu() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { self.overlay.startOnboarding() }
    }

    @objc private func toggleLaunchAtLogin() {
        do {
            if SMAppService.mainApp.status == .enabled {
                try SMAppService.mainApp.unregister()
                Log.write("launch at login disabled")
            } else {
                try SMAppService.mainApp.register()
                Log.write("launch at login enabled")
            }
        } catch {
            Log.write("launch at login toggle failed: \(error.localizedDescription)")
        }
    }

    @objc private func openPictures() {
        let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Pictures/heycanvas")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        NSWorkspace.shared.open(dir)
    }

    @objc private func openScreenRecording() {
        OverlayController.openSettings("Privacy_ScreenCapture")
    }

    @objc private func quit() {
        NSApp.terminate(nil)
    }
}

extension AppDelegate: NSMenuDelegate {
    func menuWillOpen(_ menu: NSMenu) {
        drawItem.title = overlay.drawing ? "Stop Drawing" : "Draw on Screen"
        autoHideItem.state = overlay.autoHideOnSwitch ? .on : .off
        haloItem.state = presenter.haloOn ? .on : .off
        spotlightItem.state = presenter.spotlightOn ? .on : .off
        zoomItem.state = presenter.zoomOn ? .on : .off
        offAllItem.isHidden = !presenter.anyActive
        launchAtLoginItem.state = SMAppService.mainApp.status == .enabled ? .on : .off
    }
}
