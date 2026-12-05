// Draws the Watch complication's faces (ios/App/FuturegameWatchWidgets/CashComplication.swift) on the Mac, with
// ImageRenderer, as one sheet: each family at a 45 mm Watch's size, on a black face with the system's grey disc behind
// the circle. Built and run by scripts/watch-shots.sh; not part of the app.
import SwiftUI
import AppKit

private func iso(_ d: Date) -> String { ISO8601DateFormatter().string(from: d) }

private let running = CCSession(id: 1, game: "NLH", stakes: "2/5", room: "Parx Casino", currency: "USD", buyIn: 1000,
                                rebuys: 0, stack: 1640, startedAt: iso(Date().addingTimeInterval(-8040)), pausedAt: nil,
                                pausedSecs: 0)
private let down = CCSession(id: 2, game: "PLO", stakes: "5/5", room: "Borgata", currency: "USD", buyIn: 3000, rebuys: 1,
                             stack: 2250, startedAt: iso(Date().addingTimeInterval(-15000)), pausedAt: nil, pausedSecs: 600)
private let paused = CCSession(id: 3, game: "NLH", stakes: "1/3", room: "Wynn", currency: "USD", buyIn: 500, rebuys: 0,
                               stack: nil, startedAt: iso(Date().addingTimeInterval(-5400)),
                               pausedAt: iso(Date().addingTimeInterval(-300)), pausedSecs: 0)

private let states: [(String, CCState)] = [
    ("Running, up", .session(running)), ("Running, down", .session(down)), ("Paused, no stack yet", .session(paused)),
    ("No session", .none), ("Not paired", .unpaired),
]

private struct Face: View {
    let state: CCState
    let family: CCFamily

    var body: some View {
        switch family {
        case .circular:
            ZStack {
                Circle().fill(Color(white: 0.2))
                CashComplicationBody(state: state, family: .circular)
            }
            .frame(width: 50, height: 50)
        case .rectangular:
            CashComplicationBody(state: state, family: .rectangular)
                .frame(width: 178, height: 73, alignment: .leading)
        case .inline:
            CashComplicationBody(state: state, family: .inline)
                .font(.system(size: 15, weight: .medium))
                .lineLimit(1)
                .frame(width: 178, alignment: .center)
        case .corner:
            let face = CashComplicationBody(state: state, family: .corner)
            VStack(spacing: 2) {
                face.frame(width: 42, height: 42)
                Text(face.cornerLabel).font(.system(size: 10, weight: .semibold)).foregroundColor(.gray).lineLimit(1)
            }
            .frame(width: 90)
        }
    }
}

private struct Sheet: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("Cash session complication · 45 mm").font(.system(size: 15, weight: .semibold)).foregroundColor(.white)
            ForEach(states.indices, id: \.self) { i in
                let (caption, state) = states[i]
                VStack(alignment: .leading, spacing: 6) {
                    Text(caption).font(.system(size: 11)).foregroundColor(.gray)
                    HStack(alignment: .center, spacing: 22) {
                        Face(state: state, family: .circular)
                        Face(state: state, family: .rectangular)
                        Face(state: state, family: .corner)
                        Face(state: state, family: .inline)
                    }
                }
            }
        }
        .foregroundColor(.white)
        .padding(24)
        .background(Color.black)
        .environment(\.colorScheme, .dark)
    }
}

@main
struct Shots {
    @MainActor static func main() {
        let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "watch-shots.png"
        let r = ImageRenderer(content: Sheet())
        r.scale = 2
        guard let img = r.nsImage, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:]) else { fatalError("render failed") }
        try! png.write(to: URL(fileURLWithPath: out))
        print("wrote \(out)")
    }
}
