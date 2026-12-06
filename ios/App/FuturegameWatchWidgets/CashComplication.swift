// The Watch's complication (bankroll catalogue 31, 2026-12-05): the cash session on the watch face. Its clock counts
// up by itself (stands still while paused), with the game and stakes and, on the rectangle, the last stack against what
// went in. With no session: "No cash session"; on a Watch not paired: "Pair this Watch".
//
// It asks futurega.me itself (GET /api/watch/cash, lib/watch.js) with the Watch's own token, which the Watch app keeps
// in a Keychain item this extension shares (both targets' entitlements list the group FGWidgetKeychainGroup names;
// WatchAPI.swift's Keychain writes it there). The last answer is kept for a wrist with no signal. It asks again every
// 15 minutes while a session runs, else every 30, and the Watch app has it read again whenever the session changes
// there (WatchStore's `cash`). A session started on the phone shows at the next of those, or when the app is opened.
//
// The money line is privacySensitive: a locked or lowered Watch shows it redacted.

import Foundation
import Security
import SwiftUI
#if os(watchOS)
import WidgetKit
#endif

/// GET /api/watch/cash's session, as WatchAPI.swift's CashSession (buyIn: everything in so far, rebuys included).
struct CCSession: Codable, Equatable {
    let id: Int
    let game: String?
    let stakes: String?
    let room: String?
    let currency: String
    let buyIn: Double
    let rebuys: Int
    let stack: Double?
    let startedAt: String
    let pausedAt: String?
    let pausedSecs: Double

    /// "NLH 2/5", or the game alone, or "Cash game".
    var title: String {
        let words = [game, stakes].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
        return words.isEmpty ? "Cash game" : words
    }
    /// The circle's one word: the stakes, else the game, else "Cash".
    var short: String {
        if let s = stakes, !s.isEmpty { return s }
        if let g = game, !g.isEmpty { return g }
        return "Cash"
    }
    static func date(_ s: String?) -> Date? {
        guard let s else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)
    }
    var paused: Bool { pausedAt != nil }
    /// The start moved on by its closed pauses: Text(start, style: .timer) counts the time played.
    var clockStart: Date? { CCSession.date(startedAt).map { $0.addingTimeInterval(pausedSecs) } }
    /// Time played up to the pause in progress.
    var playedWhilePaused: TimeInterval? {
        guard let start = CCSession.date(startedAt), let p = CCSession.date(pausedAt) else { return nil }
        return max(0, p.timeIntervalSince(start) - pausedSecs)
    }
    /// The last stack against everything in; nil before a stack is posted.
    var result: Double? { stack.map { $0 - buyIn } }
}

enum CCState: Equatable {
    case session(CCSession)
    case none
    case unpaired
    /// Never answered, and nothing kept from before.
    case unreachable
}

enum CCFamily { case circular, rectangular, inline, corner }

enum CCMoney {
    static func text(_ v: Double, _ currency: String, signed: Bool = false) -> String {
        let f = NumberFormatter()
        f.numberStyle = .currency
        f.currencyCode = currency
        f.maximumFractionDigits = 0
        let body = f.string(from: NSNumber(value: abs(v))) ?? "\(Int(abs(v)))"
        if !signed { return v < 0 ? "-" + body : body }
        return (v > 0 ? "+" : v < 0 ? "\u{2212}" : "") + body
    }
    static func hms(_ t: TimeInterval) -> String {
        let s = Int(t)
        return String(format: "%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60)
    }
}

/// The clock: counting up while the session runs, the time played while it is paused.
struct CCClock: View {
    let session: CCSession
    var body: some View {
        if session.paused, let t = session.playedWhilePaused {
            Text(CCMoney.hms(t))
        } else if let start = session.clockStart {
            Text(start, style: .timer)
        } else {
            Text("Running")
        }
    }
}

/// Every family's face, plain SwiftUI (scripts/widget-shots draws it on the Mac too).
struct CashComplicationBody: View {
    let state: CCState
    let family: CCFamily

    var body: some View {
        switch family {
        case .circular: circular
        case .rectangular: rectangular
        case .inline: inline
        case .corner: corner
        }
    }

    private var mark: some View {
        Text("fg").font(.system(size: 20, weight: .bold, design: .serif))
    }

    @ViewBuilder private var circular: some View {
        switch state {
        case .session(let s):
            VStack(spacing: 0) {
                Text(s.paused ? "Paused" : s.short)
                    .font(.system(size: 10, weight: .semibold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .foregroundStyle(.secondary)
                CCClock(session: s)
                    .font(.system(size: 14, weight: .semibold, design: .rounded))
                    .monospacedDigit()
                    .multilineTextAlignment(.center)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
            }
            .padding(.horizontal, 4)
        default:
            mark
        }
    }

    @ViewBuilder private var rectangular: some View {
        VStack(alignment: .leading, spacing: 1) {
            switch state {
            case .session(let s):
                Text(s.title)
                    .font(.system(size: 15, weight: .semibold))
                    .lineLimit(1)
                HStack(spacing: 4) {
                    CCClock(session: s)
                        .font(.system(size: 15, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                        .lineLimit(1)
                    if s.paused {
                        Text("Paused").font(.system(size: 13)).foregroundStyle(.secondary)
                    }
                }
                moneyLine(s)
                    .font(.system(size: 13))
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    .privacySensitive()
            case .none:
                Text("futurega.me").font(.system(size: 15, weight: .semibold))
                Text("No cash session").font(.system(size: 13))
                Text("Start one on your phone").font(.system(size: 13)).foregroundStyle(.secondary)
            case .unpaired:
                Text("futurega.me").font(.system(size: 15, weight: .semibold))
                Text("Pair this Watch").font(.system(size: 13))
                Text("Open the app to pair").font(.system(size: 13)).foregroundStyle(.secondary)
            case .unreachable:
                Text("futurega.me").font(.system(size: 15, weight: .semibold))
                Text("No connection yet").font(.system(size: 13)).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func moneyLine(_ s: CCSession) -> some View {
        if let stack = s.stack, let r = s.result {
            let tint: Color = r > 0 ? Color.green : (r < 0 ? Color.red : Color.secondary)
            Text(CCMoney.text(stack, s.currency)) + Text("  ")
                + Text(CCMoney.text(r, s.currency, signed: true)).foregroundColor(tint)
        } else {
            Text("In \(CCMoney.text(s.buyIn, s.currency))").foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private var inline: some View {
        switch state {
        case .session(let s):
            if s.paused, let t = s.playedWhilePaused {
                Text("\(s.short) paused \(CCMoney.hms(t))")
            } else if let start = s.clockStart {
                Text("\(s.short) ") + Text(start, style: .timer)
            } else {
                Text(s.title)
            }
        case .none: Text("No cash session")
        case .unpaired: Text("Pair this Watch")
        case .unreachable: Text("futurega.me")
        }
    }

    @ViewBuilder private var corner: some View {
        switch state {
        case .session(let s):
            CCClock(session: s)
                .font(.system(size: 14, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.5)
        default:
            mark
        }
    }

    /// The corner's curved label.
    var cornerLabel: String {
        switch state {
        case .session(let s): return s.paused ? "\(s.short) paused" : s.title
        case .none: return "No cash session"
        case .unpaired: return "Pair this Watch"
        case .unreachable: return "futurega.me"
        }
    }
}

/// The Watch's token, from the Keychain item the Watch app shares (WatchAPI.swift's Keychain).
enum CCShare {
    static func token() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "me.futurega.watch",
            kSecAttrAccount as String: "token",
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
}

#if os(watchOS)
struct CashEntry: TimelineEntry {
    let date: Date
    let state: CCState

    static let sample = CashEntry(date: Date(), state: .session(CCSession(
        id: 0, game: "NLH", stakes: "2/5", room: "Parx", currency: "USD", buyIn: 1000, rebuys: 0, stack: 1640,
        startedAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(-2 * 3600 - 14 * 60)),
        pausedAt: nil, pausedSecs: 0)))
}

enum CashLoader {
    private static let keep = "fg.cash.last"

    private struct Answer: Decodable { let session: CCSession? }

    static func entry() async -> CashEntry {
        let now = Date()
        guard let token = CCShare.token() else { return CashEntry(date: now, state: .unpaired) }
        var req = URLRequest(url: URL(string: "https://futurega.me/api/watch/cash")!)
        req.timeoutInterval = 15
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if status == 401 {
                UserDefaults.standard.removeObject(forKey: keep)
                return CashEntry(date: now, state: .unpaired)
            }
            if (200..<300).contains(status), let a = try? JSONDecoder().decode(Answer.self, from: data) {
                if let s = a.session {
                    if let raw = try? JSONEncoder().encode(s) { UserDefaults.standard.set(raw, forKey: keep) }
                    return CashEntry(date: now, state: .session(s))
                }
                UserDefaults.standard.set(Data("null".utf8), forKey: keep)
                return CashEntry(date: now, state: .none)
            }
        } catch {
            // No signal on the wrist: what was last heard, below.
        }
        if let raw = UserDefaults.standard.data(forKey: keep) {
            if let s = try? JSONDecoder().decode(CCSession.self, from: raw) { return CashEntry(date: now, state: .session(s)) }
            return CashEntry(date: now, state: .none)
        }
        return CashEntry(date: now, state: .unreachable)
    }
}

struct CashProvider: TimelineProvider {
    func placeholder(in context: Context) -> CashEntry { .sample }

    func getSnapshot(in context: Context, completion: @escaping (CashEntry) -> Void) {
        if context.isPreview { completion(.sample); return }
        Task { completion(await CashLoader.entry()) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<CashEntry>) -> Void) {
        Task {
            let e = await CashLoader.entry()
            var minutes = 30.0
            if case .session = e.state { minutes = 15 }
            completion(Timeline(entries: [e], policy: .after(Date().addingTimeInterval(minutes * 60))))
        }
    }
}

struct CashComplicationView: View {
    @Environment(\.widgetFamily) private var widgetFamily
    let entry: CashEntry

    var body: some View {
        switch widgetFamily {
        case .accessoryCircular:
            CashComplicationBody(state: entry.state, family: .circular)
                .widgetAccentable()
                .containerBackground(for: .widget) { AccessoryWidgetBackground() }
        case .accessoryCorner:
            let face = CashComplicationBody(state: entry.state, family: .corner)
            face
                .widgetAccentable()
                .widgetLabel { Text(face.cornerLabel) }
                .containerBackground(for: .widget) { Color.clear }
        case .accessoryInline:
            CashComplicationBody(state: entry.state, family: .inline)
                .containerBackground(for: .widget) { Color.clear }
        default:
            CashComplicationBody(state: entry.state, family: .rectangular)
                .containerBackground(for: .widget) { Color.clear }
        }
    }
}

@main
struct CashComplication: Widget {
    /// WatchStore reloads this kind when the session changes in the Watch app.
    static let kind = "FuturegameCashComplication"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: CashComplication.kind, provider: CashProvider()) { entry in
            CashComplicationView(entry: entry)
        }
        .configurationDisplayName("Cash session")
        .description("Your cash session's clock and stack, from futurega.me.")
        .supportedFamilies([.accessoryRectangular, .accessoryCircular, .accessoryInline, .accessoryCorner])
    }
}
#endif
