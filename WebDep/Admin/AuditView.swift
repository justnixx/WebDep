import SwiftUI

struct AuditView: View {
    @Environment(AppModel.self) private var model
    @State private var entries: [AuditEntry]?
    @State private var error: String?
    @State private var search = ""
    @State private var exportURL: URL?

    var body: some View {
        Screen {
            AsyncContent(
                value: entries, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "Nothing recorded", emptyIcon: "list.bullet.rectangle", emptyMessage: "Actions on the panel are listed here.", retry: { await load() }
            ) { entries in
                LazyVStack(spacing: 10) {
                    ForEach(entries) { entry in
                        Card {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Text(entry.action).appText(.subheadStrong)
                                    Spacer()
                                    Text(epochDate(entry.ts).formatted(date: .abbreviated, time: .shortened))
                                        .appText(.micro).foregroundStyle(.secondary)
                                }
                                Text(summary(entry)).appText(.caption).foregroundStyle(.secondary)
                                if let d = entry.detail, !d.isEmpty {
                                    Text(d).appText(.caption).lineLimit(3)
                                }
                            }
                        }
                    }
                }
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if let url = exportURL { ShareLink(item: url) { Image(systemName: "square.and.arrow.up") }.accessibilityLabel("Export as CSV") }
                else { Button { Task { await prepareExport() } } label: { Image(systemName: "square.and.arrow.up") }.accessibilityLabel("Prepare export") }
            }
        }
        .navigationTitle("Audit log")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, prompt: "Search actions, people, targets")
        .onSubmit(of: .search) { Task { await load() } }
        .onChange(of: search) { _, new in if new.isEmpty { Task { await load() } } }
        .refreshable { await load() }
        .task { await load() }
    }

    private func summary(_ e: AuditEntry) -> String {
        var parts = [e.actor]
        if let t = e.target, !t.isEmpty { parts.append(t) }
        if let ip = e.ip, !ip.isEmpty { parts.append(ip) }
        return parts.joined(separator: " · ")
    }

    private func load() async {
        do {
            var query = [URLQueryItem(name: "limit", value: "100")]
            let q = search.trimmingCharacters(in: .whitespaces)
            if !q.isEmpty { query.append(URLQueryItem(name: "q", value: q)) }
            entries = try await model.call { client in
                let data = try await client.send("GET", "/api/audit", query: query)
                if let list = try? JSONCoding.decoder.decode([AuditEntry].self, from: data) { return list }
                struct Wrapped: Decodable { let items: [AuditEntry] }
                return try JSONCoding.decoder.decode(Wrapped.self, from: data).items
            }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func prepareExport() async {
        do {
            let data = try await model.call { try await $0.send("GET", "/api/audit/export") }
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("webdep-audit.csv")
            try data.write(to: file, options: .completeFileProtection)
            exportURL = file
        } catch {
            self.error = describe(error)
        }
    }
}
