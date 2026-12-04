// Draws the Bankroll widget's views (ios/App/FuturegameWidgets/BankrollWidget.swift) on the Mac, with ImageRenderer,
// as one sheet: every size, a month up and one down, a session running and one paused, Hide money, signed out, in the
// dark and the light theme. The home screen's own frame is drawn around each (its corner and the 16-point content
// margin iOS 17 gives a widget); the lock screen's rectangle in white on a dark ground, as iOS tints it.
// Built and run by scripts/widget-shots.sh; not part of the app.
import SwiftUI
import AppKit
import CoreText

private let dark: [String: String] = ["surface": "#1a1a1a", "panel": "#242424", "text": "#e8e8e8", "muted": "#828282",
                                      "brand": "#3cc8e0", "pos": "#46b877", "neg": "#d4695f"]
private let light: [String: String] = ["surface": "#ffffff", "panel": "#ebebeb", "text": "#1a1a1a", "muted": "#707070",
                                       "brand": "#0e7490", "pos": "#12794a", "neg": "#b2453c"]

private func iso(_ d: Date) -> String { ISO8601DateFormatter().string(from: d) }

private let up = BankrollSnapshot(currency: "USD", month: .init(label: "December", net: 1240, events: 2, sessions: 3, hours: 14.5),
                                  bankroll: .init(total: 24310, bankrolls: 1), cash: nil)
private let down = BankrollSnapshot(currency: "USD", month: .init(label: "December", net: -860, events: 4, sessions: 1, hours: 5),
                                    bankroll: .init(total: 18275, bankrolls: 2), cash: nil)
private let quiet = BankrollSnapshot(currency: "EUR", month: .init(label: "January", net: 0, events: 0, sessions: 0, hours: 0),
                                     bankroll: .init(total: 3200, bankrolls: 1), cash: nil)
private let running = BankrollSnapshot(currency: "USD", month: up.month, bankroll: up.bankroll, cash: .init(
    room: "Borgata", game: "PLO", stakes: "5/5", currency: "USD", startedAt: iso(Date().addingTimeInterval(-6130)),
    pausedAt: nil, pausedSecs: 0, inPlay: 1500, stack: 2100, result: 600))
private let paused = BankrollSnapshot(currency: "USD", month: down.month, bankroll: down.bankroll, cash: .init(
    room: "Parx Casino", game: "NLH", stakes: "2/5", currency: "USD", startedAt: iso(Date().addingTimeInterval(-9000)),
    pausedAt: iso(Date().addingTimeInterval(-600)), pausedSecs: 900, inPlay: 1000, stack: nil, result: nil))

private struct Tile: View {
    let state: BankrollState
    let prefs: BankrollPrefs
    let size: BankrollSize
    let caption: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            tile
            Text(caption).font(.system(size: 11)).foregroundColor(.gray)
        }
    }

    @ViewBuilder private var tile: some View {
        switch size {
        case .rectangle:
            BankrollWidgetBody(state: state, prefs: prefs, size: size)
                .foregroundColor(.white)
                .frame(width: 160, height: 72, alignment: .leading)
                .padding(8)
                .background(RoundedRectangle(cornerRadius: 14).fill(Color(white: 0.18)))
        default:
            BankrollWidgetBody(state: state, prefs: prefs, size: size)
                .padding(16)
                .frame(width: size == .medium ? 338 : 158, height: 158)
                .background(BankrollLook(prefs.palette).surface)
                .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        }
    }
}

private struct Sheet: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            ForEach(Array([("Dark", dark), ("Light", light)].enumerated()), id: \.offset) { _, theme in
                let p = BankrollPrefs(hideMoney: false, palette: theme.1)
                let h = BankrollPrefs(hideMoney: true, palette: theme.1)
                Text(theme.0).font(.system(size: 15, weight: .semibold)).foregroundColor(.white)
                HStack(alignment: .top, spacing: 16) {
                    Tile(state: .figures(up), prefs: p, size: .small, caption: "Month up")
                    Tile(state: .figures(down), prefs: p, size: .small, caption: "Month down")
                    Tile(state: .figures(running), prefs: p, size: .small, caption: "Session running")
                    Tile(state: .figures(paused), prefs: p, size: .small, caption: "Paused, no stack yet")
                    Tile(state: .figures(running), prefs: h, size: .small, caption: "Hide money")
                    Tile(state: .signedOut, prefs: p, size: .small, caption: "Signed out")
                }
                HStack(alignment: .top, spacing: 16) {
                    Tile(state: .figures(up), prefs: p, size: .medium, caption: "Month, no session")
                    Tile(state: .figures(running), prefs: p, size: .medium, caption: "Session running")
                    Tile(state: .figures(up), prefs: h, size: .medium, caption: "Hide money")
                }
                HStack(alignment: .top, spacing: 16) {
                    Tile(state: .figures(quiet), prefs: p, size: .medium, caption: "Nothing played (EUR)")
                    Tile(state: .figures(paused), prefs: p, size: .medium, caption: "Paused")
                }
            }
            Text("Lock screen").font(.system(size: 15, weight: .semibold)).foregroundColor(.white)
            HStack(alignment: .top, spacing: 16) {
                Tile(state: .figures(up), prefs: BankrollPrefs(), size: .rectangle, caption: "Month")
                Tile(state: .figures(running), prefs: BankrollPrefs(), size: .rectangle, caption: "Session")
                Tile(state: .figures(running), prefs: BankrollPrefs(hideMoney: true), size: .rectangle, caption: "Hide money")
                Tile(state: .signedOut, prefs: BankrollPrefs(), size: .rectangle, caption: "Signed out")
            }
        }
        .padding(24)
        .background(Color(white: 0.08))
    }
}

@main
struct WidgetShots {
    @MainActor static func main() {
        let args = CommandLine.arguments
        guard args.count >= 3 else { print("usage: shots <fonts dir> <out.png>"); exit(2) }
        for f in ["LibreBaskerville-Bold.ttf", "UniversLTStd-BoldCn.ttf", "UniversLTStd-Cn.ttf"] {
            var err: Unmanaged<CFError>?
            if !CTFontManagerRegisterFontsForURL(URL(fileURLWithPath: args[1] + "/" + f) as CFURL, .process, &err) {
                print("font not registered: \(f)")
            }
        }
        let r = ImageRenderer(content: Sheet())
        r.scale = 2
        guard let img = r.nsImage, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:]) else { print("render failed"); exit(1) }
        try? png.write(to: URL(fileURLWithPath: args[2]))
        print(args[2])
    }
}
