import SwiftUI

/// Bemaßter Grundriss. Grün ist genau genug, Orange noch nachzumessen.
struct PlanView: View {
    let plan: AdjustedPlan
    var projections: [(wall: Int, size: Projection.Size)] = []
    /// Wände, die im Scan doppelt erfasst sind, gestrichelt.
    var doubled: Set<Int> = []
    /// Hervorgehobene Wand.
    var wall: Int?
    var diagonal: (from: Int, to: Int)?

    var body: some View {
        Canvas { g, size in
            let xs = plan.corners.map(\.x), ys = plan.corners.map(\.y), w = xs.max()! - xs.min()!, h = ys.max()! - ys.min()!
            let margin = 24.0, k = min((size.width - 2 * margin) / w, (size.height - 2 * margin) / h)
            func at(_ p: Vec) -> CGPoint { CGPoint(x: size.width / 2 + (p.x - xs.min()! - w / 2) * k, y: size.height / 2 - (p.y - ys.min()! - h / 2) * k) }
            func line(_ a: Vec, _ b: Vec) -> Path { Path { $0.move(to: at(a)); $0.addLine(to: at(b)) } }

            g.fill(Path { $0.addLines(plan.corners.map(at)); $0.closeSubpath() }, with: .color(.secondary.opacity(0.08)))
            for p in projections {
                let a = plan.corners[p.wall], u = (plan.corners.at(p.wall + 1) - a).unit, inward = Vec(u.y, -u.x), s = p.size
                let box = Path {
                    $0.addLines([a + u * s.offset, a + u * (s.offset + s.width), a + u * (s.offset + s.width) + inward * s.depth, a + u * s.offset + inward * s.depth].map(at))
                    $0.closeSubpath()
                }
                g.fill(box, with: .color(.secondary.opacity(0.25)))
                g.stroke(box, with: .color(.secondary), lineWidth: 1.5)
            }
            if let d = diagonal { g.stroke(line(plan.corners[d.from], plan.corners[d.to]), with: .color(.accentColor), style: .init(lineWidth: 1.5, dash: [6, 4])) }

            for i in plan.corners.indices {
                let a = plan.corners[i], b = plan.corners.at(i + 1), u = (b - a).unit, inward = Vec(u.y, -u.x)
                let color: Color = wall == i ? .accentColor : plan.uncertainty[i] <= AdjustedPlan.goal ? .green : .orange
                g.stroke(line(a, b), with: .color(color), style: doubled.contains(i) ? .init(lineWidth: wall == i ? 6 : 4, dash: [9, 5]) : .init(lineWidth: wall == i ? 6 : 4, lineCap: .round))
                for o in plan.openings where o.wall == i {
                    let p = line(a + u * o.offset, a + u * (o.offset + o.width))
                    g.stroke(p, with: .color(Color(.systemBackground)), lineWidth: 7)
                    if o.kind != .passage { g.stroke(p, with: .color(o.kind == .window ? .cyan : .brown), lineWidth: 2.5) }
                }
                let mid = at((a + b) * 0.5), side = CGPoint(x: mid.x + inward.x * 15, y: mid.y - inward.y * 15)
                g.draw(Text("\(i + 1)").font(.footnote.bold()).foregroundStyle(color), at: side)
            }
        }
        .accessibilityElement()
        .accessibilityLabel("Grundriss mit \(plan.corners.count) Wänden, \(decimal(abs(plan.corners.signedArea), digits: 1)) Quadratmeter")
    }
}
