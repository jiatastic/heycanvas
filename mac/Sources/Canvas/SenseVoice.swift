@preconcurrency import CoreML
import Accelerate
import Foundation

/// Local speech-to-text with SenseVoiceSmall on the Apple Neural Engine.
/// Non-autoregressive (one pass, no hallucination loops), auto-detects language, strongest open model
/// on mixed Chinese/English. Uses the CoreML export from FluidInference/sensevoice-small-coreml:
///   preprocessor (CPU): waveform → [1, T, 560] LFR fbank features
///   encoder (ANE, int8): features → CTC logits; greedy CTC decode here.
/// Pipeline follows FluidAudio's SenseVoiceManager (Apache-2.0), without the package.
final class SenseVoice {
    static let modelDir = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/Canvas/models/sensevoice")

    private let preprocessor: MLModel
    private let encoder: MLModel
    private let vocab: [String]
    private let frameBuckets: [Int]

    private static let featureDim = 560
    private static let queryTokens = 4 // language, event, emotion, text-norm come first
    private static let blank = 0

    /// Text-norm embedding: 14 = with inverse text normalization (punctuation, digits), 15 = without.
    var textNorm: Int32 = 14

    static var installed: Bool {
        let fm = FileManager.default
        return ["SenseVoicePreprocessor.mlmodelc", "SenseVoiceSmall_int8.mlmodelc", "vocab.json"]
            .allSatisfy { fm.fileExists(atPath: modelDir.appendingPathComponent($0).path) }
    }

    init(directory: URL = SenseVoice.modelDir) throws {
        let cpu = MLModelConfiguration()
        cpu.computeUnits = .cpuOnly // fbank math overflows fp16; must stay fp32 on CPU
        let ane = MLModelConfiguration()
        ane.computeUnits = .cpuAndNeuralEngine
        preprocessor = try MLModel(contentsOf: directory.appendingPathComponent("SenseVoicePreprocessor.mlmodelc"), configuration: cpu)
        encoder = try MLModel(contentsOf: directory.appendingPathComponent("SenseVoiceSmall_int8.mlmodelc"), configuration: ane)
        let data = try Data(contentsOf: directory.appendingPathComponent("vocab.json"))
        if let arr = try JSONSerialization.jsonObject(with: data) as? [String] {
            vocab = arr
        } else if let dict = try JSONSerialization.jsonObject(with: data) as? [String: String] {
            var v = [String](repeating: "", count: (dict.keys.compactMap(Int.init).max() ?? 0) + 1)
            for (k, t) in dict { if let i = Int(k) { v[i] = t } }
            vocab = v
        } else {
            throw NSError(domain: "SenseVoice", code: 1, userInfo: [NSLocalizedDescriptionKey: "bad vocab.json"])
        }
        // Encoder accepts a few enumerated sequence lengths; pad features up to the next one.
        if let c = encoder.modelDescription.inputDescriptionsByName["speech"]?.multiArrayConstraint,
           c.shapeConstraint.type == .enumerated {
            frameBuckets = Set(c.shapeConstraint.enumeratedShapes.compactMap { $0.count == 3 ? $0[1].intValue : nil }).sorted()
        } else {
            frameBuckets = [128, 256, 512, 1024, 1800]
        }
    }

    /// 16 kHz mono [-1, 1] → (text, detected language tag like "zh"/"en").
    func transcribe(_ audio: [Float], language: Int32 = 0) throws -> (text: String, language: String?) {
        // 1. features
        let wave = try MLMultiArray(shape: [1, audio.count as NSNumber], dataType: .float32)
        let wp = wave.dataPointer.assumingMemoryBound(to: Float32.self)
        for i in 0..<audio.count { wp[i] = audio[i] * 32768 } // Kaldi-style int16 range
        let feats = try preprocessor.prediction(from: MLDictionaryFeatureProvider(dictionary: ["waveform": MLFeatureValue(multiArray: wave)]))
            .featureValue(for: "features")!.multiArrayValue!

        // 2. encoder, padded to a bucket
        let maxT = frameBuckets.last ?? 1800
        let t = min(feats.shape[1].intValue, maxT)
        let bucket = frameBuckets.first { $0 >= t } ?? maxT
        let speech = try MLMultiArray(shape: [1, bucket as NSNumber, Self.featureDim as NSNumber], dataType: .float32)
        let sp = speech.dataPointer.assumingMemoryBound(to: Float32.self)
        memset(sp, 0, bucket * Self.featureDim * 4)
        if feats.dataType == .float32 {
            memcpy(sp, feats.dataPointer, t * Self.featureDim * 4)
        } else {
            for i in 0..<(t * Self.featureDim) { sp[i] = feats[i].floatValue }
        }
        func scalar(_ v: Int32) throws -> MLMultiArray {
            let a = try MLMultiArray(shape: [1], dataType: .int32)
            a[0] = NSNumber(value: v)
            return a
        }
        let out = try encoder.prediction(from: MLDictionaryFeatureProvider(dictionary: [
            "speech": MLFeatureValue(multiArray: speech),
            "speech_lengths": MLFeatureValue(multiArray: try scalar(Int32(t))),
            "language": MLFeatureValue(multiArray: try scalar(language)),
            "textnorm": MLFeatureValue(multiArray: try scalar(textNorm)),
        ]))
        let logits = out.featureValue(for: "ctc_logits")!.multiArrayValue!

        // 3. greedy CTC: argmax per frame, drop blanks, collapse repeats
        let frames = min(Self.queryTokens + t, logits.shape[1].intValue)
        let v = logits.shape[2].intValue
        let rowStride = logits.strides[1].intValue
        var ids: [Int] = []
        var prev = -1
        var row = [Float](repeating: 0, count: v)
        for f in 0..<frames {
            switch logits.dataType {
            case .float32:
                let p = logits.dataPointer.assumingMemoryBound(to: Float32.self) + f * rowStride
                row.withUnsafeMutableBufferPointer { $0.baseAddress!.update(from: p, count: v) }
            case .float16:
                let p = logits.dataPointer.assumingMemoryBound(to: Float16.self) + f * rowStride
                for j in 0..<v { row[j] = Float(p[j]) }
            default:
                for j in 0..<v { row[j] = logits[[0, f, j] as [NSNumber]].floatValue }
            }
            var maxV: Float = 0
            var idx: vDSP_Length = 0
            vDSP_maxvi(row, 1, &maxV, &idx, vDSP_Length(v))
            let best = Int(idx)
            if best != Self.blank && best != prev { ids.append(best) }
            prev = best
        }
        let raw = ids.compactMap { $0 < vocab.count ? vocab[$0] : nil }.joined().replacingOccurrences(of: "▁", with: " ")
        let ns = raw as NSString
        let tags = (try? NSRegularExpression(pattern: #"<\|([^|]*)\|>"#))?
            .matches(in: raw, range: NSRange(location: 0, length: ns.length))
            .map { ns.substring(with: $0.range(at: 1)) } ?? []
        let lang = tags.first { ["zh", "en", "yue", "ja", "ko"].contains($0) }
        let text = raw.replacingOccurrences(of: #"<\|[^|]*\|>"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        return (text, lang)
    }
}

/// Which speech-to-text engine to use (menu "识别引擎"); SenseVoice by default.
enum SpeechEngine: String {
    case senseVoice, whisper

    static let key = "sttEngine"
    static var chosen: SpeechEngine {
        get { SpeechEngine(rawValue: UserDefaults.standard.string(forKey: key) ?? "") ?? .senseVoice }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: key) }
    }
}

/// Loads SenseVoice off the main thread (first ever load compiles for the Neural Engine: ~1-2 min, then ~0.2s)
/// and runs transcriptions on one serial queue.
final class SenseVoiceRunner {
    static let shared = SenseVoiceRunner()
    private let queue = DispatchQueue(label: "canvas.sensevoice", qos: .userInitiated)
    private var model: SenseVoice?
    private(set) var ready = false
    private var loading = false

    func load() {
        guard !loading, !ready, SenseVoice.installed else {
            if !SenseVoice.installed { Log.write("sensevoice: models not installed") }
            return
        }
        loading = true
        let started = Date()
        queue.async {
            do {
                let m = try SenseVoice()
                _ = try? m.transcribe([Float](repeating: 0, count: 16000)) // warm the ANE path
                DispatchQueue.main.async {
                    self.model = m
                    self.ready = true
                    self.loading = false
                    Log.write(String(format: "sensevoice: ready (%.1fs)", Date().timeIntervalSince(started)))
                }
            } catch {
                DispatchQueue.main.async {
                    self.loading = false
                    Log.write("sensevoice: load failed: \(error.localizedDescription)")
                }
            }
        }
    }

    /// SenseVoice language ids: 0 auto, 3 zh, 4 en.
    func transcribe(_ audio: [Float], locale: String?, done: @escaping (String?) -> Void) {
        guard let model else { return done(nil) }
        let lang: Int32 = locale?.hasPrefix("zh") == true ? 3 : locale?.hasPrefix("en") == true ? 4 : 0
        let seconds = Double(audio.count) / 16000
        queue.async {
            let started = Date()
            let result = try? model.transcribe(audio, language: lang)
            DispatchQueue.main.async {
                Log.write(String(format: "sensevoice: %.1fs audio → %.0fms [%@] %d chars", seconds, Date().timeIntervalSince(started) * 1000, result?.language ?? "-", result?.text.count ?? -1))
                done(result?.text)
            }
        }
    }
}
