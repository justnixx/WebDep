import Foundation
import Observation

@MainActor
@Observable
final class LogStream {
    enum State: Equatable {
        case connecting, live, reconnecting
        case ended(String)
    }

    private(set) var lines: [LogLine] = []
    private(set) var state: State = .connecting
    private var lastID = 0
    private let maxLines = 1000

    /// Follows the app's log over server-sent events until the task is cancelled. The first event
    /// is the backlog; later ones are single lines. After a dropped connection the backlog comes
    /// again, so lines already shown are skipped by id.
    func run(client: APIClient, projectID: Int) async {
        var delay = 1.0
        while !Task.isCancelled {
            do {
                var req = try client.makeRequest("GET", "/api/logs/stream", query: [
                    URLQueryItem(name: "project", value: String(projectID)),
                    URLQueryItem(name: "backlog", value: "200"),
                ])
                req.timeoutInterval = 300
                req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                let (bytes, resp) = try await client.session.bytes(for: req)
                guard let http = resp as? HTTPURLResponse else { throw APIError(status: 0, message: "No answer.") }
                guard http.statusCode == 200 else {
                    throw APIError(status: http.statusCode, message: "Panel answered HTTP \(http.statusCode).")
                }
                state = .live
                delay = 1
                var event = ""
                for try await line in bytes.lines {
                    if let name = SSE.field("event", in: line) {
                        event = name
                    } else if let payload = SSE.field("data", in: line) {
                        if event == "revoked" {
                            state = .ended("Access to these logs was revoked.")
                            return
                        }
                        event = ""
                        ingest(payload)
                    }
                }
            } catch let error as APIError where error.status == 401 || error.status == 403 {
                state = .ended(error.message)
                return
            } catch {
                if Task.isCancelled { return }
            }
            state = .reconnecting
            try? await Task.sleep(for: .seconds(delay))
            delay = min(delay * 2, 15)
        }
    }

    private func ingest(_ payload: String) {
        guard let batch = try? JSONCoding.decoder.decode([LogLine].self, from: Data(payload.utf8)) else { return }
        let fresh = batch.filter { $0.id > lastID }
        guard !fresh.isEmpty else { return }
        lastID = fresh.map(\.id).max() ?? lastID
        lines.append(contentsOf: fresh)
        if lines.count > maxLines { lines.removeFirst(lines.count - maxLines) }
    }
}

enum SSE {
    /// The value of an SSE `name: value` line, or nil for other lines (comments, other fields).
    static func field(_ name: String, in line: String) -> String? {
        let prefix = name + ":"
        guard line.hasPrefix(prefix) else { return nil }
        var value = line.dropFirst(prefix.count)
        if value.first == " " { value = value.dropFirst() }
        return String(value)
    }
}
