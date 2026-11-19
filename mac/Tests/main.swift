import Foundation

// Checks that the app reads tutorial links exactly as the website writes them (scripts/test.sh).
// stdin: [{text, code}] from encode-fixtures.mjs.
var failures = 0
func check(_ ok: Bool, _ what: String) {
    if !ok { failures += 1; print("✗ \(what)") }
}

let fixtures = try JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as! [[String: String]]
for f in fixtures {
    let text = f["text"]!, code = f["code"]!
    let loaded = try? LessonLoader.inline(code)
    check(loaded?.text == text, "inline md=\(code.prefix(24))… (\(text.count) chars)")
    check(loaded?.trusted == false, "an inline tutorial is never trusted")
}
check((try? LessonLoader.inline("not base64!")) == nil, "rejects junk")
check((try? LessonLoader.inline(String(repeating: "A", count: 40_001))) == nil, "rejects an oversized code")

let web = { (s: String) in LessonLoader.appLink(fromWeb: URL(string: s)!)?.absoluteString }
check(web("https://heycanvas.app/t/#abc_-1") == "heycanvas://lesson?md=abc_-1", "web /t/#code → app link")
check(web("https://heycanvas.app/t#abc") == "heycanvas://lesson?md=abc", "web /t#code → app link")
check(web("https://heycanvas.app/t/?src=https%3A%2F%2Fx.dev%2Fa.md") == "heycanvas://lesson?src=https://x.dev/a.md", "web /t/?src= → app link")
check(web("https://heycanvas.app/new/") == nil, "other pages aren't tutorial links")

print(failures == 0 ? "✓ swift: \(fixtures.count) links decode exactly as encoded; web links map to app links" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
