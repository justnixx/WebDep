import SwiftUI

// MARK: - Containers

struct Card<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        content
            .padding(Spacing.m + Spacing.xxs)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
    }
}

/// Standard screen: soft grouped background, a stack of cards, no scroll indicator.
struct Screen<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        ScrollView {
            VStack(spacing: Spacing.l + Spacing.xs) { content }
                .padding(.horizontal, Spacing.l)
                .padding(.vertical, Spacing.s + Spacing.xxs)
        }
        .scrollIndicators(.hidden)
        .background(Color.surfaceScreen.ignoresSafeArea())
    }
}

struct SectionTitle: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text).appText(.title)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }
}

/// A tappable card row that pushes a screen.
struct LinkRow: View {
    let icon: String
    let title: LocalizedStringKey
    var subtitle: LocalizedStringKey?

    var body: some View {
        Card {
            HStack(spacing: Spacing.m) {
                IconTile(systemName: icon)
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text(title).appText(.bodyMedium)
                    if let subtitle { Text(subtitle).appText(.caption).foregroundStyle(.secondary) }
                }
                Spacer()
                Image(systemName: "chevron.right").appText(.footnoteStrong).foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            }
        }
    }
}

// MARK: - Small pieces

struct IconTile: View {
    let systemName: String
    var tint: Color = Brand.blue
    @ScaledMetric(relativeTo: .body) private var side: CGFloat = 34

    var body: some View {
        Image(systemName: systemName)
            .appText(.subheadStrong)
            .foregroundStyle(tint)
            .frame(width: side, height: side)
            .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: Radius.s, style: .continuous))
            .accessibilityHidden(true)
    }
}

struct StatusDot: View {
    let color: Color
    var glow = false
    @ScaledMetric(relativeTo: .body) private var side: CGFloat = 10

    var body: some View {
        Circle().fill(color).frame(width: side, height: side)
            .shadow(color: glow ? color.opacity(0.7) : .clear, radius: Spacing.xs)
            .accessibilityHidden(true)
    }
}

struct Badge: View {
    let text: String
    var tint: Color = .secondary

    var body: some View {
        Text(text)
            .appText(.badge)
            .foregroundStyle(tint)
            .padding(.horizontal, Spacing.s - 1)
            .padding(.vertical, Spacing.xs - 1)
            .background(tint.opacity(0.14), in: Capsule())
    }
}

/// One label/value line inside a card.
struct InfoRow: View {
    let label: LocalizedStringKey
    let value: String

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(.secondary)
            Spacer(minLength: Spacing.m)
            Text(value).multilineTextAlignment(.trailing).textSelection(.enabled)
        }
        .appText(.subhead)
        .accessibilityElement(children: .combine)
    }
}

struct StatTile: View {
    let title: LocalizedStringKey
    let value: String
    let icon: String
    let tint: Color

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: Spacing.s - 2) {
                Image(systemName: icon).foregroundStyle(tint).accessibilityHidden(true)
                Text(value).appText(.headline).lineLimit(1).minimumScaleFactor(0.7)
                Text(title).appText(.caption).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

struct MeterBar: View {
    let title: LocalizedStringKey
    let fraction: Double
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text(title).appText(.micro).foregroundStyle(.secondary)
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.statusIdle.opacity(0.2))
                    Capsule().fill(tint).frame(width: geo.size.width * min(max(fraction, 0), 1))
                }
            }
            .frame(height: Spacing.s - 2)
            Text(detail).appText(.microNumeric)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    private var tint: Color {
        fraction > 0.9 ? .statusDanger : (fraction > 0.75 ? .statusWarning : Brand.blue)
    }
}

// MARK: - Banners

struct ErrorBanner: View {
    let text: String

    var body: some View {
        Label(text, systemImage: "exclamationmark.triangle.fill")
            .appText(.footnote)
            .foregroundStyle(Color.statusDanger)
            .padding(Spacing.m)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.statusDanger.opacity(0.1), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
            .accessibilityIdentifier("banner.error")
    }
}

/// A short confirmation. It fades away on its own after a few seconds, so it never lingers.
struct NoticeBanner: View {
    let text: String
    @State private var visible = true

    var body: some View {
        Group {
            if visible {
                Label(text, systemImage: "checkmark.circle.fill")
                    .appText(.footnote)
                    .foregroundStyle(Color.statusSuccess)
                    .padding(Spacing.m)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.statusSuccess.opacity(0.1), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
                    .accessibilityIdentifier("banner.notice")
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .task(id: text) {
            visible = true
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { withAnimation(.easeOut(duration: 0.3)) { visible = false } }
        }
    }
}

// MARK: - Inputs and buttons

struct FieldBox<Content: View>: View {
    let icon: String
    @ViewBuilder var content: Content

    var body: some View {
        HStack(spacing: Spacing.s + 2) {
            Image(systemName: icon).foregroundStyle(.secondary).frame(width: Spacing.xl - Spacing.xs)
                .accessibilityHidden(true)
            content
        }
        .padding(.horizontal, Spacing.m + Spacing.xxs)
        .padding(.vertical, Spacing.m + 1)
        .background(Color.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.m + 2, style: .continuous))
    }
}

/// The one prominent action on a screen.
struct BrandButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .appText(.headline)
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, minHeight: 44)
            .padding(.vertical, Spacing.xs)
            .background(Brand.gradient.opacity(isEnabled ? 1 : 0.4), in: RoundedRectangle(cornerRadius: Radius.m + 2, style: .continuous))
            .opacity(configuration.isPressed ? 0.85 : 1)
    }
}

/// Secondary and destructive actions: tinted, quiet, at least 44pt tall.
struct ActionButtonStyle: ButtonStyle {
    var tint: Color = Brand.blue
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .appText(.subheadStrong)
            .foregroundStyle(tint)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(tint.opacity(configuration.isPressed ? 0.25 : 0.13), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
            .opacity(isEnabled ? 1 : 0.45)
    }
}

// MARK: - Helpers

/// The failure text of an error, or nil when the task was simply cancelled.
func describe(_ error: Error) -> String? {
    if error is CancellationError { return nil }
    if let url = error as? URLError, url.code == .cancelled { return nil }
    return error.localizedDescription
}
