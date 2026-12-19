import Charts
import SwiftUI

/// A rounded tile. Tiles are the building block of the Home and detail screens.
struct BentoTile<Content: View>: View {
    var title: LocalizedStringKey?
    var icon: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            if title != nil || icon != nil {
                HStack(spacing: Spacing.xs + 2) {
                    if let icon { Image(systemName: icon).appText(.footnoteStrong).foregroundStyle(.secondary).accessibilityHidden(true) }
                    if let title { Text(title).appText(.footnote).foregroundStyle(.secondary) }
                }
            }
            content
        }
        .padding(Spacing.m + Spacing.xxs)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
    }
}

/// A big number with an optional unit.
struct BigNumber: View {
    let value: String
    var unit: String?
    var tint: Color = .primary
    var size: CGFloat = 30

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Spacing.xs) {
            Text(value).font(.system(size: size, weight: .semibold, design: .rounded)).monospacedDigit().foregroundStyle(tint)
            if let unit { Text(unit).appText(.footnote).foregroundStyle(.secondary) }
        }
        .lineLimit(1).minimumScaleFactor(0.6)
    }
}

/// Eases the vertical scale of a graph towards where the data is. It zooms in on small bumps and
/// zooms back out when values rise, a little each frame, so the scale never jumps.
final class ScaleBox {
    var lo = 0.0, hi = 1.0
    private var ready = false

    func ease(toLow tl: Double, high th: Double) -> (Double, Double) {
        if !ready { lo = tl; hi = th; ready = true; return (lo, hi) }
        // Zoom out faster than in, so a rising value is never clipped.
        lo += (tl - lo) * (tl < lo ? 0.22 : 0.05)
        hi += (th - hi) * (th > hi ? 0.22 : 0.05)
        if hi - lo < 0.5 { hi = lo + 0.5 }
        return (lo, hi)
    }
}

/// A live line graph that moves forward smoothly. The right edge is "now", a few seconds late so
/// the line always has a next reading to glide towards. Values are smoothed, and the vertical
/// scale follows the visible data.
struct LiveSpark: View {
    let points: [SamplePoint]
    var tint: Color = Brand.blue
    var ceiling: Double?
    var height: CGFloat = 46
    /// Seconds of history on screen.
    var window: TimeInterval = 120
    /// How far behind real time the right edge sits.
    var delay: TimeInterval = 6
    /// 1 follows every reading, lower is smoother.
    var smoothing = 0.3
    var format: (Double) -> String = { $0 < 10 ? String(format: "%.1f%%", $0) : String(format: "%.0f%%", $0) }

    @State private var scale = ScaleBox()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var smoothed: [SamplePoint] {
        var out: [SamplePoint] = []
        for p in points.sorted(by: { $0.t < $1.t }) {
            out.append(SamplePoint(t: p.t, v: out.last.map { $0.v + (p.v - $0.v) * smoothing } ?? p.v))
        }
        return out
    }

    var body: some View {
        if points.count < 3 {
            Text("Collecting data…").appText(.micro).foregroundStyle(.tertiary)
                .frame(maxWidth: .infinity, minHeight: height, alignment: .bottomLeading)
        } else {
            TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { ctx in
                chart(now: reduceMotion ? (points.last?.t ?? ctx.date).addingTimeInterval(delay) : ctx.date)
            }
            .frame(height: height)
            .clipped()
            let raw = points.map(\.v)
            Text("Range \(format(raw.min() ?? 0)) to \(format(raw.max() ?? 0))").appText(.micro).foregroundStyle(.tertiary)
                .accessibilityLabel("Graph, latest \(format(raw.last ?? 0)), range \(format(raw.min() ?? 0)) to \(format(raw.max() ?? 0))")
        }
    }

    private func chart(now: Date) -> some View {
        let end = now.addingTimeInterval(-delay), start = end.addingTimeInterval(-window)
        let data = smoothed
        // The visible part plus one reading on each side, so the line meets both edges.
        let firstIn = data.firstIndex { $0.t >= start } ?? data.count
        let lastIn = data.lastIndex { $0.t <= end } ?? -1
        let from = max(0, firstIn - 1), to = min(data.count - 1, lastIn + 1)
        let shown = from <= to ? Array(data[from...to]) : []
        let inside = shown.filter { $0.t >= start && $0.t <= end }.map(\.v)
        let hiV = inside.max() ?? shown.map(\.v).max() ?? 1
        let loV = inside.min() ?? shown.map(\.v).min() ?? 0
        let pad = max((hiV - loV) * 0.25, max(hiV * 0.08, 0.4))
        let (lo, hi) = scale.ease(toLow: max(0, loV - pad), high: min(ceiling ?? .infinity, hiV + pad))
        return Chart {
            ForEach(Array(shown.enumerated()), id: \.offset) { _, p in
                AreaMark(x: .value("Time", p.t), yStart: .value("Base", lo), yEnd: .value("Value", p.v)).foregroundStyle(tint.opacity(0.14)).interpolationMethod(.monotone)
                LineMark(x: .value("Time", p.t), y: .value("Value", p.v)).foregroundStyle(tint).lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round)).interpolationMethod(.monotone)
            }
        }
        .chartXAxis(.hidden).chartYAxis(.hidden)
        .chartXScale(domain: start...end)
        .chartYScale(domain: lo...max(hi, lo + 0.5))
        .chartPlotStyle { $0.clipped() }
    }
}

/// A thin level bar: how full something is.
struct LevelBar: View {
    let fraction: Double
    var tint: Color = Brand.blue

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.primary.opacity(0.08))
                Capsule().fill(tint).frame(width: max(6, geo.size.width * min(max(fraction, 0), 1)))
            }
        }
        .frame(height: 6)
        .accessibilityElement()
        .accessibilityValue("\(Int(min(max(fraction, 0), 1) * 100)) percent")
    }
}

/// A ring showing a share, with text in the middle.
struct RingGauge: View {
    let fraction: Double
    var tint: Color = .statusSuccess
    var label: String

    var body: some View {
        ZStack {
            Circle().stroke(Color.primary.opacity(0.08), lineWidth: 8)
            Circle().trim(from: 0, to: min(max(fraction, 0), 1))
                .stroke(tint, style: StrokeStyle(lineWidth: 8, lineCap: .round))
                .rotationEffect(.degrees(-90))
            Text(label).appText(.footnoteStrong).monospacedDigit()
        }
        .frame(width: 64, height: 64)
        .accessibilityElement()
        .accessibilityLabel(label)
    }
}

/// Status as an icon and a word, never colour alone.
struct StatusPill: View {
    enum State { case good, warn, bad, idle }
    let text: String
    var state: State = .good

    private var tint: Color {
        switch state {
        case .good: .statusSuccess
        case .warn: .statusWarning
        case .bad: .statusDanger
        case .idle: .secondary
        }
    }

    private var icon: String {
        switch state {
        case .good: "checkmark.circle.fill"
        case .warn: "exclamationmark.triangle.fill"
        case .bad: "xmark.octagon.fill"
        case .idle: "pause.circle.fill"
        }
    }

    var body: some View {
        Label(text, systemImage: icon)
            .labelStyle(.titleAndIcon)
            .appText(.badge)
            .foregroundStyle(tint)
            .padding(.horizontal, Spacing.s).padding(.vertical, Spacing.xs)
            .background(tint.opacity(0.12), in: Capsule())
    }
}

extension Radius {
    static let xl: CGFloat = 22
}
