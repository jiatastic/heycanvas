import AppKit

/// What the learner did while a step waits. Points are global, top-left origin (like CGEvent.location).
enum UserEvent {
    case click(CGPoint, count: Int)
    case rightClick(CGPoint)
    case drag(from: CGPoint, to: CGPoint)
    /// Return / Enter.
    case submit
    /// A shortcut (⌘/⌃ + key) or a navigation key (Tab, Esc), e.g. "⌘N", "⇧⌘S", "Tab".
    case keys(String)
    /// The learner typed this many keys, then paused. Never what they typed.
    case typed(Int)
    /// The learner scrolled, then stopped.
    case scrolled
}

/// While a lesson step waits, watches what the learner does so heycanvas knows whether they did the step:
/// clicks, double-clicks, right-clicks, drags, Return, shortcuts, typing (counted, never recorded) and scrolling.
/// Global monitors only observe: everything still goes to the app. They see other apps' events, never our own panel's.
/// Mouse events need no permission; keys need Accessibility (which heycanvas asks for anyway).
final class UserWatcher {
    var onEvent: ((UserEvent) -> Void)?
    /// The instant a mouse button goes down (before the click is reported): recording grabs the screen here,
    /// while it still shows what the person is about to click.
    var onPress: ((CGPoint) -> Void)?

    private var monitors: [Any] = []
    private var down: CGPoint?
    private var dragging = false
    private var clickTimer: Timer?
    private var typedKeys = 0
    private var typingTimer: Timer?
    private var scrollTimer: Timer?

    var watching: Bool {
        get { !monitors.isEmpty }
        set { newValue ? start() : stop() }
    }

    private static var mouse: CGPoint {
        let p = NSEvent.mouseLocation
        let primaryHeight = NSScreen.screens.first?.frame.height ?? 0
        return CGPoint(x: p.x, y: primaryHeight - p.y)
    }

    private func add(_ mask: NSEvent.EventTypeMask, _ handler: @escaping (NSEvent) -> Void) {
        if let m = NSEvent.addGlobalMonitorForEvents(matching: mask, handler: handler) { monitors.append(m) }
    }

    private func start() {
        guard monitors.isEmpty else { return }

        // A click is reported a beat after the press, unless the press turns into a drag. (Waiting for the release
        // isn't reliable: a menu opened by the press swallows it.) ⌃-click is a right-click.
        add(.leftMouseDown) { [weak self] e in
            guard let self else { return }
            let p = Self.mouse
            self.flushTyping() // while the field they typed into still has focus
            self.onPress?(p)
            if e.modifierFlags.contains(.control) { return self.emit(.rightClick(p)) }
            self.down = p
            self.dragging = false
            self.clickTimer?.invalidate()
            let count = e.clickCount
            self.clickTimer = Timer.scheduledTimer(withTimeInterval: 0.22, repeats: false) { [weak self] _ in
                guard let self, !self.dragging else { return }
                self.emit(.click(p, count: count))
            }
        }
        add(.leftMouseDragged) { [weak self] _ in
            guard let self, let d = self.down, !self.dragging else { return }
            let p = Self.mouse
            if hypot(p.x - d.x, p.y - d.y) > 8 {
                self.dragging = true
                self.clickTimer?.invalidate()
            }
        }
        add(.leftMouseUp) { [weak self] _ in
            guard let self, let d = self.down else { return }
            if self.dragging { self.emit(.drag(from: d, to: Self.mouse)) }
            self.down = nil
            self.dragging = false
        }
        add(.rightMouseDown) { [weak self] _ in
            let p = Self.mouse
            self?.flushTyping()
            self?.onPress?(p)
            self?.emit(.rightClick(p))
        }

        add(.keyDown) { [weak self] e in
            guard let self else { return }
            switch e.keyCode {
            case 36, 76: return self.emit(.submit) // Return, Enter
            case 48: return self.emit(.keys(Self.describe(e, key: "Tab")))
            case 53: return self.emit(.keys("Esc"))
            default: break
            }
            let mods = e.modifierFlags.intersection([.command, .control])
            if !mods.isEmpty {
                return self.emit(.keys(Self.describe(e, key: Self.keyName(e))))
            }
            // Plain typing: count it, report once they pause. The characters themselves are never read.
            self.typedKeys += 1
            self.typingTimer?.invalidate()
            self.typingTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: false) { [weak self] _ in
                guard let self, self.typedKeys > 0 else { return }
                let n = self.typedKeys
                self.typedKeys = 0
                self.emit(.typed(n))
            }
        }

        add(.scrollWheel) { [weak self] _ in
            guard let self else { return }
            self.scrollTimer?.invalidate()
            self.scrollTimer = Timer.scheduledTimer(withTimeInterval: 0.7, repeats: false) { [weak self] _ in
                self?.emit(.scrolled)
            }
        }
    }

    private func emit(_ e: UserEvent) {
        // Typing that hasn't paused yet still happened first: report it before what came after (Return, a click…).
        if case .typed = e {} else { flushTyping() }
        onEvent?(e)
    }

    private func flushTyping() {
        guard typedKeys > 0 else { return }
        typingTimer?.invalidate()
        let n = typedKeys
        typedKeys = 0
        onEvent?(.typed(n))
    }

    /// "⇧⌘S"-style name for a shortcut.
    private static func describe(_ e: NSEvent, key: String) -> String {
        let f = e.modifierFlags
        var s = ""
        if f.contains(.control) { s += "⌃" }
        if f.contains(.option) { s += "⌥" }
        if f.contains(.shift) { s += "⇧" }
        if f.contains(.command) { s += "⌘" }
        return s + key
    }

    private static func keyName(_ e: NSEvent) -> String {
        switch e.keyCode {
        case 49: return "Space"
        case 51: return "Delete"
        case 117: return "⌦"
        case 123: return "←"
        case 124: return "→"
        case 125: return "↓"
        case 126: return "↑"
        default:
            let c = e.charactersIgnoringModifiers ?? ""
            return c.isEmpty ? "key \(e.keyCode)" : c.uppercased()
        }
    }

    private func stop() {
        monitors.forEach(NSEvent.removeMonitor)
        monitors.removeAll()
        [clickTimer, typingTimer, scrollTimer].forEach { $0?.invalidate() }
        down = nil
        dragging = false
        typedKeys = 0
    }
}
