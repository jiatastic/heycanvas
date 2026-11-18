import Foundation

/// Local speech-to-text: whisper.cpp's whisper-server (Metal), kept running with the model loaded.
/// Auto-detects the language, so Chinese, English and mixed speech all work.
/// Install: `brew install whisper-cpp` + a model in ~/Library/Application Support/Canvas/models.
final class Whisper {
    static let shared = Whisper()

    private var process: Process?
    private var port = 0
    private(set) var ready = false

    private static let modelDir = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/Canvas/models")
    /// Names the vocabulary Whisper should expect; also nudges Chinese towards simplified characters.
    private static let prompt = "Claude, Claude Code, Codex, Canvas, MCP, GitHub, Slack. 以下是普通话或英文的句子。"

    private static func binary() -> String? {
        ["/opt/homebrew/bin/whisper-server", "/usr/local/bin/whisper-server"].first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    private static func model() -> URL? {
        let preferred = ["ggml-large-v3-turbo-q5_0.bin", "ggml-large-v3-turbo.bin", "ggml-large-v3-turbo-q8_0.bin", "ggml-small.bin", "ggml-base.bin"]
        return preferred.map { modelDir.appendingPathComponent($0) }.first { FileManager.default.fileExists(atPath: $0.path) }
    }

    func start() {
        guard process == nil else { return }
        guard let bin = Self.binary(), let model = Self.model() else {
            Log.write("whisper: not installed (brew install whisper-cpp + model); using Apple speech")
            return
        }
        Self.sweepOrphans()

        port = Int.random(in: 21000...29000)
        let p = Process()
        p.executableURL = URL(fileURLWithPath: bin)
        var args = ["-m", model.path, "--host", "127.0.0.1", "--port", String(port), "-l", "auto",
                    "-bs", "1", "-bo", "1", "-nf", "--prompt", Self.prompt]
        // Silero VAD drops silence before decoding: no made-up "Thank you." on quiet clips (VoiceInk does the same).
        let vad = Self.modelDir.appendingPathComponent("ggml-silero-v6.2.0.bin")
        if FileManager.default.fileExists(atPath: vad.path) { args += ["--vad", "-vm", vad.path, "-vsd", "300", "-vp", "120"] }
        p.arguments = args
        p.qualityOfService = .userInitiated
        // Its own log, to tell queueing from encode/decode time when it's slow.
        let logURL = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/Canvas-whisper.log")
        if !FileManager.default.fileExists(atPath: logURL.path) { FileManager.default.createFile(atPath: logURL.path, contents: nil) }
        if let h = try? FileHandle(forWritingTo: logURL) {
            h.seekToEndOfFile()
            p.standardOutput = h
            p.standardError = h
        }
        p.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async {
                guard let self, self.process === proc else { return }
                Log.write("whisper: server exited (\(proc.terminationStatus)), restarting")
                self.process = nil
                self.ready = false
                DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.start() }
            }
        }
        do {
            try p.run()
            process = p
            Log.write("whisper: starting \(model.lastPathComponent) on :\(port)")
            warmUp(attempt: 0)
        } catch {
            Log.write("whisper: failed to start: \(error.localizedDescription)")
        }
    }

    func stop() {
        let p = process
        process = nil
        ready = false
        p?.terminate()
        Self.sweepOrphans()
    }

    /// A Canvas that was killed hard can leave its server behind (~600MB each).
    static func sweepOrphans() {
        let sweep = Process()
        sweep.executableURL = URL(fileURLWithPath: "/usr/bin/pkill")
        sweep.arguments = ["-f", "whisper-server -m \(modelDir.path)"]
        try? sweep.run()
        sweep.waitUntilExit()
    }

    static let ctxSizes = [256, 512, 768, 1024, 1500]

    /// Bundled 16 kHz mono 16-bit WAV of a short spoken sentence (made by scripts/build.sh with `say`).
    private static let warmupClip: [Float] = {
        guard let url = Bundle.main.url(forResource: "warmup", withExtension: "wav"),
              let data = try? Data(contentsOf: url), data.count > 44 else { return [Float](repeating: 0, count: 16000) }
        return data.dropFirst(44).withUnsafeBytes { raw in
            raw.bindMemory(to: Int16.self).map { Float($0) / 32768 }
        }
    }()
    private var warmCtx = 256

    /// Wait for the server, then compile every encoder size once so no real question pays for it.
    private func warmUp(attempt: Int, sizes: ArraySlice<Int> = ctxSizes[...]) {
        guard process != nil, attempt < 60, let size = sizes.first else {
            if sizes.isEmpty {
                ready = true
                Log.write("whisper: ready")
            }
            return
        }
        warmCtx = size
        // Real speech: silence or noise would be skipped by the VAD and compile nothing.
        transcribe(Self.warmupClip, force: true) { [weak self] text in
            guard let self else { return }
            if text == nil {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.warmUp(attempt: attempt + 1, sizes: sizes) }
            } else {
                self.warmUp(attempt: attempt, sizes: sizes.dropFirst())
            }
        }
    }

    /// 16 kHz mono samples → text (nil on failure). Called back on the main queue.
    func transcribe(_ samples: [Float], language: String? = nil, vocabulary: [String] = [], force: Bool = false, done: @escaping (String?) -> Void) {
        guard ready || force, process != nil, let url = URL(string: "http://127.0.0.1:\(port)/inference") else {
            done(nil)
            return
        }
        let seconds = Double(samples.count) / 16000
        // Encoder window sized to the clip (1500 = 30s): a short sentence encodes several times faster.
        // Snapped to a few sizes, each compiled once at launch: an unseen size costs ~2s of GPU shader compiling.
        let needed = Int((seconds / 30 * 1500).rounded(.up)) + 96
        let ctx = force ? warmCtx : (Self.ctxSizes.first { $0 >= needed } ?? 1500)
        let boundary = "canvas-\(UUID().uuidString)"
        var body = Data()
        func field(_ name: String, _ value: String) {
            body.append("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".data(using: .utf8)!)
        }
        field("response_format", "text")
        field("audio_ctx", String(ctx))
        if let language { field("language", language) } // skips detection: one encoder pass instead of two
        if !vocabulary.isEmpty {
            // What's on screen right now: names the user is likely to say. Whisper's prompt is ~224 tokens; stay well under.
            var terms = ""
            for t in vocabulary where terms.count + t.count < 260 { terms += (terms.isEmpty ? "" : ", ") + t }
            field("prompt", "\(Self.prompt) On screen: \(terms).")
        }
        body.append("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.wav\"\r\nContent-Type: audio/wav\r\n\r\n".data(using: .utf8)!)
        body.append(Self.wav(samples))
        body.append("\r\n--\(boundary)--\r\n".data(using: .utf8)!)

        var req = URLRequest(url: url, timeoutInterval: 30)
        req.httpMethod = "POST"
        req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        let started = Date()
        URLSession.shared.uploadTask(with: req, from: body) { data, response, _ in
            let ok = (response as? HTTPURLResponse)?.statusCode == 200
            let text = ok ? data.flatMap { String(data: $0, encoding: .utf8) }.map(Self.clean) : nil
            DispatchQueue.main.async {
                if !force { Log.write(String(format: "whisper: %.1fs audio → %.2fs, %d chars", seconds, Date().timeIntervalSince(started), text?.count ?? -1)) }
                done(text)
            }
        }.resume()
    }

    /// Whisper's habits on silence/noise: bracketed tags and stock subtitle lines.
    private static func clean(_ raw: String) -> String {
        var t = raw.replacingOccurrences(of: #"\[[^\]]*\]|\([^)]*\)"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let junk = ["Thank you.", "Thanks for watching!", "Thank you for watching.", "you", "字幕由Amara.org社区提供", "请不吝点赞 订阅 转发 打赏支持明镜与点点栏目", "謝謝觀看", "谢谢观看。"]
        if junk.contains(t) { t = "" }
        return t
    }

    static func wav(_ samples: [Float]) -> Data {
        var d = Data()
        func u32(_ v: UInt32) { var x = v.littleEndian; d.append(Data(bytes: &x, count: 4)) }
        func u16(_ v: UInt16) { var x = v.littleEndian; d.append(Data(bytes: &x, count: 2)) }
        let bytes = UInt32(samples.count * 2)
        d.append("RIFF".data(using: .ascii)!); u32(36 + bytes); d.append("WAVE".data(using: .ascii)!)
        d.append("fmt ".data(using: .ascii)!); u32(16); u16(1); u16(1); u32(16000); u32(32000); u16(2); u16(16)
        d.append("data".data(using: .ascii)!); u32(bytes)
        var pcm = [Int16](repeating: 0, count: samples.count)
        for (i, s) in samples.enumerated() { pcm[i] = Int16(max(-1, min(1, s)) * 32767) }
        pcm.withUnsafeBufferPointer { d.append(Data(buffer: $0)) }
        return d
    }
}
