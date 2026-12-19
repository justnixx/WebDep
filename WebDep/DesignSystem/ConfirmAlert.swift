import SwiftUI

// MARK: - Look of a dialog

/// What a dialog is about, so its icon and colour fit. Worked out from the title.
struct DialogLook {
    let icon: String
    let tint: Color

    init(title: String) {
        let t = title.lowercased()
        func has(_ words: String...) -> Bool { words.contains { t.contains($0) } }
        switch true {
        case has("delete", "remove", "uninstall", "forget"): self = .init(icon: "trash.fill", tint: .statusDanger)
        case has("stop"): self = .init(icon: "stop.fill", tint: .statusDanger)
        case has("restart", "reboot"): self = .init(icon: "arrow.clockwise", tint: .statusWarning)
        case has("restore", "roll back", "rollback"): self = .init(icon: "arrow.counterclockwise", tint: .statusWarning)
        case has("deploy"): self = .init(icon: "arrow.up.circle.fill", tint: Brand.blue)
        case has("update", "install", "switch"): self = .init(icon: "arrow.down.circle.fill", tint: Brand.blue)
        case has("rename"): self = .init(icon: "pencil", tint: Brand.blue)
        case has("folder"): self = .init(icon: "folder.badge.plus", tint: Brand.blue)
        case has("sign out", "log out"): self = .init(icon: "rectangle.portrait.and.arrow.right", tint: .statusWarning)
        default: self = .init(icon: "questionmark.circle.fill", tint: Brand.blue)
        }
    }

    private init(icon: String, tint: Color) { self.icon = icon; self.tint = tint }
}

private struct DialogDismissKey: EnvironmentKey { static let defaultValue: () -> Void = {} }
extension EnvironmentValues {
    var dialogDismiss: () -> Void {
        get { self[DialogDismissKey.self] }
        set { self[DialogDismissKey.self] = newValue }
    }
}

/// Buttons inside a dialog: filled for the main action, red for a destructive one, soft grey for Cancel.
struct DialogButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        DialogButtonBody(configuration: configuration)
    }
}

private struct DialogButtonBody: View {
    let configuration: ButtonStyleConfiguration
    @Environment(\.dialogDismiss) private var dismiss
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        let role = configuration.role
        configuration.label
            .appText(.bodyStrong)
            .foregroundStyle(role == .cancel ? Color.primary : Color.white)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(fill(role), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .opacity(enabled ? (configuration.isPressed ? 0.8 : 1) : 0.4)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .contentShape(Rectangle())
            // Closes the dialog when the finger lifts, after the button's own action has run.
            // (A tap gesture here would swallow the button's action, so this watches the press.)
            .onChange(of: configuration.isPressed) { was, now in
                guard was, !now, enabled else { return }
                Haptics.tap()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { dismiss() }
            }
    }

    private func fill(_ role: ButtonRole?) -> Color {
        switch role {
        case .some(.cancel): Color.primary.opacity(0.09)
        case .some(.destructive): .statusDanger
        default: Brand.blue
        }
    }
}

struct DialogFieldStyle: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        configuration
            .padding(.horizontal, Spacing.m).frame(minHeight: 46)
            .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

// MARK: - The dialog

private struct DialogCard<Actions: View, Message: View>: View {
    let title: String
    let autoCancel: Bool
    @ViewBuilder var actions: Actions
    @ViewBuilder var message: Message
    let close: () -> Void
    @State private var shown = false
    @Environment(AppModel.self) private var model

    /// Fades the card out first, then lets the system remove the (clear) cover.
    private func finish() {
        withAnimation(.easeIn(duration: 0.16)) { shown = false }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) { close() }
    }

    var body: some View {
        let look = DialogLook(title: title)
        ZStack {
            Color.black.opacity(shown ? 0.42 : 0).ignoresSafeArea()
                .onTapGesture { if autoCancel { finish() } }
                .accessibilityHidden(true)
            VStack(spacing: Spacing.m + 2) {
                Image(systemName: look.icon)
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundStyle(look.tint)
                    .frame(width: 56, height: 56)
                    .background(look.tint.opacity(0.14), in: Circle())
                    .accessibilityHidden(true)
                Text(title).appText(.title).multilineTextAlignment(.center)
                message
                    .appText(.subhead).foregroundStyle(.secondary).multilineTextAlignment(.center)
                VStack(spacing: Spacing.s + 2) {
                    actions
                    if autoCancel { Button("Cancel", role: .cancel) {} }
                }
                .buttonStyle(DialogButtonStyle())
                .textFieldStyle(DialogFieldStyle())
                .padding(.top, Spacing.xs)
            }
            .padding(Spacing.l + Spacing.xs)
            .frame(maxWidth: 340)
            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 30, style: .continuous))
            .shadow(color: .black.opacity(0.25), radius: 30, y: 12)
            .padding(.horizontal, Spacing.xl)
            .scaleEffect(shown ? 1 : 0.9)
            .opacity(shown ? 1 : 0)
            .environment(\.dialogDismiss, finish)
            .accessibilityAddTraits(.isModal)
        }
        .onAppear {
            model.dialogDepth += 1
            Haptics.warning()
            withAnimation(.spring(response: 0.35, dampingFraction: 0.82)) { shown = true }
        }
        .onDisappear { model.dialogDepth = max(0, model.dialogDepth - 1) }
    }
}

private struct DialogPresenter<Actions: View, Message: View>: ViewModifier {
    let title: String
    @Binding var isPresented: Bool
    let autoCancel: Bool
    @ViewBuilder var actions: Actions
    @ViewBuilder var message: Message

    func body(content: Content) -> some View {
        content.fullScreenCover(isPresented: $isPresented) {
            DialogCard(title: title, autoCancel: autoCancel, actions: { actions }, message: { message }, close: { isPresented = false })
                .presentationBackground(.clear)
        }
        .transaction { if isPresented { $0.disablesAnimations = true } }
    }
}

extension View {
    /// A centred, branded dialog with a Cancel button added for you.
    func confirmAlert<A: View, M: View>(
        _ title: String, isPresented: Binding<Bool>, titleVisibility: Visibility = .automatic,
        @ViewBuilder actions: () -> A, @ViewBuilder message: () -> M
    ) -> some View {
        modifier(DialogPresenter(title: title, isPresented: isPresented, autoCancel: true, actions: actions, message: message))
    }

    func confirmAlert<A: View>(
        _ title: String, isPresented: Binding<Bool>, titleVisibility: Visibility = .automatic,
        @ViewBuilder actions: () -> A
    ) -> some View {
        modifier(DialogPresenter(title: title, isPresented: isPresented, autoCancel: true, actions: actions, message: { EmptyView() }))
    }

    /// The same dialog for forms that bring their own buttons, such as typing a name to confirm.
    func appAlert<A: View, M: View>(
        _ title: String, isPresented: Binding<Bool>,
        @ViewBuilder actions: () -> A, @ViewBuilder message: () -> M
    ) -> some View {
        modifier(DialogPresenter(title: title, isPresented: isPresented, autoCancel: false, actions: actions, message: message))
    }

    func appAlert<A: View>(
        _ title: String, isPresented: Binding<Bool>,
        @ViewBuilder actions: () -> A
    ) -> some View {
        modifier(DialogPresenter(title: title, isPresented: isPresented, autoCancel: false, actions: actions, message: { EmptyView() }))
    }
}
