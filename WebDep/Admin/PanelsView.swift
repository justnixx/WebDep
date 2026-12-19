import SwiftUI

/// The panel menu at the top of Overview: switch panel, or add another.
struct PanelSwitcher: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Menu {
            ForEach(model.registry.panels) { p in
                Button { model.switchPanel(p.id) } label: {
                    Label(p.name, systemImage: p.id == model.registry.activeID ? "checkmark" : "server.rack")
                }
            }
            Divider()
            Button { model.addingPanel = true } label: { Label("Add panel…", systemImage: "plus") }
        } label: {
            HStack(spacing: Spacing.xs) {
                Image(systemName: "server.rack").appText(.footnoteStrong)
                Text(model.registry.active?.name ?? "Panel").appText(.subheadStrong).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .bold))
            }
            .foregroundStyle(.primary)
            .padding(.horizontal, Spacing.m).frame(minHeight: 36)
        }
        .accessibilityLabel("Panel: \(model.registry.active?.name ?? "none"). Switch panel")
        .accessibilityIdentifier("panel.switcher")
    }
}

/// A one-time message from the app model, such as being signed out of a panel.
struct ModelNotice: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let text = model.notice {
            ErrorBanner(text: text)
                .onTapGesture { model.notice = nil }
                .task(id: text) {
                    try? await Task.sleep(for: .seconds(8))
                    if model.notice == text { model.notice = nil }
                }
        }
    }
}

/// Admin, Panels: every panel this phone is signed in to.
struct PanelsView: View {
    @Environment(AppModel.self) private var model
    @State private var renaming: PanelProfile?
    @State private var newName = ""
    @State private var removing: PanelProfile?

    var body: some View {
        Screen {
            ForEach(model.registry.panels) { p in
                let isActive = p.id == model.registry.activeID
                BentoTile {
                    HStack(spacing: Spacing.m) {
                        IconTile(systemName: "server.rack", tint: isActive ? Brand.blue : .gray)
                        VStack(alignment: .leading, spacing: Spacing.xxs) {
                            Text(p.name).appText(.bodyMedium)
                            Text(p.host).appText(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer(minLength: Spacing.s)
                        if isActive { StatusPill(text: "Open", state: .good) }
                        Menu {
                            if !isActive { Button { model.switchPanel(p.id) } label: { Label("Open", systemImage: "arrow.right.circle") } }
                            Button { newName = p.name; renaming = p } label: { Label("Rename", systemImage: "pencil") }
                            Button(role: .destructive) { removing = p } label: { Label("Sign out of this panel", systemImage: "rectangle.portrait.and.arrow.right") }
                        } label: {
                            Image(systemName: "ellipsis.circle").foregroundStyle(.secondary).frame(minWidth: 44, minHeight: 44)
                        }
                        .accessibilityLabel("Actions for \(p.name)")
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture { model.switchPanel(p.id) }
            }
            Button { model.addingPanel = true } label: { Label("Add panel", systemImage: "plus") }
                .buttonStyle(ActionButtonStyle())
            Text("Each panel has its own sign-in on this phone. You can open one at a time.")
                .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle("Panels")
        .navigationBarTitleDisplayMode(.inline)
        .appAlert("Rename panel", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $newName)
            Button("Save") { if let r = renaming { model.renamePanel(r.id, to: newName) } }
            Button("Cancel", role: .cancel) {}
        }
        .confirmAlert("Sign out of \(removing?.name ?? "this panel")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })) {
            Button("Sign out", role: .destructive) { if let r = removing { Task { await model.removePanel(r.id) } } }
        } message: {
            Text("This phone's session on that panel ends. Your other panels stay signed in.")
        }
    }
}
