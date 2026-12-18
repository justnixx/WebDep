import SwiftUI

/// Renders any JSON as labelled rows inside cards. Nested objects become their own titled card.
struct JSONTreeView: View {
    let value: JSONValue
    var hiddenKeys: Set<String> = []

    var body: some View {
        switch value {
        case .object(let dict):
            let flat = dict.filter { !hiddenKeys.contains($0.key) && !isContainer($0.value) }.sorted { $0.key < $1.key }
            let nested = dict.filter { !hiddenKeys.contains($0.key) && isContainer($0.value) }.sorted { $0.key < $1.key }
            VStack(spacing: Spacing.l) {
                if !flat.isEmpty {
                    Card {
                        VStack(spacing: Spacing.s + 2) {
                            ForEach(flat, id: \.key) { item in InfoRow(label: LocalizedStringKey(humanize(item.key)), value: item.value.text) }
                        }
                    }
                }
                ForEach(nested, id: \.key) { item in
                    VStack(spacing: Spacing.s) {
                        SectionTitle(humanize(item.key))
                        JSONTreeView(value: item.value, hiddenKeys: hiddenKeys)
                    }
                }
            }
        case .array(let items):
            if items.isEmpty {
                Card { Text("Nothing to show.").foregroundStyle(.secondary) }
            } else {
                VStack(spacing: Spacing.s + 2) {
                    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                        if isContainer(item) { JSONTreeView(value: item, hiddenKeys: hiddenKeys) }
                        else { Card { Text(item.text).appText(.monoFootnote) } }
                    }
                }
            }
        default:
            Card { Text(value.text).appText(.body) }
        }
    }

    private func isContainer(_ v: JSONValue) -> Bool {
        switch v {
        case .object, .array: true
        default: false
        }
    }
}

/// A screen that loads one endpoint and shows it with `JSONTreeView`.
struct JSONScreen: View {
    @Environment(AppModel.self) private var model
    let title: String
    let path: String
    var query: [URLQueryItem] = []
    var footer: LocalizedStringKey?
    var refreshSeconds: Double?
    @State private var value: JSONValue?
    @State private var error: String?

    var body: some View {
        Screen {
            AsyncContent(value: value, error: error, retry: { await load() }) { v in
                JSONTreeView(value: v)
            }
            if let footer { Text(footer).appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading) }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task {
            while !Task.isCancelled {
                await load()
                guard let refreshSeconds else { return }
                try? await Task.sleep(for: .seconds(refreshSeconds))
            }
        }
    }

    private func load() async {
        do {
            let p = path, q = query
            value = try await model.call { try await $0.get(JSONValue.self, p, query: q) }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}
