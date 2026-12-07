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
