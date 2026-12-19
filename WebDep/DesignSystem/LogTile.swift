import SwiftUI

/// Log lines inside a bento tile. Errors and warnings get a tinted band so they stand out.
struct LogLineText: View {
    let text: String
    let level: String

    private var tint: Color? {
        switch level.lowercased() {
        case "error", "fatal", "panic": .statusDanger
        case "warn", "warning": .statusWarning
        default: nil
        }
    }

    var body: some View {
        Text(text)
            .appText(.monoSmall)
            .foregroundStyle(tint ?? Color.primary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Spacing.s).padding(.vertical, 2)
            .background((tint ?? .clear).opacity(0.1), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

extension View {
    /// Puts a scrolling log in the same rounded tile as the rest of the app.
    func logTile() -> some View {
        self
            .background(Color.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
            .padding(.horizontal, Spacing.l)
            .padding(.vertical, Spacing.s)
    }
}
