import CoreGraphics
import Foundation

/// Watches for ⌃⌥ held on its own (push-to-draw). Listen-only CGEvent tap: it never blocks or
/// changes events, but it needs the Input Monitoring permission.
///
/// - onStart: ⌃⌥ went down with no other modifiers
/// - onEnd(seconds): both released, and nothing else happened in between
/// - onCancel: another key or modifier joined (it was a shortcut like ⌃⌥C, not for us)
final class HoldKeyMonitor {
    var onStart: (() -> Void)?
    var onEnd: ((TimeInterval) -> Void)?
    var onCancel: (() -> Void)?
    /// Teaching mode only: where the user clicked / that they pressed Return (global top-left coords).
    /// The tap is listen-only, so the click still goes to the app as usual.
    var onMouseDown: ((CGPoint) -> Void)?
    var onReturn: (() -> Void)?
    var watchUser = false

    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private var holding = false
    private var cancelled = false
    private var startedAt = Date()

    var isRunning: Bool { tap != nil }

    /// Returns false when the permission is missing.
    @discardableResult
    func start() -> Bool {
        if tap != nil { return true }
        let mask = (1 << CGEventType.flagsChanged.rawValue) | (1 << CGEventType.keyDown.rawValue) | (1 << CGEventType.leftMouseDown.rawValue)
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .listenOnly,
            eventsOfInterest: CGEventMask(mask),
            callback: { _, type, event, refcon in
                if let refcon {
                    Unmanaged<HoldKeyMonitor>.fromOpaque(refcon).takeUnretainedValue().handle(type, event)
                }
                return Unmanaged.passUnretained(event)
            },
            userInfo: Unmanaged.passUnretained(self).toOpaque()
        ) else { return false }

        self.tap = tap
        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        self.source = source
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        return true
    }

    func stop() {
        if let tap {
            CGEvent.tapEnable(tap: tap, enable: false)
            if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
            CFMachPortInvalidate(tap)
        }
        tap = nil
        source = nil
        holding = false
    }

    private func handle(_ type: CGEventType, _ event: CGEvent) {
        switch type {
        case .tapDisabledByTimeout, .tapDisabledByUserInput:
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }

        case .leftMouseDown:
            if watchUser {
                let p = event.location
                DispatchQueue.main.async { self.onMouseDown?(p) }
            }

        case .keyDown:
            if watchUser, event.getIntegerValueField(.keyboardEventKeycode) == 36 {
                DispatchQueue.main.async { self.onReturn?() }
            }
            if holding, !cancelled {
                cancelled = true
                onCancel?()
            }

        case .flagsChanged:
            let f = event.flags
            let ctrlOpt = f.contains(.maskControl) && f.contains(.maskAlternate)
            let other = f.contains(.maskCommand) || f.contains(.maskShift)
            if holding {
                if other, !cancelled {
                    cancelled = true
                    onCancel?()
                }
                if !ctrlOpt {
                    holding = false
                    if !cancelled { onEnd?(Date().timeIntervalSince(startedAt)) }
                }
            } else if ctrlOpt, !other {
                holding = true
                cancelled = false
                startedAt = Date()
                onStart?()
            }

        default:
            break
        }
    }
}
