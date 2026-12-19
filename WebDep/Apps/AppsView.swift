import SwiftUI

/// Navigation value for an app, so it never clashes with other `Int` destinations.
struct AppRoute: Hashable { let id: Int }

struct HomeView: View {
    @Environment(AppModel.self) private var model
    @State private var overview: Overview?
    @State private var databases: [ManagedDB] = []
    @State private var nodes: [ClusterNodeInfo] = []
    @State private var error: String?
    private let history = MetricHistory.shared

    private var projects: [OverviewProject] { overview?.projects ?? [] }
    private var stopped: [OverviewProject] { projects.filter { !$0.app.running } }
    private var local: ClusterNodeInfo? { nodes.first(where: \.isLocal) ?? nodes.first }

    private var running: Int { projects.count - stopped.count + databases.filter(\.isRunning).count }
    private var total: Int { projects.count + databases.count }

    var body: some View {
        ScrollView {
            VStack(spacing: Spacing.s + 2) {
                if let error { ErrorBanner(text: error) }
                healthTile
                Group {
                    if let node = local {
                        NavigationLink { NodeDetailView(node: node) } label: { HStack(spacing: Spacing.s + 2) { loadTile; memoryTile }.fixedSize(horizontal: false, vertical: true) }
                            .buttonStyle(.plain)
                    } else {
                        HStack(spacing: Spacing.s + 2) { loadTile; memoryTile }.fixedSize(horizontal: false, vertical: true)
                    }
                }
                LazyVGrid(columns: [GridItem(.flexible(), spacing: Spacing.s + 2), GridItem(.flexible())], spacing: Spacing.s + 2) {
                    ForEach(Kind.allCases) { kind in kindTile(kind) }
                }
                if !stopped.isEmpty { attention }
            }
            .padding(.horizontal, Spacing.l)
            .padding(.vertical, Spacing.s)
        }
        .scrollIndicators(.hidden)
        .background(Color.surfaceScreen.ignoresSafeArea())
        .navigationTitle("Overview")
        .navigationDestination(for: AppRoute.self) { route in
            if let item = projects.first(where: { $0.id == route.id }) { AppDetailView(item: item) }
        }
        .navigationDestination(for: Kind.self) { kind in
            if kind == .database { DatabasesView() } else { KindListView(kind: kind, projects: projects, reload: { await load() }) }
        }
        .refreshable { await load() }
        .overlay { if overview == nil && error == nil { ProgressView() } }
        .task {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private var healthTile: some View {
        BentoTile {
            HStack(spacing: Spacing.m + 2) {
                RingGauge(fraction: total == 0 ? 0 : Double(running) / Double(total),
                          tint: running == total ? .statusSuccess : .statusWarning, label: "\(running)/\(total)")
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text(total == 0 ? "Nothing here yet" : (running == total ? "All running" : "\(running) of \(total) running")).appText(.headline)
                    Text(stopped.isEmpty ? "Nothing needs you" : "\(stopped.count) \(stopped.count == 1 ? "app needs" : "apps need") you")
                        .appText(.footnote).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
        }
    }

    private var loadTile: some View {
        BentoTile(title: "Server load", icon: "cpu") {
            BigNumber(value: local?.metrics?.cpuPct.map { String(format: "%.0f", $0) } ?? "–", unit: "%")
            LiveSpark(points: history.points("node.cpu"), ceiling: 100, height: 34)
        }
    }

    private var memoryTile: some View {
        let used = local?.metrics?.memUsed, total = local?.metrics?.memTotal
        let frac = (total ?? 0) > 0 ? (used ?? 0) / (total ?? 1) : 0
        return BentoTile(title: "Memory", icon: "memorychip") {
            BigNumber(value: used.map { formatBytes($0) } ?? "–")
            Spacer(minLength: 0)
            LevelBar(fraction: frac, tint: frac > 0.85 ? .statusWarning : Brand.blue)
            if let total { Text("of \(formatBytes(total))").appText(.micro).foregroundStyle(.secondary) }
        }
    }

    private func count(_ kind: Kind) -> Int {
        kind == .database ? databases.count : projects.filter { Kind(project: $0.project) == kind }.count
    }

    private func stoppedCount(_ kind: Kind) -> Int {
        kind == .database ? databases.filter { !$0.isRunning }.count : stopped.filter { Kind(project: $0.project) == kind }.count
    }

    private func kindTile(_ kind: Kind) -> some View {
        let n = count(kind), off = stoppedCount(kind)
        return NavigationLink(value: kind) {
            BentoTile(title: LocalizedStringKey(kind.title), icon: kind.icon) {
                BigNumber(value: String(n))
                Text(n == 0 ? "None yet" : (off == 0 ? "All running" : "\(off) stopped"))
                    .appText(.caption).foregroundStyle(off == 0 ? Color.secondary : Color.statusWarning)
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("home.kind.\(kind.rawValue)")
    }

    private var attention: some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            Text("Needs you").appText(.subheadStrong).foregroundStyle(.secondary).padding(.top, Spacing.s)
            ForEach(stopped) { item in
                NavigationLink(value: AppRoute(id: item.id)) { AppListRow(item: item) }.buttonStyle(.plain)
            }
        }
    }

    private func load() async {
        do {
            overview = try await model.call { try await $0.get(Overview.self, "/api/overview") }
            databases = (try? await model.call { try await $0.get([ManagedDB].self, "/api/databases") }) ?? databases
            nodes = (try? await model.call { try await $0.get([ClusterNodeInfo].self, "/api/cluster/nodes") }) ?? nodes
            history.record("node.cpu", local?.metrics?.cpuPct)
            for p in overview?.projects ?? [] { history.record("app.cpu.\(p.id)", p.app.cpuPct) }
            error = nil
        } catch {
            if !(error is CancellationError) { self.error = describe(error) }
        }
    }
}

struct KindListView: View {
    let kind: Kind
    let projects: [OverviewProject]
    let reload: () async -> Void
    @State private var creating = false

    var body: some View {
        let items = projects.filter { Kind(project: $0.project) == kind }
        Screen {
            if items.isEmpty {
                EmptyStateView(title: "No \(kind.title.lowercased()) yet", icon: kind.icon, message: "Tap + to add one.")
            } else {
                VStack(spacing: Spacing.s + 2) {
                    ForEach(items) { item in
                        NavigationLink(value: AppRoute(id: item.id)) { AppListRow(item: item) }.buttonStyle(.plain)
                    }
                }
            }
        }
        .navigationTitle(kind.title)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { creating = true } label: { Image(systemName: "plus") }
                    .accessibilityLabel(kind == .game ? "New game server" : "New \(kind.singular.lowercased())")
                    .accessibilityIdentifier("kind.new")
            }
        }
        .sheet(isPresented: $creating) {
            switch kind {
            case .website: NewWebsiteView { await reload() }
            case .service: NewServiceView { await reload() }
            case .game: NewGameView { await reload() }
            case .database: EmptyView()
            }
        }
    }
}

struct AppListRow: View {
    let item: OverviewProject
    private let history = MetricHistory.shared

    var body: some View {
        BentoTile {
            HStack(spacing: Spacing.m) {
                IconTile(systemName: Kind(project: item.project).icon, tint: item.app.running ? Brand.blue : .gray)
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text(item.project.name).appText(.bodyMedium)
                    Text(item.project.domains?.first ?? Kind(project: item.project).singular).appText(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 0)
                StatusPill(text: item.app.running ? "Running" : "Stopped", state: item.app.running ? .good : .warn)
            }
        }
    }
}
