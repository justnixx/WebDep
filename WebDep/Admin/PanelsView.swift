import SwiftUI

private func lastOpenedText(_ p: PanelProfile, isOpen: Bool) -> String {
    if isOpen { return p.host }
    guard let d = p.lastOpened else { return p.host }
    let f = RelativeDateTimeFormatter()
    f.unitsStyle = .full
    return "\(p.host) · opened \(f.localizedString(for: d, relativeTo: Date()))"
}

/// The tile under the Overview title: which panel is open. Tap it to switch.
struct PanelTile: View {
    @Environment(AppModel.self) private var model
    @Environment(LiveStore.self) private var store
    @State private var showSheet = false

    private var panel: PanelProfile? { model.registry.active }

    var body: some View {
        Button { showSheet = true } label: {
            BentoTile {
                HStack(spacing: Spacing.m) {
                    PanelIcon(symbol: panel?.icon ?? "server.rack", tint: Brand.blue)
                    VStack(alignment: .leading, spacing: Spacing.xxs) {
                        Text(panel?.name ?? "Panel").appText(.bodyStrong)
                        Text(panel?.host ?? "").appText(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    Spacer(minLength: Spacing.s)
                    StatusPill(text: store.overview != nil ? "Online" : (store.failure != nil ? "Can't reach" : "Loading"),
                               state: store.overview != nil ? .good : (store.failure != nil ? .bad : .idle))
                    Image(systemName: "chevron.up.chevron.down").font(.system(size: 11, weight: .bold)).foregroundStyle(.tertiary)
                        .accessibilityHidden(true)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Panel \(panel?.name ?? ""). Switch panel")
        .accessibilityIdentifier("panel.tile")
        .sheet(isPresented: $showSheet) { PanelSheet() }
    }
}

struct PanelIcon: View {
    let symbol: String
    var tint: Color = Brand.blue

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 18, weight: .semibold))
            .foregroundStyle(tint)
            .frame(width: 40, height: 40)
            .background(tint.opacity(0.14), in: Circle())
            .accessibilityHidden(true)
    }
}

/// The bottom sheet with every panel: tap one to open it. Edit shows Rename and Sign out on each.
struct PanelSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var editing = false
    @State private var renaming: PanelProfile?
    @State private var newName = ""
    @State private var newIcon = PanelRegistry.icons[0]
    @State private var removing: PanelProfile?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: Spacing.s + 2) {
                    ForEach(model.registry.panels) { p in row(p) }
                    Button { addPanel() } label: { Label("Add panel", systemImage: "plus") }
                        .buttonStyle(ActionButtonStyle())
                        .padding(.top, Spacing.xs)
                }
                .padding(.horizontal, Spacing.l).padding(.vertical, Spacing.s)
            }
            .scrollIndicators(.hidden)
            .background(Color.surfaceScreen.ignoresSafeArea())
            .navigationTitle("Your panels")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(editing ? "Done" : "Edit") { withAnimation(.snappy) { editing.toggle() } }
                        .accessibilityIdentifier("panels.edit")
                }
            }
            .appAlert("Rename panel", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
                TextField("Name", text: $newName)
                Button("Save") { if let r = renaming { model.renamePanel(r.id, to: newName, icon: newIcon) } }
                Button("Cancel", role: .cancel) {}
            }
            .confirmAlert("Sign out of \(removing?.name ?? "this panel")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })) {
                Button("Sign out", role: .destructive) { if let r = removing { Task { await model.removePanel(r.id); if model.registry.panels.isEmpty { dismiss() } } } }
            } message: {
                Text("This phone's session on that panel ends. Your other panels stay signed in.")
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Color.surfaceScreen)
    }

    @ViewBuilder private func row(_ p: PanelProfile) -> some View {
        let isOpen = p.id == model.registry.activeID
        Button {
            if !editing { model.switchPanel(p.id); dismiss() }
        } label: {
            BentoTile {
                HStack(spacing: Spacing.m) {
                    PanelIcon(symbol: p.icon, tint: isOpen ? Brand.blue : .secondary)
                    VStack(alignment: .leading, spacing: Spacing.xxs) {
                        Text(p.name).appText(.bodyStrong)
                        Text(lastOpenedText(p, isOpen: isOpen)).appText(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    Spacer(minLength: Spacing.s)
                    if isOpen { StatusPill(text: "Open", state: .good) }
                    else if !editing { Image(systemName: "chevron.right").appText(.footnoteStrong).foregroundStyle(.tertiary).accessibilityHidden(true) }
                }
                if editing {
                    HStack(spacing: Spacing.s) {
                        Button { newName = p.name; newIcon = p.icon; renaming = p } label: { Label("Rename", systemImage: "pencil").frame(maxWidth: .infinity, minHeight: 40) }
                            .buttonStyle(ActionButtonStyle())
                        Button(role: .destructive) { removing = p } label: { Label("Sign out", systemImage: "rectangle.portrait.and.arrow.right").frame(maxWidth: .infinity, minHeight: 40) }
                            .buttonStyle(ActionButtonStyle(tint: .red))
                    }
                    .transition(.opacity)
                }
            }
            .overlay(RoundedRectangle(cornerRadius: Radius.xl, style: .continuous).stroke(isOpen ? Brand.blue : .clear, lineWidth: 2))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(p.name), \(p.host)\(isOpen ? ", open" : "")")
    }

    /// Closes this sheet first, because the sign-in sheet cannot open on top of it.
    private func addPanel() {
        dismiss()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { model.addingPanel = true }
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

/// Admin, Panels: the same panels as a full screen.
struct PanelsView: View {
    @Environment(AppModel.self) private var model
    @State private var renaming: PanelProfile?
    @State private var newName = ""
    @State private var newIcon = PanelRegistry.icons[0]
    @State private var removing: PanelProfile?

    var body: some View {
        Screen {
            ForEach(model.registry.panels) { p in
                let isActive = p.id == model.registry.activeID
                BentoTile {
                    HStack(spacing: Spacing.m) {
                        PanelIcon(symbol: p.icon, tint: isActive ? Brand.blue : .secondary)
                        VStack(alignment: .leading, spacing: Spacing.xxs) {
                            Text(p.name).appText(.bodyStrong)
                            Text(lastOpenedText(p, isOpen: isActive)).appText(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer(minLength: Spacing.s)
                        if isActive { StatusPill(text: "Open", state: .good) }
                        Menu {
                            if !isActive { Button { model.switchPanel(p.id) } label: { Label("Open", systemImage: "arrow.right.circle") } }
                            Button { newName = p.name; newIcon = p.icon; renaming = p } label: { Label("Rename", systemImage: "pencil") }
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
            Button("Save") { if let r = renaming { model.renamePanel(r.id, to: newName, icon: newIcon) } }
            Button("Cancel", role: .cancel) {}
        }
        .confirmAlert("Sign out of \(removing?.name ?? "this panel")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })) {
            Button("Sign out", role: .destructive) { if let r = removing { Task { await model.removePanel(r.id) } } }
        } message: {
            Text("This phone's session on that panel ends. Your other panels stay signed in.")
        }
    }
}
