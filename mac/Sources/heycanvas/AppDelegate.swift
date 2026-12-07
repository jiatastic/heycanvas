import AppKit
import Carbon

/// heycanvas: a menu bar app that turns the screen into a canvas.
/// ⌥D draws on the screen; ⌃1 highlights the cursor, ⌃2 turns on spotlight, ⌃3 opens the zoom loupe.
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

    /// Global shortcuts: Double-tap ⌥ or ⌥D draw; ⌃1 cursor halo, ⌃2 spotlight, ⌃3 zoom loupe.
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

        // Screen Recording is the only permission: freezing the screen, exporting a picture, and the zoom loupe need it.
        // Ask once, up front; later a failed capture says how to turn it on.
        let asked = "askedScreenRecording"
        if !CGPreflightScreenCaptureAccess(), !UserDefaults.standard.bool(forKey: asked) {
            UserDefaults.standard.set(true, forKey: asked)
            CGRequestScreenCaptureAccess()
        }
    }

    // MARK: - Menu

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
        menu.addItem(withTitle: "Open Pictures Folder", action: #selector(openPictures), keyEquivalent: "").target = self
        menu.addItem(withTitle: "Screen Recording Permission…", action: #selector(openScreenRecording), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit heycanvas", action: #selector(quit), keyEquivalent: "q").target = self
        menu.delegate = self
        statusItem.menu = menu
    }

    @objc private func toggleDrawingFromMenu() {
        // Let the menu close first, or it keeps the keyboard.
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
    }
}
