import Foundation
import Observation

struct SamplePoint: Equatable {
    let t: Date
    let v: Double
}

/// Short in-memory history of numbers the panel only reports as "now" (CPU, load).
/// Graphs fill in while the app is open; nothing here is stored on disk.
@MainActor
@Observable
final class MetricHistory {
    static let shared = MetricHistory()
    private(set) var store: [String: [SamplePoint]] = [:]
    private let limit = 180

    func record(_ key: String, _ value: Double?) {
        guard let value, value.isFinite else { return }
        var list = store[key] ?? []
        list.append(SamplePoint(t: Date(), v: value))
        if list.count > limit { list.removeFirst(list.count - limit) }
        store[key] = list
    }

    func clear() { store = [:] }

    func points(_ key: String) -> [SamplePoint] { store[key] ?? [] }
    func series(_ key: String) -> [Double] { points(key).map(\.v) }
}
