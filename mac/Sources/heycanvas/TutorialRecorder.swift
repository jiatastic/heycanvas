import AppKit

/// Recording a tutorial: the author does the task once; each action goes to the web UI with what was under the mouse
/// (accessibility role, name, frame; never a password field's contents) and a screenshot from the moment it happened.
/// The web UI drafts the steps (web/src/recording.ts) and asks to save them here.
final class TutorialRecorder {
    private unowned let overlay: OverlayController

    private(set) var on = false
    /// Grabbed the moment the mouse went down, for the click being reported.
    private var pressShot: Task<Data?, Never>?
    private var pressElement: [String: Any]?
    /// Events go to the web UI in the order they happened, even though screenshots take a moment.
    private var chain: Task<Void, Never>?

    init(overlay: OverlayController) {
        self.overlay = overlay
    }

    func start() {
        guard !on else { return }
        on = true
        var m = overlay.prepareScreen()
        m["type"] = "record.state"
        m["on"] = true
        overlay.send(m)
        overlay.onWatchUser?(true)
        Log.write("recording: started")
    }

    /// Stopped from the menu (notify the web UI) or from the web UI's own button (it knows).
    func stop(notifyWeb: Bool) {
        guard on else { return }
        on = false
        overlay.onWatchUser?(false)
        pressShot = nil
        pressElement = nil
        if notifyWeb {
            let prev = chain
            Task { @MainActor in
                await prev?.value // every step recorded so far arrives first
                self.overlay.send(["type": "record.state", "on": false])
            }
        }
        Log.write("recording: stopped")
    }

    /// The mouse went down: remember what's under it and how the screen looks, before the click changes it.
    func pressed(at p: CGPoint) {
        guard on else { return }
        pressElement = AXProbe.element(at: p)
        pressShot = shot()
    }

    private func shot(after delay: UInt64 = 0) -> Task<Data?, Never> {
        Task { @MainActor in
            if delay > 0 { try? await Task.sleep(nanoseconds: delay) }
            return try? await self.overlay.captureJPEG(maxWidth: 2200, quality: 0.82)
        }
    }

    private func withLocalFrame(_ el: [String: Any]?) -> [String: Any]? {
        guard var el else { return nil }
        el["frame"] = overlay.localRect(el["frame"])
        return el
    }

    func record(_ e: UserEvent) {
        let ctx = overlay.frontmostContext()
        var ev: [String: Any] = ["type": "record.event", "app": ctx["app"] ?? "", "window": ctx["windowTitle"] ?? ""]
        var shot: Task<Data?, Never>? = nil
        switch e {
        case let .click(p, count):
            ev["kind"] = "click"
            ev["count"] = count
            ev["at"] = overlay.localPoint(p)
            ev["element"] = withLocalFrame(pressElement)
            shot = pressShot
        case let .rightClick(p):
            ev["kind"] = "rightclick"
            ev["at"] = overlay.localPoint(p)
            ev["element"] = withLocalFrame(pressElement)
            shot = pressShot
        case let .drag(from, to):
            ev["kind"] = "drag"
            ev["at"] = overlay.localPoint(from)
            ev["to"] = overlay.localPoint(to)
            ev["element"] = withLocalFrame(pressElement)
            ev["toElement"] = withLocalFrame(AXProbe.element(at: to))
            shot = pressShot
        case .typed:
            // What's in the field now (never a password field's contents), and how it looks.
            ev["kind"] = "typed"
            ev["element"] = withLocalFrame(AXProbe.focused())
            shot = self.shot()
        case .submit:
            ev["kind"] = "submit"
        case let .keys(k):
            ev["kind"] = "keys"
            ev["keys"] = k
            shot = self.shot(after: 350_000_000) // what the shortcut did
        case .scrolled:
            return
        }
        let prev = chain
        chain = Task { @MainActor in
            await prev?.value
            if let data = await shot?.value {
                ev["shot"] = "data:image/jpeg;base64," + data.base64EncodedString()
            }
            self.overlay.send(ev)
        }
    }

    /// Save a recorded tutorial: ~/Documents/heycanvas 教程/<name>/ with tutorial.md and its images. Shown in Finder.
    func save(folder: String, files: [[String: Any]]) {
        let safe = folder.replacingOccurrences(of: #"[/:\\\n\r\t]"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces).prefix(60)
        let name = safe.isEmpty ? "新教程" : String(safe)
        let base = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Documents/heycanvas 教程")
        var dir = base.appendingPathComponent(name)
        var n = 2
        while FileManager.default.fileExists(atPath: dir.path) {
            dir = base.appendingPathComponent("\(name) \(n)")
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
            overlay.send(["type": "record.saved", "ok": true, "path": dir.path])
            Log.write("recording: saved \(files.count) files")
        } catch {
            overlay.send(["type": "record.saved", "ok": false, "error": error.localizedDescription])
        }
    }
}
