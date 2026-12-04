// Home-screen widgets (bankroll catalogue 32, 2026-12-04; docs/catalogues/bankroll-standard: "This month's net, the
// bankroll, a running session; Hide money respected"). One widget, Bankroll, in three sizes:
// - small: this month's result over what was played, and the roll; while a cash session runs, the session instead
//   (the room, the game and stakes, its clock counting up by itself, the last stack and where it stands);
// - medium: the month on the left; on the right the running session, else the roll and the month's hours;
// - the lock screen's rectangle: the session's clock, else the month and the roll.
// It asks futurega.me itself (GET /api/widget, lib/widget.js) as the account, whose token the app keeps in a Keychain
// item both targets share (WidgetShare in AppDelegate.swift; the access group in keychain-access-groups, named by
// Info.plist's FGWidgetKeychainGroup), with Hide money (the device's own setting: every figure reads "$•••", no sign
// and no green or red) and the theme's colours. The last answer is kept, so a widget with no signal shows what it had.
// A tap opens the Bankroll, or Home while a session runs (its cash card).
//
// The views below use SwiftUI alone (no ActivityKit, no widget environment: the size is passed in), so
// scripts/widget-shots.sh can draw them on the Mac with ImageRenderer.

import SwiftUI
#if canImport(WidgetKit)
import WidgetKit
#endif
import Security

// MARK: - What the widget shows

/// GET /api/widget's answer (extra fields ignored).
struct BankrollSnapshot: Codable, Equatable {
    struct Month: Codable, Equatable {
        var label: String
        var net: Double
        var events: Int
        var sessions: Int
        var hours: Double
    }
    struct Roll: Codable, Equatable {
        var total: Double
        var bankrolls: Int
    }
    struct Cash: Codable, Equatable {
        var room: String
        var game: String
        var stakes: String
        var currency: String
        var startedAt: String
        var pausedAt: String?
        var pausedSecs: Double?
        var inPlay: Double
        var stack: Double?
        var result: Double?
    }
    var currency: String
    var month: Month
    var bankroll: Roll?
    var cash: Cash?
}

/// What the app handed over beside the token: Hide money and the theme's colours (#rrggbb by token).
struct BankrollPrefs: Equatable {
    var hideMoney = false
    var palette: [String: String] = [:]
}

enum BankrollState: Equatable {
    case figures(BankrollSnapshot)
    case signedOut
    case unreachable
}

/// The sizes the views are drawn at (the widget's family, without WidgetKit's environment).
enum BankrollSize { case small, medium, rectangle }

// MARK: - The design scheme (the app's tokens; the dark theme's where the app sent none)

private func bwHex(_ s: String?, _ fallback: UInt32) -> Color {
    var v = fallback
    if var t = s?.trimmingCharacters(in: .whitespacesAndNewlines) {
        if t.hasPrefix("#") { t.removeFirst() }
        if t.count == 6, let n = UInt32(t, radix: 16) { v = n }
    }
    return Color(.sRGB, red: Double((v >> 16) & 0xff) / 255, green: Double((v >> 8) & 0xff) / 255,
                 blue: Double(v & 0xff) / 255, opacity: 1)
}

struct BankrollLook {
    let surface, panel, text, muted, brand, pos, neg: Color

    init(_ p: [String: String]) {
        surface = bwHex(p["surface"], 0x1a1a1a)
        panel = bwHex(p["panel"], 0x242424)
        text = bwHex(p["text"], 0xe8e8e8)
        muted = bwHex(p["muted"], 0x828282)
        brand = bwHex(p["brand"], 0x3cc8e0)
        pos = bwHex(p["pos"], 0x46b877)
        neg = bwHex(p["neg"], 0xd4695f)
    }
}

/// The app's faces, bundled in the extension (Info.plist UIAppFonts): the display face for names, Univers Condensed
/// for every figure and label.
enum BankrollFace {
    static func display(_ size: CGFloat) -> Font { .custom("LibreBaskerville-Bold", fixedSize: size) }
    static func figure(_ size: CGFloat) -> Font { .custom("UniversLTStd-BoldCn", fixedSize: size) }
    static func label(_ size: CGFloat) -> Font { .custom("UniversLTStd-Cn", fixedSize: size) }
}

// MARK: - Figures

enum BankrollMoney {
    private static func formatter(_ code: String) -> NumberFormatter {
        let f = NumberFormatter()
        f.numberStyle = .currency
        f.locale = Locale(identifier: "en_US")
        f.currencyCode = code.isEmpty ? "USD" : code
        f.maximumFractionDigits = 0
        f.minimumFractionDigits = 0
        return f
    }

    /// "$1,240", "-$300": whole units.
    static func plain(_ v: Double, _ code: String) -> String {
        let r = v.rounded()
        let s = formatter(code).string(from: NSNumber(value: abs(r))) ?? "\(Int(abs(r)))"
        return (r < 0 ? "-" : "") + s
    }

    /// "+$1,240", "-$600", "$0".
    static func signed(_ v: Double, _ code: String) -> String {
        let r = v.rounded()
        return (r > 0 ? "+" : "") + plain(r, code)
    }

    /// What Hide money shows for any figure (utils/hide-money.js's "$•••", the currency's own sign).
    static func masked(_ code: String) -> String { formatter(code).currencySymbol + "\u{2022}\u{2022}\u{2022}" }
}

private func bwDate(_ s: String?) -> Date? {
    guard let s = s else { return nil }
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.date(from: s) ?? ISO8601DateFormatter().date(from: s)
}

private func bwClockText(_ seconds: Int) -> String {
    let t = max(0, seconds), h = t / 3600, m = (t % 3600) / 60, s = t % 60
    return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
}

/// The session's clock: the time played, counting up on its own (from its start moved on by its pauses), or, while
/// paused, standing still.
private func bwClock(_ c: BankrollSnapshot.Cash) -> Text {
    guard let start = bwDate(c.startedAt) else { return Text("\u{2014}") }
    let paused = c.pausedSecs ?? 0
    if let at = bwDate(c.pausedAt) { return Text(bwClockText(Int(at.timeIntervalSince(start) - paused))) }
    return Text(start.addingTimeInterval(paused), style: .timer)
}

private func bwPlural(_ n: Int, _ one: String, _ many: String) -> String { "\(n) \(n == 1 ? one : many)" }

/// "2 events · 3 cash", or in full ("2 events · 3 cash sessions") where there is room. The hours are the medium
/// widget's own box.
private func bwPlayed(_ m: BankrollSnapshot.Month, long: Bool) -> String {
    var parts: [String] = []
    if m.events > 0 { parts.append(bwPlural(m.events, "event", "events")) }
    if m.sessions > 0 { parts.append(long ? bwPlural(m.sessions, "cash session", "cash sessions") : "\(m.sessions) cash") }
    return parts.isEmpty ? "Nothing played yet" : parts.joined(separator: " \u{00b7} ")
}

private func bwGameName(_ c: BankrollSnapshot.Cash) -> String {
    let g = [c.game, c.stakes].filter { !$0.isEmpty }.joined(separator: " ")
    return g.isEmpty ? "Cash game" : g
}

/// A figure in its colour: green or red by its sign, the text colour at zero or while hidden.
private struct NetFigure: View {
    let look: BankrollLook
    let value: Double
    let currency: String
    let hidden: Bool
    let size: CGFloat

    var body: some View {
        let r = value.rounded()
        Text(hidden ? BankrollMoney.masked(currency) : BankrollMoney.signed(value, currency))
            .font(BankrollFace.figure(size))
            .monospacedDigit()
            .foregroundColor(hidden || r == 0 ? look.text : (r > 0 ? look.pos : look.neg))
            .lineLimit(1)
            .minimumScaleFactor(0.5)
    }
}

private struct SmallLabel: View {
    let text: String
    let color: Color
    var size: CGFloat = 10

    var body: some View {
        Text(text.uppercased())
            .font(BankrollFace.label(size))
            .tracking(0.8)
            .foregroundColor(color)
            .lineLimit(1)
    }
}

/// A figure over its label on the theme's panel colour, as the Live Activity's stat boxes.
private struct StatPanel: View {
    let look: BankrollLook
    let value: Text
    let label: String
    var valueColor: Color? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            SmallLabel(text: label, color: look.muted)
            value
                .font(BankrollFace.figure(20))
                .monospacedDigit()
                .foregroundColor(valueColor ?? look.text)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .padding(.horizontal, 10)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(look.panel))
    }
}

// MARK: - The views

/// The month: its name, the result, what was played.
private struct MonthBlock: View {
    let look: BankrollLook
    let snap: BankrollSnapshot
    let hidden: Bool
    let long: Bool
    let figureSize: CGFloat

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            SmallLabel(text: snap.month.label, color: look.muted, size: 11)
            NetFigure(look: look, value: snap.month.net, currency: snap.currency, hidden: hidden, size: figureSize)
            Text(bwPlayed(snap.month, long: long))
                .font(BankrollFace.label(12))
                .foregroundColor(look.muted)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
    }
}

/// The roll's line: "Bankroll" over its figure.
private struct RollLine: View {
    let look: BankrollLook
    let snap: BankrollSnapshot
    let hidden: Bool
    let size: CGFloat

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            SmallLabel(text: "Bankroll", color: look.muted)
            Text(rollText(snap, hidden))
                .font(BankrollFace.figure(size))
                .monospacedDigit()
                .foregroundColor(look.text)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
        }
    }
}

private func rollText(_ snap: BankrollSnapshot, _ hidden: Bool) -> String {
    guard let roll = snap.bankroll else { return "\u{2014}" }
    return hidden ? BankrollMoney.masked(snap.currency) : BankrollMoney.plain(roll.total, snap.currency)
}

/// The running session: the room, the game and stakes, the clock, and the last stack against where it stands.
private struct SessionBlock: View {
    let look: BankrollLook
    let cash: BankrollSnapshot.Cash
    let hidden: Bool
    let compact: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 2 : 3) {
            HStack(spacing: 5) {
                Circle().fill(cash.pausedAt == nil ? look.brand : look.muted).frame(width: 6, height: 6)
                SmallLabel(text: cash.room.isEmpty ? "Cash game" : cash.room, color: look.muted, size: 10)
            }
            Text(bwGameName(cash))
                .font(BankrollFace.display(compact ? 13 : 14))
                .foregroundColor(look.text)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            Spacer(minLength: 2)
            bwClock(cash)
                .font(BankrollFace.figure(compact ? 28 : 30))
                .monospacedDigit()
                .foregroundColor(look.text)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            SmallLabel(text: cash.pausedAt == nil ? "Session" : "Paused", color: look.muted)
            Spacer(minLength: 2)
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(stackLine)
                    .font(BankrollFace.label(12))
                    .foregroundColor(look.muted)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                Spacer(minLength: 0)
                if let r = cash.result {
                    NetFigure(look: look, value: r, currency: cash.currency, hidden: hidden, size: 15)
                }
            }
        }
    }

    private var stackLine: String {
        let money = { (v: Double) in hidden ? BankrollMoney.masked(cash.currency) : BankrollMoney.plain(v, cash.currency) }
        if let s = cash.stack { return "Stack " + money(s) }
        return "In " + money(cash.inPlay)
    }
}

/// A word or two where there are no figures: signed out, or nothing reached yet.
private struct NoticeBlock: View {
    let look: BankrollLook
    let title: String
    let line: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("futurega.me")
                .font(BankrollFace.display(14))
                .foregroundColor(look.text)
            Spacer(minLength: 0)
            Text(title)
                .font(BankrollFace.figure(17))
                .foregroundColor(look.text)
                .lineLimit(2)
            Text(line)
                .font(BankrollFace.label(12))
                .foregroundColor(look.muted)
                .lineLimit(3)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

struct BankrollWidgetBody: View {
    let state: BankrollState
    let prefs: BankrollPrefs
    let size: BankrollSize

    var body: some View {
        let look = BankrollLook(prefs.palette)
        switch state {
        case .signedOut:
            if size == .rectangle { rectangleNotice("Sign in to futurega.me") }
            else { NoticeBlock(look: look, title: "Your bankroll", line: "Sign in to the app to see this month and your roll here.") }
        case .unreachable:
            if size == .rectangle { rectangleNotice("futurega.me can't be reached") }
            else { NoticeBlock(look: look, title: "Not reached yet", line: "futurega.me will be asked again shortly.") }
        case .figures(let snap):
            figures(look, snap)
        }
    }

    @ViewBuilder
    private func figures(_ look: BankrollLook, _ snap: BankrollSnapshot) -> some View {
        let hidden = prefs.hideMoney
        switch size {
        case .small:
            if let cash = snap.cash {
                SessionBlock(look: look, cash: cash, hidden: hidden, compact: true)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    MonthBlock(look: look, snap: snap, hidden: hidden, long: false, figureSize: 34)
                    Spacer(minLength: 4)
                    RollLine(look: look, snap: snap, hidden: hidden, size: 20)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        case .medium:
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 0) {
                    MonthBlock(look: look, snap: snap, hidden: hidden, long: snap.cash == nil, figureSize: 36)
                    Spacer(minLength: 4)
                    if snap.cash != nil { RollLine(look: look, snap: snap, hidden: hidden, size: 20) }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                if let cash = snap.cash {
                    SessionBlock(look: look, cash: cash, hidden: hidden, compact: false)
                        .padding(10)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(look.panel))
                } else {
                    VStack(spacing: 8) {
                        StatPanel(look: look, value: Text(rollText(snap, hidden)), label: "Bankroll")
                        StatPanel(look: look, value: Text(snap.month.hours > 0 ? String(format: "%.1f h", snap.month.hours) : "\u{2014}"),
                                  label: "Hours this month")
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        case .rectangle:
            rectangle(snap, hidden)
        }
    }

    /// The lock screen: the system tints it, so it is all one colour; the figures carry the weight.
    @ViewBuilder
    private func rectangle(_ snap: BankrollSnapshot, _ hidden: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let cash = snap.cash {
                Text(bwGameName(cash) + (cash.room.isEmpty ? "" : " \u{00b7} " + cash.room))
                    .font(BankrollFace.label(13))
                    .lineLimit(1)
                bwClock(cash)
                    .font(BankrollFace.figure(22))
                    .monospacedDigit()
                    .lineLimit(1)
                if let r = cash.result {
                    Text(hidden ? BankrollMoney.masked(cash.currency) : BankrollMoney.signed(r, cash.currency))
                        .font(BankrollFace.label(13))
                        .lineLimit(1)
                } else {
                    Text(cash.pausedAt == nil ? "Session" : "Paused").font(BankrollFace.label(13))
                }
            } else {
                Text(snap.month.label).font(BankrollFace.label(13)).lineLimit(1)
                Text(hidden ? BankrollMoney.masked(snap.currency) : BankrollMoney.signed(snap.month.net, snap.currency))
                    .font(BankrollFace.figure(22))
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                Text("Bankroll " + rollText(snap, hidden))
                    .font(BankrollFace.label(13))
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func rectangleNotice(_ s: String) -> some View {
        Text(s).font(BankrollFace.label(13)).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - The data: the token from the shared Keychain item, the figures from futurega.me

enum BankrollShare {
    static let service = "me.futurega.widget"
    static let account = "settings"

    struct Settings {
        var token: String
        var api: String
        var prefs: BankrollPrefs
    }

    static func load() -> Settings? {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account, kSecReturnData as String: true,
                                kSecMatchLimit as String: kSecMatchLimitOne]
        if let g = Bundle.main.object(forInfoDictionaryKey: "FGWidgetKeychainGroup") as? String, g.contains("."), !g.hasPrefix(".") {
            q[kSecAttrAccessGroup as String] = g
        }
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data,
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let token = obj["token"] as? String, !token.isEmpty,
              let api = obj["api"] as? String, api.hasPrefix("https://") else { return nil }
        let prefs = BankrollPrefs(hideMoney: (obj["hideMoney"] as? Bool) ?? false,
                                  palette: (obj["palette"] as? [String: String]) ?? [:])
        return Settings(token: token, api: api, prefs: prefs)
    }
}

#if os(iOS)
struct BankrollEntry: TimelineEntry {
    var date: Date
    var state: BankrollState
    var prefs: BankrollPrefs

    static let sample = BankrollEntry(date: Date(), state: .figures(BankrollSnapshot(
        currency: "USD",
        month: .init(label: "December", net: 1240, events: 2, sessions: 3, hours: 14.5),
        bankroll: .init(total: 24310, bankrolls: 1), cash: nil)), prefs: BankrollPrefs())
}

enum BankrollLoader {
    private static let lastKey = "fg.widget.last"

    static func entry() async -> BankrollEntry {
        let now = Date()
        guard let s = BankrollShare.load() else {
            UserDefaults.standard.removeObject(forKey: lastKey)   // signed out: the last account's figures go too
            return BankrollEntry(date: now, state: .signedOut, prefs: BankrollPrefs())
        }
        let day: String = {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX")
            f.dateFormat = "yyyy-MM-dd"
            return f.string(from: now)
        }()
        if var c = URLComponents(string: s.api + "/widget") {
            c.queryItems = [URLQueryItem(name: "day", value: day)]
            if let url = c.url {
                var req = URLRequest(url: url)
                req.timeoutInterval = 12
                req.setValue("Bearer \(s.token)", forHTTPHeaderField: "Authorization")
                if let (data, resp) = try? await URLSession.shared.data(for: req), let code = (resp as? HTTPURLResponse)?.statusCode {
                    if code == 401 || code == 403 {
                        UserDefaults.standard.removeObject(forKey: lastKey)
                        return BankrollEntry(date: now, state: .signedOut, prefs: s.prefs)
                    }
                    if code == 200, let snap = try? JSONDecoder().decode(BankrollSnapshot.self, from: data) {
                        UserDefaults.standard.set(data, forKey: lastKey)
                        return BankrollEntry(date: now, state: .figures(snap), prefs: s.prefs)
                    }
                }
            }
        }
        // No answer: what the widget last had, else a word that it will ask again.
        if let data = UserDefaults.standard.data(forKey: lastKey), let snap = try? JSONDecoder().decode(BankrollSnapshot.self, from: data) {
            return BankrollEntry(date: now, state: .figures(snap), prefs: s.prefs)
        }
        return BankrollEntry(date: now, state: .unreachable, prefs: s.prefs)
    }
}

struct BankrollProvider: TimelineProvider {
    func placeholder(in context: Context) -> BankrollEntry { .sample }

    func getSnapshot(in context: Context, completion: @escaping (BankrollEntry) -> Void) {
        if context.isPreview { completion(.sample); return }
        Task { completion(await BankrollLoader.entry()) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<BankrollEntry>) -> Void) {
        Task {
            let e = await BankrollLoader.entry()
            // A session's clock counts by itself; its stack and the figures are asked again every 15 minutes while it
            // runs, else every 30 (iOS may stretch either). The app has it read again as it goes to the background.
            var running = false
            if case .figures(let snap) = e.state { running = snap.cash != nil }
            completion(Timeline(entries: [e], policy: .after(Date().addingTimeInterval(running ? 15 * 60 : 30 * 60))))
        }
    }
}

private extension View {
    @ViewBuilder
    func bankrollBackground(_ color: Color) -> some View {
        if #available(iOS 17.0, *) { containerBackground(for: .widget) { color } }
        else { padding().background(color) }
    }
}

struct BankrollWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: BankrollEntry

    var body: some View {
        let size: BankrollSize = family == .systemMedium ? .medium : family == .accessoryRectangular ? .rectangle : .small
        let running: Bool = { if case .figures(let s) = entry.state { return s.cash != nil }; return false }()
        BankrollWidgetBody(state: entry.state, prefs: entry.prefs, size: size)
            .bankrollBackground(size == .rectangle ? Color.clear : BankrollLook(entry.prefs.palette).surface)
            .widgetURL(URL(string: running ? "futurega.me://dashboard" : "futurega.me://bankroll"))
    }
}

struct BankrollWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "FuturegameBankroll", provider: BankrollProvider()) { entry in
            BankrollWidgetView(entry: entry)
        }
        .configurationDisplayName("Bankroll")
        .description("This month's result, your bankroll, and your cash session while it runs.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}
#endif
