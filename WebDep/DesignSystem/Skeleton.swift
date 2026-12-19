import SwiftUI

/// A soft moving highlight, so a tile that is still loading looks alive. Still when Reduce Motion is on.
private struct Shimmer: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var phase: CGFloat = -1

    func body(content: Content) -> some View {
        content
            .overlay {
                if !reduceMotion {
                    GeometryReader { geo in
                        LinearGradient(colors: [.clear, Color.white.opacity(0.45), .clear], startPoint: .leading, endPoint: .trailing)
                            .frame(width: geo.size.width * 0.6)
                            .offset(x: phase * geo.size.width * 1.6)
                    }
                    .clipped()
                    .allowsHitTesting(false)
                }
            }
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(.linear(duration: 1.3).repeatForever(autoreverses: false)) { phase = 1 }
            }
    }
}

/// An empty rounded bar or block of the size something will have once it loads.
struct SkeletonBar: View {
    var width: CGFloat?
    var height: CGFloat = 14

    var body: some View {
        RoundedRectangle(cornerRadius: height / 2, style: .continuous)
            .fill(Color.primary.opacity(0.09))
            .frame(width: width, height: height)
    }
}

/// A tile-shaped placeholder: an icon circle and two lines, like most list rows.
struct SkeletonRow: View {
    var body: some View {
        BentoTile {
            HStack(spacing: Spacing.m) {
                Circle().fill(Color.primary.opacity(0.09)).frame(width: 40, height: 40)
                VStack(alignment: .leading, spacing: Spacing.s) {
                    SkeletonBar(width: 140, height: 14)
                    SkeletonBar(width: 90, height: 10)
                }
                Spacer()
                SkeletonBar(width: 56, height: 22)
            }
        }
        .modifier(Shimmer())
        .clipShape(RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
    }
}

/// A few placeholder rows, announced as loading to VoiceOver.
struct SkeletonList: View {
    var count = 3

    var body: some View {
        VStack(spacing: Spacing.s + 2) {
            ForEach(0..<count, id: \.self) { _ in SkeletonRow() }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading")
    }
}

/// The Overview screen's shape while its first answer is on the way.
struct SkeletonOverview: View {
    var body: some View {
        VStack(spacing: Spacing.s + 2) {
            SkeletonRow()
            block(height: 96)
            HStack(spacing: Spacing.s + 2) { block(height: 150); block(height: 150) }
            HStack(spacing: Spacing.s + 2) { block(height: 110); block(height: 110) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading")
    }

    private func block(height: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: Radius.xl, style: .continuous)
            .fill(Color.surfaceCard)
            .frame(height: height)
            .overlay(alignment: .topLeading) {
                VStack(alignment: .leading, spacing: Spacing.s) {
                    SkeletonBar(width: 70, height: 10)
                    SkeletonBar(width: 90, height: 24)
                }
                .padding(Spacing.m + Spacing.xxs)
            }
            .modifier(Shimmer())
            .clipShape(RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
    }
}
