import SwiftUI

struct LogsView: View {
    @Environment(AppModel.self) private var model
    let projectID: Int
    let title: String
    @State private var stream = LogStream()

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    ForEach(stream.lines) { line in
                        Text(line.message)
                            .appText(.monoSmall)
                            .foregroundStyle(color(for: line.level))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .id(line.id)
                    }
                }
                .padding(.horizontal, 10)
            }
            .scrollIndicators(.hidden)
            .onChange(of: stream.lines.last?.id) { _, last in
                if let last { proxy.scrollTo(last, anchor: .bottom) }
            }
        }
        .background(Color(.systemGroupedBackground).ignoresSafeArea())
        .overlay { if stream.lines.isEmpty { placeholder } }
        .navigationTitle("\(title) logs")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { statusLabel }
        }
        .task {
            guard let client = model.client else { return }
            await stream.run(client: client, projectID: projectID)
        }
    }

    @ViewBuilder private var placeholder: some View {
        switch stream.state {
        case .connecting, .reconnecting: ProgressView()
        case .live: Text("No log lines yet.").foregroundStyle(.secondary)
        case .ended(let reason): Text(reason).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private var statusLabel: some View {
        switch stream.state {
        case .live: Label("Live", systemImage: "circle.fill").appText(.caption).foregroundStyle(.green)
        case .connecting, .reconnecting: Label("Connecting", systemImage: "circle.dotted").appText(.caption).foregroundStyle(.orange)
        case .ended: Label("Stopped", systemImage: "circle").appText(.caption).foregroundStyle(.secondary)
        }
    }

    private func color(for level: String) -> Color {
        switch level.lowercased() {
        case "error", "fatal": return .red
        case "warn", "warning": return .orange
        default: return .primary
        }
    }
}
