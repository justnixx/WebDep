import SwiftUI
import UIKit

/// Host, user, password and connection strings. The panel sends them only to accounts allowed to see
/// credentials. They are loaded after Face ID, kept in memory while this screen is open and dropped when it closes.
struct DatabaseConnectionView: View {
    @Environment(AppModel.self) private var model
    let database: ManagedDB
    @State private var values: [(label: String, value: String, secret: Bool)]?
    @State private var shown: Set<String> = []
    @State private var error: String?
    @State private var copied: String?

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let copied { NoticeBanner(text: "\(copied) copied. It stays on the clipboard until you copy something else.") }
            if let values {
                VStack(spacing: Spacing.s + 2) {
                    ForEach(values, id: \.label) { item in
                        Card {
                            VStack(alignment: .leading, spacing: Spacing.xs) {
                                Text(item.label).appText(.caption).foregroundStyle(.secondary)
                                HStack {
                                    Text(item.secret && !shown.contains(item.label) ? "••••••••••" : item.value)
                                        .appText(.monoFootnote).lineLimit(3).textSelection(.enabled)
                                    Spacer()
                                    if item.secret {
                                        Button { toggle(item.label) } label: {
                                            Image(systemName: shown.contains(item.label) ? "eye.slash" : "eye")
                                                .accessibilityLabel(shown.contains(item.label) ? "Hide" : "Show")
                                        }
                                    }
                                    Button { copy(item) } label: { Image(systemName: "doc.on.doc").accessibilityLabel("Copy \(item.label)") }
                                }
                                .foregroundStyle(Brand.blue)
                            }
                        }
                    }
                }
            } else if error == nil {
                SkeletonList(count: 2).padding(.top, Spacing.m)
            }
        }
        .navigationTitle("Connection")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .onDisappear { values = nil; shown = [] }
    }

    private func toggle(_ label: String) {
        if shown.contains(label) { shown.remove(label); return }
        shown.insert(label)
    }

    private func copy(_ item: (label: String, value: String, secret: Bool)) {
        UIPasteboard.general.setItems([[UIPasteboard.typeAutomatic: item.value]], options: [.expirationDate: Date().addingTimeInterval(120), .localOnly: true])
        copied = item.label
    }

    private func load() async {
        guard await model.authenticate(reason: "Show the connection details of \(database.name)") else {
            error = "Not confirmed."
            return
        }
        do {
            let id = database.id
            let v = try await model.call { try await $0.get(JSONValue.self, "/api/databases/\(id)") }
            guard case .object(let o) = v else { return }
            func pick(_ keys: String...) -> String? {
                for k in keys { if let t = o[k]?.text, t != "–", !t.isEmpty { return t } }
                return nil
            }
            var rows: [(String, String, Bool)] = []
            if let d = pick("domain") { rows.append(("Host", d, false)) }
            rows.append(("Port", String(database.port), false))
            if let n = pick("dbName") { rows.append(("Database", n, false)) }
            if let u = pick("dbUser") { rows.append(("User", u, false)) }
            if let p = pick("dbPassword") { rows.append(("Password", p, true)) }
            if let u = pick("internalUrl") { rows.append(("Internal URL", u, true)) }
            if let u = pick("externalUrl") { rows.append(("External URL", u, true)) }
            if let c = pick("psqlCommand") { rows.append(("Command", c, true)) }
            values = rows.map { (label: $0.0, value: $0.1, secret: $0.2) }
            if rows.allSatisfy({ !$0.2 }) { error = "Your account can't see this database's credentials." }
        } catch {
            self.error = describe(error)
        }
    }
}
