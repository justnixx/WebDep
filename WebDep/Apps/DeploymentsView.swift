import SwiftUI

struct DeploymentsView: View {
    @Environment(LiveStore.self) private var store
    @Environment(AppModel.self) private var model
    let projectID: Int
    let title: String
    @State private var items: [DeploymentItem]?
    @State private var error: String?

    var body: some View {
        Screen {
            AsyncContent(value: items, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No deployments yet", emptyIcon: "shippingbox", emptyMessage: "Deploy the app to see its history here.", retry: { await load() }) { items in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(items) { item in
                        NavigationLink { DeploymentDetailView(deploymentID: item.id) } label: {
                            Card {
                                HStack(spacing: Spacing.m) {
                                    IconTile(systemName: item.kind == "rollback" ? "arrow.uturn.backward" : "shippingbox.fill", tint: tint(item))
                                    VStack(alignment: .leading, spacing: Spacing.xxs) {
                                        Text(verbatim: "#\(item.id) \(item.kind.capitalized)").appText(.bodyMedium)
                                        Text(subtitle(item)).appText(.caption).foregroundStyle(.secondary).lineLimit(1)
                                    }
                                    Spacer()
                                    if item.isRunning { ProgressView().controlSize(.small) }
                                    else { StatusPill(text: item.status.capitalized, state: item.failed ? .bad : .good) }
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .navigationTitle("Deployments")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task {
            while !Task.isCancelled {
                await load()
                let running = items?.contains { $0.isRunning } ?? false
                await store.tick(running ? 3 : 20)
            }
        }
    }

    private func tint(_ item: DeploymentItem) -> Color {
        if item.failed { return .statusDanger }
        if item.isRunning { return Brand.blue }
        return .statusSuccess
    }

    private func subtitle(_ item: DeploymentItem) -> String {
        var parts = [epochDate(item.startedAt).formatted(date: .abbreviated, time: .shortened)]
        if let sha = item.sha, !sha.isEmpty { parts.append(String(sha.prefix(7))) }
        if let actor = item.actor, !actor.isEmpty { parts.append(actor) }
        return parts.joined(separator: " · ")
    }

    private func load() async {
        do {
            let id = projectID
            items = try await model.call {
                try await $0.get([DeploymentItem].self, "/api/deployments", query: [URLQueryItem(name: "project", value: String(id)), URLQueryItem(name: "limit", value: "50")])
            }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

struct DeploymentDetailView: View {
    @Environment(LiveStore.self) private var store
    @Environment(AppModel.self) private var model
    let deploymentID: Int
    @State private var detail: DeploymentDetail?
    @State private var error: String?

    var body: some View {
        Screen {
            AsyncContent(value: detail, error: error, retry: { await load() }) { detail in
                VStack(spacing: Spacing.l) {
                    Card {
                        VStack(spacing: Spacing.s + 2) {
                            InfoRow(label: "Status", value: detail.deployment.status.capitalized)
                            if let stage = detail.deployment.stage, !stage.isEmpty { InfoRow(label: "Stage", value: stage) }
                            if let sha = detail.deployment.sha, !sha.isEmpty { InfoRow(label: "Commit", value: String(sha.prefix(8))) }
                            if let trigger = detail.deployment.trigger, !trigger.isEmpty { InfoRow(label: "Trigger", value: trigger) }
                            if let e = detail.deployment.error, !e.isEmpty { InfoRow(label: "Error", value: e) }
                        }
                    }
                    SectionTitle("Build log")
                    Card {
                        LazyVStack(alignment: .leading, spacing: Spacing.xxs) {
                            if detail.logs.isEmpty {
                                Text("No log lines.").appText(.footnote).foregroundStyle(.secondary)
                            }
                            ForEach(detail.logs) { line in
                                Text(line.message).appText(.monoSmall)
                                    .foregroundStyle(line.level == "error" ? Color.statusDanger : .primary)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle(String("Deployment #\(deploymentID)"))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task {
            while !Task.isCancelled {
                await load()
                let running = detail?.deployment.isRunning ?? false
                await store.tick(running ? 2 : 30)
            }
        }
    }

    private func load() async {
        do {
            let id = deploymentID
            detail = try await model.call { try await $0.get(DeploymentDetail.self, "/api/deployments/\(id)") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}
