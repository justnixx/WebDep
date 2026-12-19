import SwiftUI

struct DatabaseLogsView: View {
    @Environment(LiveStore.self) private var store
    @Environment(AppModel.self) private var model
    let database: ManagedDB
    @State private var entries: [DBLogEntry]?
    @State private var error: String?

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 3) {
                    ForEach(entries ?? []) { entry in
                        LogLineText(text: entry.message, level: entry.level).id(entry.id)
                    }
                }
                .padding(Spacing.s)
            }
            .scrollIndicators(.hidden)
            .logTile()
            .onChange(of: entries?.last?.id) { _, last in
                if let last { proxy.scrollTo(last, anchor: .bottom) }
            }
        }
        .background(Color.surfaceScreen.ignoresSafeArea())
        .overlay {
            if let error { ErrorBanner(text: error).padding() }
            else if entries == nil { ProgressView() }
            else if entries?.isEmpty == true { Text("No log lines yet.").foregroundStyle(.secondary) }
        }
        .navigationTitle("Logs")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task {
            while !Task.isCancelled {
                await load()
                await store.tick(5)
            }
        }
    }

    private func color(_ level: String) -> Color {
        switch level.lowercased() {
        case "error", "fatal", "panic": .red
        case "warn", "warning": .orange
        default: .primary
        }
    }

    private func load() async {
        do {
            let id = database.id
            let logs = try await model.call { try await $0.get(DBLogs.self, "/api/databases/\(id)/logs") }
            entries = (logs.entries ?? []).sorted { $0.ts < $1.ts }.suffix(400).map { $0 }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}
