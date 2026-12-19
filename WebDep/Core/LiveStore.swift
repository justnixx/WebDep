import Foundation
import Observation

/// One shared copy of the three lists most screens need: apps (overview), nodes and databases.
/// A single request loop refreshes them while the app is in front, and every screen reads from here
/// instead of asking the panel itself. The last answer stays in memory, so going back to a screen
/// shows data at once and updates behind it. Nothing is written to disk.
@MainActor
@Observable
final class LiveStore {
    private(set) var overview: Overview?
    private(set) var nodes: [ClusterNodeInfo]?
    private(set) var databases: [ManagedDB]?
    private(set) var updatedAt: Date?
    private(set) var failure: String?

    private weak var model: AppModel?
    private var loop: Task<Void, Never>?
    private var inflight: Task<Void, Never>?
    private let history = MetricHistory.shared
    /// Seconds between refreshes while the app is in front.
    var interval: Duration = .seconds(5)

    func bind(_ model: AppModel) { self.model = model }

    /// True while the refresh loop is running, which is while the app is in front and unlocked.
    var isActive: Bool { loop != nil }

    /// Waits `seconds` and then, if the app has gone to the background, keeps waiting until it is
    /// back. Screen polling loops end each round with this, so none of them run while you are away.
    func tick(_ seconds: Double) async {
        try? await Task.sleep(for: .seconds(seconds))
        while !isActive && !Task.isCancelled { try? await Task.sleep(for: .seconds(1)) }
    }

    // MARK: Lifecycle

    /// Runs the refresh loop only while the app is in front, signed in and unlocked.
    func setActive(_ on: Bool) {
        if on, loop == nil {
            loop = Task { [weak self] in
                while !Task.isCancelled {
                    await self?.refresh()
                    try? await Task.sleep(for: self?.interval ?? .seconds(5))
                }
            }
        } else if !on {
            loop?.cancel()
            loop = nil
        }
    }

    /// Forgets everything, for sign-out.
    func reset() {
        setActive(false)
        overview = nil; nodes = nil; databases = nil; updatedAt = nil; failure = nil
    }

    // MARK: Refresh

    /// Refreshes now. Calls made while a refresh is running share it, and one right after another
    /// (within 1.5 seconds) reuses the answer unless `force` is set, such as after an action.
    func refresh(force: Bool = false) async {
        if let inflight { await inflight.value; return }
        if !force, let t = updatedAt, Date().timeIntervalSince(t) < 1.5 { return }
        let task = Task { [weak self] in if let self { await self.fetch() } }
        inflight = task
        await task.value
        inflight = nil
    }

    private func fetch() async {
        guard let model else { return }
        async let o = try? await model.call { try await $0.get(Overview.self, "/api/overview") }
        async let n = try? await model.call { try await $0.get([ClusterNodeInfo].self, "/api/cluster/nodes") }
        async let d = try? await model.call { try await $0.get([ManagedDB].self, "/api/databases") }
        let (ov, nd, db) = await (o, n, d)
        if let ov { overview = ov; failure = nil } else if overview == nil { failure = "Could not reach the panel." }
        if let nd { nodes = nd }
        if let db { databases = db }
        if ov != nil || nd != nil || db != nil { updatedAt = Date() }
        record()
    }

    private func record() {
        for n in nodes ?? [] { history.record("node.cpu.\(n.id)", n.metrics?.cpuPct) }
        history.record("node.cpu", localNode?.metrics?.cpuPct)
        for p in overview?.projects ?? [] { history.record("app.cpu.\(p.id)", p.app.cpuPct) }
    }

    // MARK: Convenience

    var projects: [OverviewProject] { overview?.projects ?? [] }
    var localNode: ClusterNodeInfo? { nodes?.first(where: \.isLocal) ?? nodes?.first }

    func project(_ id: Int) -> OverviewProject? { projects.first { $0.id == id } }

    var kinds: [Int: Kind] { Dictionary(uniqueKeysWithValues: projects.map { ($0.id, Kind(project: $0.project)) }) }
    var appRunning: [Int: Bool] { Dictionary(uniqueKeysWithValues: projects.map { ($0.id, $0.app.running) }) }
    var dbRunning: [Int: Bool] { Dictionary(uniqueKeysWithValues: (databases ?? []).map { ($0.id, $0.isRunning) }) }
}
