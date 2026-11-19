import Foundation

/// Runs the shared TypeScript core (Contents/MacOS/heycanvas-core) and speaks JSON lines with it.
final class CoreProcess {
    var onLine: ((String) -> Void)?

    private var process: Process?
    private var stdin: FileHandle?
    private var buffer = Data()
    private var stopping = false

    private var executableURL: URL {
        if let override = ProcessInfo.processInfo.environment["HEYCANVAS_CORE_PATH"] {
            return URL(fileURLWithPath: override)
        }
        return Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/heycanvas-core")
    }

    func start() {
        stopping = false
        let p = Process()
        p.executableURL = executableURL

        // Apps launched from Finder get a minimal PATH; the core needs to find `claude`.
        var env = ProcessInfo.processInfo.environment
        let home = NSHomeDirectory()
        let extra = ["\(home)/.local/bin", "\(home)/.claude/local", "/opt/homebrew/bin", "/usr/local/bin", "\(home)/.bun/bin"]
        env["PATH"] = (extra + [env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"]).joined(separator: ":")
        p.environment = env

        let inPipe = Pipe(), outPipe = Pipe(), errPipe = Pipe()
        p.standardInput = inPipe
        p.standardOutput = outPipe
        p.standardError = errPipe

        outPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            DispatchQueue.main.async { self?.consume(data) }
        }
        errPipe.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
            } else if let s = String(data: data, encoding: .utf8) {
                NSLog("[core] %@", s)
            }
        }
        p.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async {
                guard let self, self.process === proc, !self.stopping else { return }
                NSLog("heycanvas: core exited (%d), restarting", proc.terminationStatus)
                self.process = nil
                DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.start() }
            }
        }

        do {
            try p.run()
            process = p
            stdin = inPipe.fileHandleForWriting
        } catch {
            NSLog("heycanvas: failed to start core at %@: %@", executableURL.path, error.localizedDescription)
        }
    }

    func send(_ json: String) {
        guard let stdin, let data = (json + "\n").data(using: .utf8) else { return }
        do {
            try stdin.write(contentsOf: data)
        } catch {
            NSLog("heycanvas: write to core failed: %@", error.localizedDescription)
        }
    }

    func stop() {
        stopping = true
        try? stdin?.close()  // core shuts its agent sessions down on EOF
        process?.terminate()
        process = nil
        stdin = nil
    }

    func restart() {
        stop()
        buffer.removeAll()
        start()
    }

    private func consume(_ data: Data) {
        buffer.append(data)
        while let nl = buffer.firstIndex(of: 0x0A) {
            let lineData = buffer[buffer.startIndex..<nl]
            buffer.removeSubrange(buffer.startIndex...nl)
            if let line = String(data: lineData, encoding: .utf8)?.trimmingCharacters(in: .whitespaces), !line.isEmpty {
                onLine?(line)
            }
        }
    }
}
