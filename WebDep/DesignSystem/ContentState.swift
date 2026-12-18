import SwiftUI

/// Every async screen renders through this, so loading, empty and failed look the same
/// everywhere and a failed load always offers a retry.
struct AsyncContent<Value, Content: View>: View {
    let value: Value?
    let error: String?
    var isEmpty: (Value) -> Bool = { _ in false }
    var emptyTitle: LocalizedStringKey = "Nothing here yet"
    var emptyIcon = "tray"
    var emptyMessage: LocalizedStringKey?
    var retry: (() async -> Void)?
    @ViewBuilder var content: (Value) -> Content

    var body: some View {
        if let value {
            VStack(spacing: Spacing.l) {
                if let error { ErrorBanner(text: error) }
                if isEmpty(value) {
                    EmptyStateView(title: emptyTitle, icon: emptyIcon, message: emptyMessage)
                } else {
                    content(value)
                }
            }
        } else if let error {
            FailedStateView(message: error, retry: retry)
        } else {
            ProgressView()
                .controlSize(.large)
                .frame(maxWidth: .infinity)
                .padding(.top, Spacing.xxl)
                .accessibilityLabel("Loading")
        }
    }
}

struct EmptyStateView: View {
    let title: LocalizedStringKey
    var icon = "tray"
    var message: LocalizedStringKey?

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: icon)
        } description: {
            if let message { Text(message) }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, Spacing.xl)
    }
}

struct FailedStateView: View {
    let message: String
    var retry: (() async -> Void)?

    var body: some View {
        ContentUnavailableView {
            Label("Couldn't load", systemImage: "exclamationmark.triangle")
        } description: {
            Text(message)
        } actions: {
            if let retry {
                Button("Try again") { Task { await retry() } }
                    .buttonStyle(.borderedProminent)
                    .tint(Brand.blue)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, Spacing.xl)
    }
}
