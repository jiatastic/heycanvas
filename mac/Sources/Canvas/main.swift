import AppKit

// Writing to the core's stdin after it died must not kill the app.
signal(SIGPIPE, SIG_IGN)

// `pkill` / logout: quit properly so the core, Claude Code and Whisper children get shut down.
signal(SIGTERM, SIG_IGN)
let terminationSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
terminationSource.setEventHandler { NSApp.terminate(nil) }
terminationSource.resume()

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)  // menu bar only, no Dock icon
app.run()
