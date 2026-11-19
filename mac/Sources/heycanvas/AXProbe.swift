import ApplicationServices
import CoreGraphics

/// Reads what's under a point, or what has focus, straight from macOS accessibility (heycanvas's own grant).
/// Used while an author records a tutorial: "the author clicked the 「存储」 button", "typed into 「名称」".
/// Fast (a few ms), so it runs at the moment of the click, before the app reacts.
enum AXProbe {
    /// Roles a person means when they click: a label inside a button belongs to the button.
    private static let actionable: Set<String> = [
        "AXButton", "AXLink", "AXMenuItem", "AXMenuBarItem", "AXMenuButton", "AXCheckBox", "AXRadioButton",
        "AXPopUpButton", "AXComboBox", "AXTextField", "AXTextArea", "AXSearchField", "AXTab", "AXCell", "AXRow",
        "AXDisclosureTriangle", "AXSlider", "AXIncrementor", "AXSwitch", "AXToggle", "AXDockItem",
    ]

    /// The element under a global top-left point, described; nil without Accessibility or over nothing.
    static func element(at p: CGPoint) -> [String: Any]? {
        guard AXIsProcessTrusted() else { return nil }
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &hit) == .success, var el = hit else { return nil }
        // Climb from a label or icon to the control it belongs to (at most a few levels).
        var probe: AXUIElement? = el
        for _ in 0..<4 {
            guard let cur = probe else { break }
            if actionable.contains(string(cur, kAXRoleAttribute) ?? "") {
                el = cur
                break
            }
            probe = parent(cur)
        }
        return describe(el)
    }

    /// The focused element (the field being typed into), described.
    static func focused() -> [String: Any]? {
        guard AXIsProcessTrusted() else { return nil }
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute as CFString, &value) == .success,
              let v = value, CFGetTypeID(v) == AXUIElementGetTypeID()
        else { return nil }
        return describe(v as! AXUIElement)
    }

    private static func describe(_ el: AXUIElement) -> [String: Any] {
        var out: [String: Any] = [:]
        let role = string(el, kAXRoleAttribute) ?? ""
        let subrole = string(el, kAXSubroleAttribute) ?? ""
        out["role"] = role
        if !subrole.isEmpty { out["subrole"] = subrole }
        let secure = subrole == "AXSecureTextField"
        if secure { out["secure"] = true }
        let isField = ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"].contains(role)
        // What it's called on screen: its title, else its description, else a static text's value, else its placeholder.
        let label = [string(el, kAXTitleAttribute), string(el, kAXDescriptionAttribute),
                     isField ? nil : string(el, kAXValueAttribute), string(el, kAXPlaceholderValueAttribute), string(el, kAXHelpAttribute)]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty }
        if let label { out["label"] = String(label.prefix(80)) }
        // A field's contents only when it's not a password field, and short.
        if isField, !secure, let v = string(el, kAXValueAttribute) { out["value"] = String(v.prefix(200)) }
        if let f = frame(el) { out["frame"] = ["x": f.minX, "y": f.minY, "w": f.width, "h": f.height] }
        return out
    }

    private static func string(_ el: AXUIElement, _ attr: String) -> String? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, attr as CFString, &value) == .success else { return nil }
        if let s = value as? String { return s }
        if let n = value as? NSNumber { return n.stringValue }
        return nil
    }

    private static func parent(_ el: AXUIElement) -> AXUIElement? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, kAXParentAttribute as CFString, &value) == .success,
              let v = value, CFGetTypeID(v) == AXUIElementGetTypeID()
        else { return nil }
        return (v as! AXUIElement)
    }

    /// Global top-left frame.
    private static func frame(_ el: AXUIElement) -> CGRect? {
        var pos: CFTypeRef?, size: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &pos) == .success,
              AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &size) == .success,
              let pv = pos, let sv = size
        else { return nil }
        var p = CGPoint.zero, s = CGSize.zero
        guard AXValueGetValue(pv as! AXValue, .cgPoint, &p), AXValueGetValue(sv as! AXValue, .cgSize, &s) else { return nil }
        return CGRect(origin: p, size: s)
    }
}
