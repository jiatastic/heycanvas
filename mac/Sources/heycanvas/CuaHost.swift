import ApplicationServices
import CoreGraphics
import Darwin
import Foundation

/// Cua Driver (trycua, MIT), embedded in heycanvas: it reads other apps' buttons and fields (accessibility tree)
/// and clicks/types in the background without moving the learner's mouse.
///
/// Embedded mode (see Cua's EMBEDDING.md): we spawn `cua-driver serve --embedded` as our own direct child,
/// so macOS charges its Accessibility / Screen Recording checks to heycanvas. The learner grants heycanvas once
/// and never sees a "Cua Driver" prompt or settings entry. Telemetry and update checks are off.
final class CuaHost {
    static let shared = CuaHost()

    /// Contents/Helpers/cua-driver (copied in by scripts/build.sh). nil = not bundled: find_ui falls back to pixels.
    let binary: String? = {
        let bundled = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/cua-driver").path
        return FileManager.default.isExecutableFile(atPath: bundled) ? bundled : nil
    }()

    var available: Bool { binary != nil }

    private let queue = DispatchQueue(label: "heycanvas.cua-host")
    private var daemon: Process?
    /// Short, private, per-launch socket (unix socket paths are limited to ~104 bytes).
    private let socketPath = FileManager.default.temporaryDirectory
        .appendingPathComponent("hc-cua-\(ProcessInfo.processInfo.processIdentifier).sock").path
    /// The grants the daemon started with. macOS caches TCC answers per process, so a new grant needs a restart.
    private var grantsAtStart = (ax: false, screen: false)
    private static let pidKey = "cuaDaemonPid"

    private var environment: [String: String] {
        var env = ProcessInfo.processInfo.environment
        env["CUA_DRIVER_EMBEDDED"] = "1"
        env["CUA_DRIVER_HOST_BUNDLE_ID"] = Bundle.main.bundleIdentifier ?? ""
        // Nothing about the learner's Mac leaves it through the driver.
        env["DO_NOT_TRACK"] = "1"
        env["CUA_DRIVER_RS_TELEMETRY_ENABLED"] = "0"
        env["CUA_DRIVER_RS_UPDATE_CHECK"] = "0"
        return env
    }

    /// Start the daemon ahead of the first call (a lesson just opened).
    func prewarm() {
        queue.async { _ = self.ensureRunning() }
    }

    /// Run one Cua tool; `done` is called on the main queue with (ok, output).
    func call(_ tool: String, json: String, done: @escaping (Bool, String) -> Void) {
        queue.async {
            guard let binary = self.binary else { return DispatchQueue.main.async { done(false, "Cua Driver isn't bundled.") } }
            guard self.ensureRunning() else {
                return DispatchQueue.main.async { done(false, "Cua Driver didn't start (see ~/Library/Logs/heycanvas-cua.log).") }
            }
            // Calls may run while the next one queues; the daemon admits one desktop action at a time itself.
            DispatchQueue.global(qos: .userInitiated).async {
                let p = Process()
                p.executableURL = URL(fileURLWithPath: binary)
                p.arguments = ["call", "--socket", self.socketPath, tool, json]
                p.environment = self.environment
                let out = Pipe()
                p.standardOutput = out
                p.standardError = out
                var text = ""
                var ok = false
                do {
                    try p.run()
                    let data = out.fileHandleForReading.readDataToEndOfFile()
                    p.waitUntilExit()
                    text = String(data: data, encoding: .utf8) ?? ""
                    ok = p.terminationStatus == 0
                } catch {
                    text = error.localizedDescription
                }
                DispatchQueue.main.async { done(ok, text) }
            }
        }
    }

    func stop() {
        queue.sync { self.stopLocked() }
    }

    // MARK: - Daemon lifecycle (on `queue`)

    private func ensureRunning() -> Bool {
        guard let binary else { return false }
        let grants = (ax: AXIsProcessTrusted(), screen: CGPreflightScreenCaptureAccess())
        if let d = daemon, d.isRunning {
            // A permission granted since the daemon started isn't visible to it until it restarts.
            if (grants.ax && !grantsAtStart.ax) || (grants.screen && !grantsAtStart.screen) {
                Log.write("cua: permissions changed, restarting the driver")
                stopLocked()
            } else {
                return true
            }
        }
        killLeftover()
        try? FileManager.default.removeItem(atPath: socketPath)

        let p = Process()
        p.executableURL = URL(fileURLWithPath: binary)
        p.arguments = ["serve", "--embedded", "--socket", socketPath]
        p.environment = environment
        let logURL = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/heycanvas-cua.log")
        FileManager.default.createFile(atPath: logURL.path, contents: nil) // fresh log per daemon
        let log = try? FileHandle(forWritingTo: logURL)
        p.standardOutput = log ?? FileHandle.nullDevice
        p.standardError = log ?? FileHandle.nullDevice
        p.standardInput = FileHandle.nullDevice
        do {
            // Direct child (never `open`/NSWorkspace): that's what keeps it inside heycanvas's permission chain.
            try p.run()
        } catch {
            Log.write("cua: failed to start: \(error.localizedDescription)")
            return false
        }
        daemon = p
        grantsAtStart = grants
        UserDefaults.standard.set(Int(p.processIdentifier), forKey: Self.pidKey)

        let deadline = Date().addingTimeInterval(10)
        while !FileManager.default.fileExists(atPath: socketPath), p.isRunning, Date() < deadline {
            Thread.sleep(forTimeInterval: 0.05)
        }
        let up = FileManager.default.fileExists(atPath: socketPath) && p.isRunning
        Log.write(up ? "cua: embedded driver running (pid \(p.processIdentifier))" : "cua: driver didn't come up")
        if !up { stopLocked() }
        return up
    }

    private func stopLocked() {
        if let d = daemon, d.isRunning {
            d.terminate()
            let pid = d.processIdentifier
            queue.asyncAfter(deadline: .now() + 2) { if kill(pid, 0) == 0 { kill(pid, SIGKILL) } }
        }
        daemon = nil
        try? FileManager.default.removeItem(atPath: socketPath)
        UserDefaults.standard.removeObject(forKey: Self.pidKey)
    }

    /// A daemon left behind by a crashed heycanvas: stop it if it's still our helper.
    private func killLeftover() {
        let pid = pid_t(UserDefaults.standard.integer(forKey: Self.pidKey))
        guard pid > 0, kill(pid, 0) == 0, let binary else { return }
        var buf = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
        guard proc_pidpath(pid, &buf, UInt32(buf.count)) > 0, String(cString: buf) == binary else { return }
        Log.write("cua: stopping leftover driver (pid \(pid))")
        kill(pid, SIGTERM)
    }
}
