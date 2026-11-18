import AppKit
import ScreenCaptureKit
import Vision

/// Words currently on screen (OCR), handed to Whisper as a prompt so names and terms the user can see
/// ("Uber Eats", "Ribeye", "Grocery") are recognized correctly. Aqua Voice and VoiceInk do the same.
/// Runs when the user starts speaking; the sentence takes longer than this does.
enum ScreenVocabulary {
    static func capture(screen: NSScreen, done: @escaping ([String]) -> Void) {
        Task {
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                let displayID = (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
                guard let display = content.displays.first(where: { $0.displayID == displayID }) ?? content.displays.first else { return done([]) }
                let ours = content.applications.filter { $0.processID == ProcessInfo.processInfo.processIdentifier }
                let config = SCStreamConfiguration()
                config.width = display.width // 1x is plenty for OCR and keeps it fast
                config.height = display.height
                config.showsCursor = false
                let image = try await SCScreenshotManager.captureImage(
                    contentFilter: SCContentFilter(display: display, excludingApplications: ours, exceptingWindows: []),
                    configuration: config)
                let request = VNRecognizeTextRequest()
                request.recognitionLevel = .fast
                request.usesLanguageCorrection = false
                request.recognitionLanguages = ["zh-Hans", "en-US"]
                try VNImageRequestHandler(cgImage: image).perform([request])
                let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
                DispatchQueue.main.async { done(terms(from: lines)) }
            } catch {
                DispatchQueue.main.async { done([]) }
            }
        }
    }

    /// Names and terms worth biasing towards: capitalized / mixed-case Latin words and short CJK phrases.
    static func terms(from lines: [String]) -> [String] {
        var seen = Set<String>()
        var picked: [String] = []
        let common: Set<String> = ["The", "And", "For", "With", "You", "Your", "This", "That", "From", "All", "New", "More", "Home", "Search", "Settings", "Help", "File", "Edit", "View", "Window"]
        for line in lines {
            for raw in line.components(separatedBy: CharacterSet(charactersIn: " ·|,;:()[]{}<>\"'/\\•—–!?。，、；：（）【】「」")) {
                let t = raw.trimmingCharacters(in: .punctuationCharacters.union(.whitespaces))
                guard t.count >= 2, t.count <= 24, !common.contains(t), !t.allSatisfy(\.isNumber) else { continue }
                let cjk = t.unicodeScalars.contains { (0x4E00...0x9FFF).contains($0.value) }
                let properLatin = t.first?.isUppercase == true || t.dropFirst().contains(where: \.isUppercase)
                guard (cjk && t.count <= 8) || (properLatin && t.count >= 3) else { continue }
                if seen.insert(t.lowercased()).inserted { picked.append(t) }
                if picked.count >= 40 { return picked }
            }
        }
        return picked
    }
}
