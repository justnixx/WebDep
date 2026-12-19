import SwiftUI
import UIKit

extension APIClient {
    /// Sends one file as `multipart/form-data` (the panel reads the part's file name).
    func upload(_ path: String, query: [URLQueryItem] = [], fileName: String, data: Data) async throws {
        var req = try makeRequest("POST", path, query: query)
        let boundary = "webdep-\(UUID().uuidString)"
        req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 300
        var body = Data()
        let safeName = fileName.replacingOccurrences(of: "\"", with: "_").replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\n", with: "")
        body.append(Data("--\(boundary)\r\n".utf8))
        body.append(Data("Content-Disposition: form-data; name=\"file\"; filename=\"\(safeName)\"\r\n".utf8))
        body.append(Data("Content-Type: application/octet-stream\r\n\r\n".utf8))
        body.append(data)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        let (reply, resp) = try await session.upload(for: req, from: body)
        guard let http = resp as? HTTPURLResponse else { throw APIError(status: 0, message: "No answer from the panel.") }
        guard (200..<300).contains(http.statusCode) else {
            throw APIError(status: http.statusCode, message: Self.message(from: reply, status: http.statusCode))
        }
    }

    /// Downloads a file into the app's temporary folder and returns where it landed.
    func download(_ path: String, query: [URLQueryItem] = [], fallbackName: String) async throws -> URL {
        var req = try makeRequest("GET", path, query: query)
        req.setValue("*/*", forHTTPHeaderField: "Accept")
        req.timeoutInterval = 600
        let (tmp, resp) = try await session.download(for: req)
        guard let http = resp as? HTTPURLResponse else { throw APIError(status: 0, message: "No answer from the panel.") }
        guard (200..<300).contains(http.statusCode) else {
            let body = (try? Data(contentsOf: tmp)) ?? Data()
            try? FileManager.default.removeItem(at: tmp)
            throw APIError(status: http.statusCode, message: Self.message(from: body, status: http.statusCode))
        }
        let name = Self.fileName(from: http.value(forHTTPHeaderField: "Content-Disposition")) ?? fallbackName
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("downloads-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let dest = dir.appendingPathComponent((name as NSString).lastPathComponent)
        try FileManager.default.moveItem(at: tmp, to: dest)
        return dest
    }

    static func fileName(from disposition: String?) -> String? {
        guard let disposition, let r = disposition.range(of: "filename=") else { return nil }
        let raw = disposition[r.upperBound...].split(separator: ";").first.map(String.init) ?? ""
        let name = raw.trimmingCharacters(in: CharacterSet(charactersIn: "\" "))
        return name.isEmpty ? nil : name
    }
}

/// The system share sheet, for saving a downloaded file to Files or sending it elsewhere.
struct ShareSheet: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

extension URL: @retroactive Identifiable {
    public var id: String { absoluteString }
}
