import AppKit
import Carbon

/// A system-wide shortcut (Carbon RegisterEventHotKey: works in every app and needs no permission).
final class HotKey {
    private static var handlers: [UInt32: () -> Void] = [:]
    private static var installed = false
    private static var nextId: UInt32 = 1
    private let id: UInt32
    private var ref: EventHotKeyRef?
    let registered: Bool

    /// keyCode: a kVK_ constant; modifiers: Carbon flags (cmdKey, optionKey, controlKey, shiftKey).
    init(keyCode: Int, modifiers: Int, handler: @escaping () -> Void) {
        Self.installOnce()
        let id = Self.nextId
        Self.nextId += 1
        self.id = id
        Self.handlers[id] = handler
        let hotKeyId = EventHotKeyID(signature: OSType(0x6863_7673), id: id)  // 'hcvs'
        let status = RegisterEventHotKey(UInt32(keyCode), UInt32(modifiers), hotKeyId, GetApplicationEventTarget(), 0, &ref)
        registered = status == noErr
        if !registered { Log.write("hotkey \(keyCode) not registered (\(status)): another app may use it") }
    }

    deinit {
        Self.handlers.removeValue(forKey: id)
        if let ref { UnregisterEventHotKey(ref) }
    }

    private static func installOnce() {
        guard !installed else { return }
        installed = true
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
            var id = EventHotKeyID()
            GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
            DispatchQueue.main.async { HotKey.handlers[id.id]?() }
            return noErr
        }, 1, &spec, nil, nil)
    }
}

/// Detects a crisp double-tap of ⌥ (Option) across every app with zero Accessibility permission.
/// Cancels automatically if any other modifier, key press (like ⌥← or ⌥D), mouse click, or long hold occurs.
final class DoubleTapOption {
    private let handler: () -> Void
    private var timer: Timer?

    private var isDown = false
    private var downTime: CFTimeInterval = 0
    private var tainted = false
    private var lastTapUpTime: CFTimeInterval = 0

    private let maxTapDuration: CFTimeInterval = 0.24
    private let maxTapGap: CFTimeInterval = 0.30

    init(handler: @escaping () -> Void) {
        self.handler = handler
        let t = Timer(timeInterval: 1.0 / 50.0, repeats: true) { [weak self] _ in self?.tick() }
        t.tolerance = 0.004
        RunLoop.main.add(t, forMode: .common)
        self.timer = t
    }

    deinit {
        timer?.invalidate()
    }

    func cancel() {
        tainted = true
        lastTapUpTime = 0
    }

    private func tick() {
        let raw = CGEventSource.flagsState(.combinedSessionState)
        let opt = raw.contains(.maskAlternate)
        let otherMod = raw.contains(.maskCommand) || raw.contains(.maskControl) || raw.contains(.maskShift)
        let now = CFAbsoluteTimeGetCurrent()

        if otherMod {
            tainted = true
            lastTapUpTime = 0
            isDown = opt
            return
        }

        if opt && !isDown {
            isDown = true
            downTime = now
            tainted = false
            if lastTapUpTime > 0 {
                let sinceKey = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown)
                let sinceMouse = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .leftMouseDown)
                let gap = now - lastTapUpTime
                if sinceKey < gap || sinceMouse < gap {
                    lastTapUpTime = 0
                }
            }
            return
        }

        if opt && isDown {
            if !tainted {
                let held = now - downTime
                let sinceKey = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown)
                let sinceMouse = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .leftMouseDown)
                if held > maxTapDuration || sinceKey < held || sinceMouse < held || NSEvent.pressedMouseButtons != 0 {
                    tainted = true
                    lastTapUpTime = 0
                }
            }
            return
        }

        if !opt && isDown {
            isDown = false
            let held = now - downTime
            let sinceKey = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown)
            let sinceMouse = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .leftMouseDown)
            if tainted || held > maxTapDuration || sinceKey < held || sinceMouse < held {
                tainted = false
                lastTapUpTime = 0
                return
            }

            if lastTapUpTime > 0 && (downTime - lastTapUpTime) <= maxTapGap {
                lastTapUpTime = 0
                handler()
            } else {
                lastTapUpTime = now
            }
        }
    }
}
