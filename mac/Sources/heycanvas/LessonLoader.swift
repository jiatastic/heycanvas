import Foundation

/// Where tutorials come from: a heycanvas:// link, a file the learner picked, or a built-in sample.
///
///   heycanvas://lesson?src=https://example.com/setup.md    a tutorial hosted anywhere (https only)
///   heycanvas://lesson?md=<code>                           a tutorial carried in the link itself (see shared/src/link.ts:
///                                                          raw DEFLATE, base64url, no padding)
///   heycanvas://sample/new-folder                          a built-in sample
enum LessonLoader {
    struct Loaded {
        let text: String
        /// What to show as its origin: a host name, a file name, or "内置示例".
        let source: String
        let trusted: Bool
    }

    enum Failure: LocalizedError {
        case badLink, notFound, tooBig, notText, http(Int), network(String)
        var errorDescription: String? {
            switch self {
            case .badLink: return "这个教程链接不对（只支持 https 地址）。"
            case .notFound: return "找不到这个教程。"
            case .tooBig: return "教程文件太大了（最多 200 KB）。"
            case .notText: return "这个链接打开的不是文字教程。"
            case .http(let code): return "教程下载失败（HTTP \(code)）。"
            case .network(let m): return "教程下载失败：\(m)"
            }
        }
    }

    static let maxBytes = 200_000

    static var samplesDir: URL {
        Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/web/lessons")
    }

    /// Built-in samples: (file name without .md, title from its front matter).
    static func samples() -> [(id: String, title: String)] {
        let files = (try? FileManager.default.contentsOfDirectory(at: samplesDir, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "md" }.sorted { $0.path < $1.path }.compactMap { url in
            guard let text = try? String(contentsOf: url, encoding: .utf8) else { return nil }
            let title = text.split(separator: "\n").first { $0.hasPrefix("title:") }
                .map { $0.dropFirst(6).trimmingCharacters(in: .whitespaces) } ?? url.deletingPathExtension().lastPathComponent
            return (url.deletingPathExtension().lastPathComponent, title)
        }
    }

    static func sample(_ id: String) throws -> Loaded {
        guard id.range(of: #"^[a-z0-9-]+$"#, options: .regularExpression) != nil,
              let text = try? String(contentsOf: samplesDir.appendingPathComponent(id + ".md"), encoding: .utf8)
        else { throw Failure.notFound }
        return Loaded(text: text, source: "内置示例", trusted: true)
    }

    static func file(_ url: URL) throws -> Loaded {
        let data = try Data(contentsOf: url)
        guard data.count <= maxBytes else { throw Failure.tooBig }
        guard let text = String(data: data, encoding: .utf8) else { throw Failure.notText }
        return Loaded(text: text, source: url.lastPathComponent, trusted: false)
    }

    /// Resolves a heycanvas:// link.
    static func open(link: URL, done: @escaping (Result<Loaded, Error>) -> Void) {
        let parts = URLComponents(url: link, resolvingAgainstBaseURL: false)
        switch link.host {
        case "sample":
            done(Result { try sample(link.lastPathComponent) })
        case "lesson":
            if let code = parts?.queryItems?.first(where: { $0.name == "md" })?.value {
                return done(Result { try inline(code) })
            }
            guard let src = parts?.queryItems?.first(where: { $0.name == "src" })?.value,
                  let url = URL(string: src), isAllowed(url)
            else { return done(.failure(Failure.badLink)) }
            fetch(url, done: done)
        default:
            done(.failure(Failure.badLink))
        }
    }

    /// A tutorial carried inside its link. Untrusted like any other: shown with its origin before it starts.
    static func inline(_ code: String) throws -> Loaded {
        guard code.count <= 40_000, code.range(of: #"^[A-Za-z0-9_-]+$"#, options: .regularExpression) != nil else { throw Failure.badLink }
        var b64 = code.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while b64.count % 4 != 0 { b64 += "=" }
        // NSData's .zlib is raw DEFLATE (RFC 1951), the browser's "deflate-raw".
        guard let packed = Data(base64Encoded: b64),
              let data = try? (packed as NSData).decompressed(using: .zlib) as Data
        else { throw Failure.badLink }
        guard data.count <= maxBytes else { throw Failure.tooBig }
        guard let text = String(data: data, encoding: .utf8) else { throw Failure.notText }
        return Loaded(text: text, source: "分享链接", trusted: false)
    }

    /// A link to the heycanvas website's tutorial page (…/t#<code> or …/t?src=<url>) as the app link it stands for.
    static func appLink(fromWeb url: URL) -> URL? {
        guard url.scheme == "https" || url.scheme == "http", url.path == "/t" || url.path == "/t/" else { return nil }
        var c = URLComponents(string: "heycanvas://lesson")!
        if let code = url.fragment, !code.isEmpty {
            c.queryItems = [URLQueryItem(name: "md", value: code)]
        } else if let src = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "src" })?.value {
            c.queryItems = [URLQueryItem(name: "src", value: src)]
        } else {
            return nil
        }
        return c.url
    }

    /// https anywhere; plain http only on this Mac (for writing and testing tutorials).
    private static func isAllowed(_ url: URL) -> Bool {
        if url.scheme == "https", url.host?.isEmpty == false { return true }
        return url.scheme == "http" && ["localhost", "127.0.0.1"].contains(url.host ?? "")
    }

    private static func fetch(_ url: URL, done: @escaping (Result<Loaded, Error>) -> Void) {
        var req = URLRequest(url: url, timeoutInterval: 15)
        req.setValue("text/markdown, text/plain;q=0.9, */*;q=0.1", forHTTPHeaderField: "Accept")
        let finish = { (r: Result<Loaded, Error>) in DispatchQueue.main.async { done(r) } }
        URLSession.shared.dataTask(with: req) { data, response, error in
            if let error { return finish(.failure(Failure.network(error.localizedDescription))) }
            let http = response as? HTTPURLResponse
            if let code = http?.statusCode, !(200..<300).contains(code) { return finish(.failure(Failure.http(code))) }
            // Redirects must not land somewhere we wouldn't have opened directly.
            if let final = http?.url, !isAllowed(final) { return finish(.failure(Failure.badLink)) }
            guard let data else { return finish(.failure(Failure.notFound)) }
            guard data.count <= maxBytes else { return finish(.failure(Failure.tooBig)) }
            let type = http?.value(forHTTPHeaderField: "Content-Type")?.lowercased() ?? ""
            guard !type.contains("html"), let text = String(data: data, encoding: .utf8) else { return finish(.failure(Failure.notText)) }
            finish(.success(Loaded(text: text, source: url.host ?? url.absoluteString, trusted: false)))
        }.resume()
    }
}
