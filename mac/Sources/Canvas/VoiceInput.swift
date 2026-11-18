import AVFoundation
import CoreAudio
import Speech

/// Speech in, two ways:
/// - push-to-talk: while ⌃⌥ is held (start / stop)
/// - voice mode: always listening (tap ⌃⌥). Our own voice-activity detection finds each sentence
///   (≈1.5s of quiet ends it); paused while Claude answers or speaks, so it doesn't hear itself.
/// Each recorded sentence is transcribed in one go by local Whisper (auto language: Chinese, English,
/// mixed), or by Apple's recognizer from a file when Whisper isn't installed.
final class VoiceInput {
    var onLevel: ((Float) -> Void)?
    /// Short status while working ("" = nothing to show).
    var onPartial: ((String) -> Void)?
    /// Voice mode: the user finished a sentence.
    var onUtterance: ((String) -> Void)?
    /// The user started talking (push-to-talk start, or speech detected in voice mode): a good moment to read the screen.
    var onSpeechStart: (() -> Void)?
    /// Terms visible on screen, set by the overlay; used as Whisper's prompt.
    var vocabulary: [String] = []

    private enum Mode { case idle, push, continuous }
    private var mode: Mode = .idle
    private var continuousWanted = false
    private var continuousPaused = false

    /// A fresh engine per recording: reusing one after switching the input device kept the old device's
    /// format, and installTap then threw (crash on entering voice mode with AirPods connected).
    private var engine = AVAudioEngine()
    private var converter: AVAudioConverter?
    private let target = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!

    // recording state (main thread)
    private var pcm: [Float] = []           // the sentence being recorded
    private var preRoll: [Float] = []       // last ~0.4s before speech started (voice mode)
    private var speaking = false
    private var voiced = 0                  // samples above the speech threshold
    private var lastVoice = Date()
    private var noiseFloor: Float = 0.004
    private var lastLevel = Date.distantPast

    static func requestPermissions() {
        if SFSpeechRecognizer.authorizationStatus() == .notDetermined {
            SFSpeechRecognizer.requestAuthorization { status in Log.write("speech recognition: \(status.rawValue)") }
        }
        if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
            AVCaptureDevice.requestAccess(for: .audio) { ok in Log.write("microphone: \(ok)") }
        }
    }

    private var micAllowed: Bool { AVCaptureDevice.authorizationStatus(for: .audio) == .authorized }

    /// Chosen in the menu bar ("语音语言"); nil = auto-detect (Whisper) / system language (Apple).
    static let localeKey = "speechLocale"
    static var chosenLocale: String? {
        get { UserDefaults.standard.string(forKey: localeKey) }
        set { UserDefaults.standard.set(newValue, forKey: localeKey) }
    }

    /// Push-to-talk keeps everything ≥0.15s (no loudness gate: quiet speech and AirPods were being dropped);
    /// Whisper's Silero VAD takes care of silence.
    var heardSomething: Bool { pcm.count >= 16000 * 15 / 100 }

    /// Menu: "内置麦克风（推荐）" vs "跟随系统". Built-in avoids AirPods switching to their call mode,
    /// which eats the first half second and makes music sound bad while listening.
    static let micKey = "preferBuiltInMic"
    static var preferBuiltInMic: Bool {
        get { UserDefaults.standard.object(forKey: micKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: micKey) }
    }

    private static func builtInMic() -> AudioDeviceID? {
        var addr = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size) == noErr else { return nil }
        var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &ids) == noErr else { return nil }
        for id in ids {
            var transport: UInt32 = 0
            var tsize = UInt32(MemoryLayout<UInt32>.size)
            var taddr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyTransportType, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
            guard AudioObjectGetPropertyData(id, &taddr, 0, nil, &tsize, &transport) == noErr, transport == kAudioDeviceTransportTypeBuiltIn else { continue }
            var saddr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreams, mScope: kAudioDevicePropertyScopeInput, mElement: kAudioObjectPropertyElementMain)
            var ssize: UInt32 = 0
            if AudioObjectGetPropertyDataSize(id, &saddr, 0, nil, &ssize) == noErr, ssize > 0 { return id }
        }
        return nil
    }

    // MARK: - Voice mode

    func setVoiceMode(_ on: Bool) {
        continuousWanted = on
        Log.write("voice mode \(on ? "on" : "off")")
        refreshContinuous()
    }

    func setPaused(_ paused: Bool) {
        guard continuousPaused != paused else { return }
        continuousPaused = paused
        refreshContinuous()
    }

    private func refreshContinuous() {
        let want = continuousWanted && !continuousPaused
        if want, mode == .idle { begin(.continuous) }
        else if !want, mode == .continuous { teardown() }
    }

    // MARK: - Push-to-talk

    func start() {
        if mode == .continuous { teardown() }
        guard mode == .idle else { return }
        begin(.push)
    }

    func stop(_ done: @escaping (String) -> Void) {
        guard mode == .push else {
            done("")
            return
        }
        // Keep recording a moment after release: people let go as they say the last word.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            guard let self, self.mode == .push else {
                done("")
                return
            }
            let audio = self.pcm
            let enough = self.heardSomething
            self.teardown()
            guard enough else {
                done("")
                self.refreshContinuous()
                return
            }
            self.onPartial?("…")
            self.transcribe(audio) { [weak self] text in
                self?.onPartial?("")
                done(text)
                self?.refreshContinuous()
            }
        }
    }

    func cancel() {
        guard mode == .push else { return }
        teardown()
        refreshContinuous()
    }

    // MARK: - Audio

    private func begin(_ m: Mode) {
        guard micAllowed else {
            Log.write("voice: microphone not allowed")
            return
        }
        // Built-in mic if preferred and it actually takes; otherwise the system default. Never a mismatched tap.
        var picked: (AVAudioInputNode, AVAudioFormat, AVAudioConverter)?
        for useBuiltIn in Self.preferBuiltInMic ? [true, false] : [false] {
            engine = AVAudioEngine()
            let input = engine.inputNode
            if useBuiltIn {
                guard let mic = Self.builtInMic() else { continue }
                do {
                    try input.auAudioUnit.setDeviceID(mic)
                } catch {
                    Log.write("voice: couldn't select built-in mic: \(error.localizedDescription)")
                    continue
                }
                engine.reset() // re-read formats from the newly selected device
            }
            let format = input.outputFormat(forBus: 0)
            let hardware = input.inputFormat(forBus: 0)
            // installTap raises an Objective-C exception (uncatchable here) on a mismatched format: check first.
            if format.sampleRate > 0, format.channelCount > 0, format.sampleRate == hardware.sampleRate,
               let conv = AVAudioConverter(from: format, to: target) {
                picked = (input, format, conv)
                if useBuiltIn != Self.preferBuiltInMic || !useBuiltIn { Log.write("voice: using the system default mic (\(Int(format.sampleRate))Hz)") }
                break
            }
            Log.write("voice: \(useBuiltIn ? "built-in" : "default") mic format unusable (tap \(format.sampleRate)Hz, device \(hardware.sampleRate)Hz)")
        }
        guard let (input, format, conv) = picked else {
            Log.write("voice: no usable microphone; skipping")
            return
        }
        converter = conv
        resetRecording()
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            guard let self, let conv = self.converter else { return }
            let cap = AVAudioFrameCount(Double(buffer.frameLength) * 16000 / format.sampleRate + 32)
            guard let out = AVAudioPCMBuffer(pcmFormat: self.target, frameCapacity: cap) else { return }
            var fed = false
            var err: NSError?
            conv.convert(to: out, error: &err) { _, status in
                if fed {
                    status.pointee = .noDataNow
                    return nil
                }
                fed = true
                status.pointee = .haveData
                return buffer
            }
            guard let ch = out.floatChannelData?[0] else { return }
            let samples = Array(UnsafeBufferPointer(start: ch, count: Int(out.frameLength)))
            DispatchQueue.main.async { self.consume(samples) }
        }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            Log.write("voice: audio engine failed: \(error.localizedDescription)")
            input.removeTap(onBus: 0)
            return
        }
        mode = m
        if m == .push { onSpeechStart?() }
        Log.write("voice: listening (\(m == .push ? "hold" : "voice mode"), \(SpeechEngine.chosen == .senseVoice && SenseVoiceRunner.shared.ready ? "sensevoice" : Whisper.shared.ready ? "whisper" : "apple"))")
    }

    private func consume(_ samples: [Float]) {
        guard mode != .idle, !samples.isEmpty else { return }
        var sum: Float = 0
        for s in samples { sum += s * s }
        let rms = (sum / Float(samples.count)).squareRoot()
        emitLevel(rms)

        // Speech = clearly above the room's noise floor (which we keep learning while it's quiet).
        let threshold = max(0.012, noiseFloor * 3.5)
        let loud = rms > threshold
        if loud {
            voiced += samples.count
            lastVoice = Date()
        }

        if mode == .push {
            pcm += samples
            return
        }

        // voice mode: wait for speech, record it, end after a pause
        if !speaking {
            if !loud { noiseFloor = noiseFloor * 0.97 + rms * 0.03 }
            preRoll += samples
            if preRoll.count > 6400 { preRoll.removeFirst(preRoll.count - 6400) } // 0.4s
            if loud {
                speaking = true
                onSpeechStart?()
                pcm = preRoll
                voiced = samples.count
                onPartial?("")
            }
            return
        }
        pcm += samples
        let quiet = Date().timeIntervalSince(lastVoice)
        let tooLong = pcm.count > 16000 * 28
        if quiet > 1.5 || tooLong {
            let audio = pcm
            let enough = voiced > 16000 * 3 / 10 // 0.3s of actual voice, not a cough or a click
            resetRecording()
            guard enough else { return }
            onPartial?("…")
            transcribe(audio) { [weak self] text in
                guard let self else { return }
                self.onPartial?("")
                if !text.isEmpty {
                    Log.write("voice mode: utterance, \(text.count) chars")
                    self.onUtterance?(text)
                }
            }
        }
    }

    private func resetRecording() {
        pcm = []
        preRoll = []
        speaking = false
        voiced = 0
        lastVoice = Date()
    }

    private func teardown() {
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        converter = nil
        resetRecording()
        mode = .idle
        onLevel?(0)
    }

    private func emitLevel(_ rms: Float) {
        let now = Date()
        guard now.timeIntervalSince(lastLevel) > 0.05 else { return }
        lastLevel = now
        onLevel?(min(1, rms * 10))
    }

    // MARK: - Transcription

    private func transcribe(_ audio: [Float], done: @escaping (String) -> Void) {
        if SpeechEngine.chosen == .senseVoice, SenseVoiceRunner.shared.ready {
            SenseVoiceRunner.shared.transcribe(audio, locale: Self.chosenLocale) { [weak self] text in
                if let text { done(text) }
                else { self?.appleTranscribe(audio, done: done) }
            }
            return
        }
        if Whisper.shared.ready {
            let lang = Self.chosenLocale.map { String($0.prefix(2)) }
            Whisper.shared.transcribe(audio, language: lang, vocabulary: vocabulary) { [weak self] text in
                if let text { done(text) }
                else { self?.appleTranscribe(audio, done: done) }
            }
        } else {
            appleTranscribe(audio, done: done)
        }
    }

    /// Fallback: Apple's recognizer on the recorded sentence.
    private func appleTranscribe(_ audio: [Float], done: @escaping (String) -> Void) {
        var ids: [String] = []
        if let chosen = Self.chosenLocale { ids.append(chosen) }
        ids += Locale.preferredLanguages + ["zh-CN", "en-US"]
        guard SFSpeechRecognizer.authorizationStatus() == .authorized,
              let recognizer = ids.lazy.compactMap({ SFSpeechRecognizer(locale: Locale(identifier: $0)) }).first(where: { $0.isAvailable })
        else {
            done("")
            return
        }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("canvas-\(UUID().uuidString).wav")
        do { try Whisper.wav(audio).write(to: url) } catch {
            done("")
            return
        }
        let req = SFSpeechURLRecognitionRequest(url: url)
        req.shouldReportPartialResults = false
        var finished = false
        recognizer.recognitionTask(with: req) { result, error in
            guard !finished, result?.isFinal == true || error != nil else { return }
            finished = true
            try? FileManager.default.removeItem(at: url)
            let text = result?.bestTranscription.formattedString ?? ""
            DispatchQueue.main.async { done(text) }
        }
    }
}
