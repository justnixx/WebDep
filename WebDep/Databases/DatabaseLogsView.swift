import SwiftUI

struct DatabaseLogsView: View {
    @Environment(AppModel.self) private var model
    let database: ManagedDB
    @State private var entries: [DBLogEntry]?
    @State private var error: String?

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 3) {
                    ForEach(entries ?? []) { entry in
                        Text(entry.message)
                            .appText(.monoSmall)
                            .foregroundStyle(color(entry.level))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .id(entry.id)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
            }
            .scrollIndicators(.hidden)
            .onChange(of: entries?.last?.id) { _, last in
                if let last { proxy.scrollTo(last, anchor: .bottom) }
            }
        }
        .background(Color(.systemGroupedBackground).ignoresSafeArea())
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
                try? await Task.sleep(for: .seconds(5))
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
