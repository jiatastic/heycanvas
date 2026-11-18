import AVFoundation
import Foundation
import Security

/// Which voice reads Claude's answers (menu "回答的声音").
enum VoiceEngine: String {
    case fish, system

    static let key = "ttsEngine"
    static var chosen: VoiceEngine {
        get { VoiceEngine(rawValue: UserDefaults.standard.string(forKey: key) ?? "") ?? .fish }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: key) }
    }
}

/// Secrets live in the login keychain, never in files or UserDefaults.
enum Keychain {
    private static let service = "local.canvas.app"

    static func get(_ account: String) -> String? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account, kSecReturnData as String: true]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    static func set(_ account: String, _ value: String?) {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account]
        SecItemDelete(q as CFDictionary)
        guard let value, !value.isEmpty else { return }
        var add = q
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(add as CFDictionary, nil)
    }
}

/// Reads Claude's answers out loud, sentence by sentence as they stream in.
/// Fish Audio when a key is set (streamed PCM, next sentences fetched while the current one plays);
/// otherwise, or if Fish fails, the best installed macOS voice.
final class Speaker: NSObject, AVSpeechSynthesizerDelegate, URLSessionDataDelegate {
    static let enabledKey = "speakAnswers"
    static var enabled: Bool {
        get { UserDefaults.standard.object(forKey: enabledKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: enabledKey) }
    }

    static let fishKeyAccount = "fish-audio"
    static let fishVoiceKey = "fishVoiceId"
    static let fishVoiceTitleKey = "fishVoiceTitle"
    static var fishKey: String? { Keychain.get(fishKeyAccount) }
    static var useFish: Bool { VoiceEngine.chosen == .fish && fishKey != nil }

    /// Fires when it starts talking and when it has nothing left to say (to pause / resume listening).
    var onSpeaking: ((Bool) -> Void)?
    /// A problem worth telling the user about (bad key, no credit).
    var onError: ((String) -> Void)?

    // MARK: state

    private final class Item {
        let text: String
        var task: URLSessionDataTask?
        var pending = Data() // bytes received while an earlier sentence is still playing
        var done = false
        var failed = false
        init(_ text: String) { self.text = text }
    }

    private var items: [Item] = []
    private var head = 0 // the sentence being played
    private var outstanding = 0 // buffers scheduled on the player, not yet played
    private var talking = false
    private var generation = 0
    private var systemQueued = 0
    private var systemHoldsHead = false // a failed Fish sentence is being read by the system voice

    private let synth = AVSpeechSynthesizer()
    private var voices: [String: AVSpeechSynthesisVoice] = [:]
    private lazy var session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)

    private let sampleRate = 24000.0
    private let audio = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private lazy var format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 1)!
    private var engineReady = false

    override init() {
        super.init()
        synth.delegate = self
    }

    var isSpeaking: Bool { talking }

    func say(_ text: String) {
        guard Self.enabled else { return }
        let clean = Self.speakable(text)
        guard !clean.isEmpty else { return }
        if Self.useFish {
            items.append(Item(clean))
            setTalking(true)
            pump()
        } else {
            sayWithSystem(clean)
        }
    }

    func stop() {
        generation += 1
        for item in items { item.task?.cancel() }
        items = []
        head = 0
        outstanding = 0
        systemHoldsHead = false
        if engineReady { player.stop() }
        synth.stopSpeaking(at: .immediate)
        systemQueued = 0
        setTalking(false)
    }

    // MARK: Fish Audio

    /// Keep up to 3 sentences in flight (Starter accounts allow 5 concurrent requests).
    private func pump() {
        guard let key = Self.fishKey else { return }
        let inFlight = items[head...].filter { $0.task != nil && !$0.done }.count
        var slots = 3 - inFlight
        for item in items[head...] where item.task == nil && slots > 0 {
            item.task = request(item.text, key: key)
            slots -= 1
        }
    }

    private func request(_ text: String, key: String) -> URLSessionDataTask {
        var req = URLRequest(url: URL(string: "https://api.fish.audio/v1/tts")!)
        req.httpMethod = "POST"
        req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        // Free model by default (Fish lists it at $0, fair use). `defaults write local.canvas.app fishModel s2.1-pro` for the paid one.
        req.setValue(UserDefaults.standard.string(forKey: "fishModel") ?? "s2.1-pro-free", forHTTPHeaderField: "model")
        var body: [String: Any] = [
            "text": text, "format": "pcm", "sample_rate": Int(sampleRate),
            "latency": "balanced", "chunk_length": 120, "normalize": true,
        ]
        let saved = UserDefaults.standard.string(forKey: Self.fishVoiceKey) ?? ""
        body["reference_id"] = saved.isEmpty ? Self.presets[0].id : saved
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        req.timeoutInterval = 20
        let task = session.dataTask(with: req)
        task.taskDescription = "\(generation)"
        task.resume()
        return task
    }

    private func item(for task: URLSessionTask) -> Item? {
        guard task.taskDescription == "\(generation)" else { return nil }
        return items.first { $0.task === task }
    }

    func urlSession(_ s: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        completionHandler(.allow) // errors arrive as a JSON body; checked on completion
    }

    func urlSession(_ s: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let item = item(for: dataTask) else { return }
        item.pending.append(data)
        if (dataTask.response as? HTTPURLResponse)?.statusCode == 200, items.firstIndex(where: { $0 === item }) == head {
            schedule(item, final: false)
        }
    }

    func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let item = item(for: task) else { return }
        let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
        if error != nil || status != 200 {
            item.failed = true
            let detail = (try? JSONSerialization.jsonObject(with: item.pending) as? [String: Any])?["message"] as? String
            let why = error?.localizedDescription ?? detail ?? "HTTP \(status)"
            Log.write("fish: failed (\(status)): \(why)")
            item.pending = Data()
            if status == 401 { onError?("Fish Audio 的 API Key 无效，先用系统声音。菜单 → 回答的声音 里可以重新填。") }
            if status == 402 { onError?("Fish Audio 余额不足，先用系统声音。") }
            if status == 401 || status == 402 { VoiceEngine.chosen = .system }
        }
        item.done = true
        if items.firstIndex(where: { $0 === item }) == head { advance() }
        pump()
    }

    /// Feed the head sentence's bytes to the player; when it has fully arrived, move on to the next one.
    private func advance() {
        while head < items.count, !systemHoldsHead {
            let item = items[head]
            if item.failed {
                // Don't skip a sentence: read it with the system voice, then carry on.
                systemHoldsHead = true
                sayWithSystem(item.text)
                return
            }
            schedule(item, final: item.done)
            guard item.done else { return }
            head += 1
        }
        finishIfIdle()
    }

    private func schedule(_ item: Item, final: Bool) {
        let usable = final ? item.pending.count & ~1 : item.pending.count & ~1
        // Small network chunks are fine, but don't schedule slivers: wait for ~60ms unless it's the end.
        guard usable >= (final ? 2 : Int(sampleRate * 0.06) * 2) else {
            if final { item.pending = Data() }
            return
        }
        let frames = usable / 2
        guard let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)) else { return }
        buf.frameLength = AVAudioFrameCount(frames)
        let out = buf.floatChannelData![0]
        item.pending.withUnsafeBytes { raw in
            let p = raw.bindMemory(to: Int16.self)
            for i in 0..<frames { out[i] = Float(Int16(littleEndian: p[i])) / 32768 }
        }
        item.pending.removeFirst(usable)
        if final { item.pending = Data() }
        startEngine()
        outstanding += 1
        let gen = generation
        player.scheduleBuffer(buf, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, gen == self.generation else { return }
                self.outstanding -= 1
                self.finishIfIdle()
            }
        }
        if !player.isPlaying { player.play() }
    }

    private func startEngine() {
        if !engineReady {
            audio.attach(player)
            audio.connect(player, to: audio.mainMixerNode, format: format)
            engineReady = true
        }
        if !audio.isRunning {
            do { try audio.start() } catch { Log.write("fish: audio engine failed: \(error.localizedDescription)") }
        }
    }

    private func finishIfIdle() {
        guard outstanding == 0, head >= items.count, !systemHoldsHead, systemQueued == 0 else { return }
        items = []
        head = 0
        setTalking(false)
    }

    // MARK: system voice

    private func sayWithSystem(_ text: String) {
        let u = AVSpeechUtterance(string: text)
        u.voice = voice(for: text)
        u.rate = AVSpeechUtteranceDefaultSpeechRate * 1.06
        u.postUtteranceDelay = 0.04
        systemQueued += 1
        setTalking(true)
        synth.speak(u)
    }

    private func voice(for text: String) -> AVSpeechSynthesisVoice? {
        let chinese = text.unicodeScalars.contains { (0x4E00...0x9FFF).contains($0.value) }
        let lang = chinese ? "zh-CN" : "en-US"
        if let v = voices[lang] { return v }
        let candidates = AVSpeechSynthesisVoice.speechVoices().filter { $0.language == lang }
        let best = candidates.max { $0.quality.rawValue < $1.quality.rawValue } ?? AVSpeechSynthesisVoice(language: lang)
        voices[lang] = best
        return best
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
        guard systemQueued > 0 else { return }
        systemQueued -= 1
        if systemHoldsHead {
            systemHoldsHead = false
            head += 1
            advance()
        } else {
            finishIfIdle()
        }
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) {}

    private func setTalking(_ on: Bool) {
        guard talking != on else { return }
        talking = on
        onSpeaking?(on)
    }

    /// What a person would read aloud: no Markdown marks, no code fences, no bare URLs.
    static func speakable(_ text: String) -> String {
        var s = text
        s = s.replacingOccurrences(of: #"https?://\S+"#, with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: #"[*_`#>|]+"#, with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: #"\[([^\]]*)\]\([^)]*\)"#, with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: #"^\s*[-•]\s+"#, with: "", options: .regularExpression)
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: voice choice

    /// Assistant-style voices from Fish's library (clear Mandarin, handle English words). The most used public
    /// voices are clones of real people, so never pick by popularity.
    static let presets: [(id: String, title: String)] = [
        ("74c6aba5cbf94a15bbdc547ffce5cb38", "语彤（女）"),
        ("5d29a99739c14d4ca3e4fe42193105b2", "梓轩（男）"),
        ("e98fa6cdad6946bf8d9bb8f9cb8c2532", "冰冰（女）"),
        ("d675c275d1d44e57b4ef3840c5a23209", "浩然（男）"),
    ]

    static func pickDefaultVoice(done: @escaping (String?) -> Void) {
        let v = presets[0]
        UserDefaults.standard.set(v.id, forKey: fishVoiceKey)
        UserDefaults.standard.set(v.title, forKey: fishVoiceTitleKey)
        done(v.title)
    }
}
