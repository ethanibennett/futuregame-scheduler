// The FuturegameWidgets extension (Features 10, 2026-11-11): the event being played as a Live Activity on the
// lock screen and in the Dynamic Island. The FuturegameWidgetsExtension target (added 2026-11-15) compiles this
// folder, which Xcode keeps in sync: any file put here joins the target. iOS 16.2, bundle id
// app.futurega.me.beta.FuturegameWidgets, embedded in the App target for iOS only (Mac Catalyst has no Live
// Activities). The App target carries NSSupportsLiveActivities and the LiveActivityPlugin
// (ios/App/App/AppDelegate.swift) that starts, updates and ends the activity.
//
// Drawn in the app's design scheme (owner, 2026-11-15): the lock screen is Home's playing card (a band of the
// venue's colour across the top with the room's name, the event in the display face, three stat boxes: blinds
// over the level, the stack over its big blinds, the level's countdown), in the colours of the theme the player
// has chosen, sent when the activity starts. A widget does not inherit its host's fonts, so the app's faces are
// bundled here (Info.plist UIAppFonts): Libre Baskerville Bold for the event, Univers Condensed for every figure
// and label. They are the app's own TTFs (vite-app/public/fonts); the Baskerville bold file is renamed
// LibreBaskerville-Bold inside, since the shipped one kept the regular face's name and iOS registers a font by it.
//
// A running cash session is drawn too (owner, 2026-11-18: "Live activity should reflect cash games too"; kind
// "cash"), as Home's cash card: the room on the band, the game and stakes as the name with when it started under it,
// then the session's clock (counting up from its start by itself), what is in play, and the last stack over its
// result. The app sends the money as text, in the session's currency.
//
// Buttons (owner, 2026-11-29: "catching up on the things we're only partly doing like the Dynamic Island"): on iOS 17
// a cash session can be paused and resumed and take a rebuy of its first buy-in, and a tournament run re-entered,
// from the expanded island and the lock screen, without opening the app. Each is a LiveActivityIntent declared here
// and, field for field, in the App target (AppDelegate.swift), whose copy iOS runs in the app's process; the perform
// here does nothing. Stack opens the app at the stack entry (a number cannot be typed here).
// Since 2026-12-04 the expanded island draws the links alone (ActionRow's linksOnly): with any intent button it drew
// blank and a long press opened the app. The lock screen draws them all, as it did on the owner's phone.

import WidgetKit
import SwiftUI
import ActivityKit
import AppIntents

// Must match the App target's PlayingAttributes (AppDelegate.swift) field for field: ActivityKit decodes the
// state the app encodes.
struct PlayingAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var level: Int
        var blinds: String
        var levelEndsAt: Date?
        var stack: Int
        var bigBlinds: Int?
        var lateRegClosesAt: Date?
        var note: String?
        // A cash session's (owner, 2026-11-18): when it started (the clock counts up from it), and the Home
        // card's figures as text in the session's currency: what is in play, the last stack, the label under it
        // ("Stack +$840", "No update yet") and the result alone. All optional, so an older state still decodes.
        var startedAt: Date?
        var inPlay: String?
        var stackText: String?
        var stackLabel: String?
        var result: String?
        // A cash session paused (its clock stands at `elapsed` seconds), a tournament run's bullet and whether another
        // entry is open (2026-11-29). Optional, so an older state still decodes.
        var paused: Bool?
        var elapsed: Int?
        var canReenter: Bool?
        var bullet: Int?
        // A run not started yet (owner, 2026-11-30: "start the live activity when the event starts, with a button to
        // indicate when the user starts playing"): waiting for "I'm playing", and the event's start while it is ahead.
        // Optional, so an older state still decodes.
        var waiting: Bool?
        var startsAt: Date?
    }
    // "cash" for a cash session; nil for a tournament run (and every activity from an older app).
    var kind: String?
    var event: String
    var room: String
    // The app's look, sent at the start: the venue band's colour (#rrggbb) and the name on it, and the chosen
    // theme's colours (surface, panel, text, muted). Optional, so an activity from an older app still decodes.
    var strip: String?
    var stripLabel: String?
    var palette: [String: String]?
    // What the buttons act on (2026-11-29): the cash session (id, a rebuy's amount, currency) or the tournament (id,
    // starting stack).
    var sessionId: Int?
    var rebuyAmount: Int?
    var currency: String?
    var tournamentId: Int?
    var startingChips: Int?
}

// MARK: - The buttons' intents (run by the app: AppDelegate.swift declares the same ones and does the work)

@available(iOS 17.0, *)
struct IslandPauseIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Pause or resume the session"
    @Parameter(title: "Session") var sessionId: Int
    @Parameter(title: "Pause") var pause: Bool
    init() {}
    init(sessionId: Int, pause: Bool) { self.sessionId = sessionId; self.pause = pause }
    func perform() async throws -> some IntentResult { .result() }
}

@available(iOS 17.0, *)
struct IslandRebuyIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Add a rebuy"
    @Parameter(title: "Session") var sessionId: Int
    @Parameter(title: "Amount") var amount: Int
    init() {}
    init(sessionId: Int, amount: Int) { self.sessionId = sessionId; self.amount = amount }
    func perform() async throws -> some IntentResult { .result() }
}

@available(iOS 17.0, *)
struct IslandStartIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Start playing the tournament"
    @Parameter(title: "Tournament") var tournamentId: Int
    @Parameter(title: "Starting stack") var startingChips: Int
    init() {}
    init(tournamentId: Int, startingChips: Int) { self.tournamentId = tournamentId; self.startingChips = startingChips }
    func perform() async throws -> some IntentResult { .result() }
}

@available(iOS 17.0, *)
struct IslandReenterIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Re-enter the tournament"
    @Parameter(title: "Tournament") var tournamentId: Int
    @Parameter(title: "Bullet") var bullet: Int
    @Parameter(title: "Starting stack") var startingChips: Int
    init() {}
    init(tournamentId: Int, bullet: Int, startingChips: Int) { self.tournamentId = tournamentId; self.bullet = bullet; self.startingChips = startingChips }
    func perform() async throws -> some IntentResult { .result() }
}

// MARK: - The design scheme

private func hexValue(_ s: String?) -> UInt32? {
    guard var t = s?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
    if t.hasPrefix("#") { t.removeFirst() }
    guard t.count == 6 else { return nil }
    return UInt32(t, radix: 16)
}

private func rgb(_ v: UInt32) -> Color {
    Color(.sRGB, red: Double((v >> 16) & 0xff) / 255, green: Double((v >> 8) & 0xff) / 255,
          blue: Double(v & 0xff) / 255, opacity: 1)
}

private func rgb(_ s: String?, _ fallback: UInt32) -> Color { rgb(hexValue(s) ?? fallback) }

/// The theme's colours; the dark theme's tokens (styles.css) where the app sent none.
private struct Look {
    let surface: Color
    let panel: Color
    let text: Color
    let muted: Color
    let strip: Color

    init(_ a: PlayingAttributes) {
        let p = a.palette ?? [:]
        surface = rgb(p["surface"], 0x1a1a1a)
        panel = rgb(p["panel"], 0x242424)
        text = rgb(p["text"], 0xe8e8e8)
        muted = rgb(p["muted"], 0x828282)
        strip = rgb(a.strip, 0x3cc8e0)
    }

    /// The Dynamic Island is always black, whatever the theme: the dark theme's text colours.
    static let islandText = rgb(0xe8e8e8)
    static let islandMuted = rgb(0x828282)
    static let islandPanel = rgb(0x2a2a2a)
}

/// The app's faces: the display face for names, Univers Condensed for every figure and label.
private enum Face {
    static func display(_ size: CGFloat) -> Font { .custom("LibreBaskerville-Bold", fixedSize: size) }
    static func figure(_ size: CGFloat) -> Font { .custom("UniversLTStd-BoldCn", fixedSize: size) }
    static func label(_ size: CGFloat) -> Font { .custom("UniversLTStd-Cn", fixedSize: size) }
}

private func levelLabel(_ s: PlayingAttributes.ContentState) -> String {
    s.level > 0 ? "Level \(s.level)" : "Blinds"
}

private func stackLabel(_ s: PlayingAttributes.ContentState) -> String {
    if let bbs = s.bigBlinds { return "\(bbs) BB" }
    return "Stack"
}

private func isCash(_ a: PlayingAttributes) -> Bool { a.kind == "cash" }

private func nonEmpty(_ t: String?) -> String? {
    guard let t = t, !t.isEmpty else { return nil }
    return t
}

/// A cash session's clock: the time played, counting up on its own (from its start moved on by its pauses), or, while
/// paused, standing at the time played.
private func sessionClock(_ s: PlayingAttributes.ContentState) -> Text {
    if s.paused == true {
        let t = max(0, s.elapsed ?? 0)
        let h = t / 3600, m = (t % 3600) / 60, sec = t % 60
        return Text(h > 0 ? String(format: "%d:%02d:%02d", h, m, sec) : String(format: "%d:%02d", m, sec))
    }
    guard let start = s.startedAt else { return Text("\u{2014}") }
    return Text(start, style: .timer)
}

private func isPaused(_ s: PlayingAttributes.ContentState) -> Bool { s.paused == true }

/// Where Stack opens the app: its stack entry for this session or run.
private func stackURL(_ a: PlayingAttributes) -> URL? {
    if let id = a.sessionId { return URL(string: "futurega.me://dashboard?act=stack&s=\(id)") }
    if let id = a.tournamentId { return URL(string: "futurega.me://dashboard?act=stack&t=\(id)") }
    return URL(string: "futurega.me://dashboard")
}

private func rebuyLabel(_ a: PlayingAttributes) -> String {
    guard let amt = a.rebuyAmount, amt > 0 else { return "Rebuy" }
    let f = NumberFormatter()
    f.numberStyle = .currency
    f.currencyCode = a.currency ?? "USD"
    f.maximumFractionDigits = 0
    return "Rebuy " + (f.string(from: NSNumber(value: amt)) ?? "\(amt)")
}

private func isWaiting(_ s: PlayingAttributes.ContentState) -> Bool { s.waiting == true }

/// The event's start while it is still ahead (a waiting run's countdown).
private func startsIn(_ s: PlayingAttributes.ContentState) -> Date? {
    guard isWaiting(s), let t = s.startsAt, t > Date() else { return nil }
    return t
}

private func liveEnd(_ s: PlayingAttributes.ContentState) -> Date? {
    guard let end = s.levelEndsAt, end > Date() else { return nil }
    return end
}

// MARK: - The buttons

/// One button's face: a pill in the theme's panel colour (the island's own grey there), the label in the app's
/// condensed capitals.
private struct ActionFace: View {
    let label: String
    let fill: Color
    let ink: Color

    var body: some View {
        Text(label.uppercased())
            .font(Face.figure(12))
            .tracking(0.8)
            .foregroundColor(ink)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .frame(maxWidth: .infinity)
            .frame(height: 28)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(fill))
    }
}

/// The row of buttons: a cash session's Pause or Resume, Rebuy and Stack; a run's Stack and Re-enter (while another
/// entry is open); a run not started, I'm playing. Before iOS 17 there are no intents to run, so only the links.
/// `linksOnly` (the expanded island) draws the links alone: Stack, or Open (Home) for a run not started.
private struct ActionRow: View {
    let a: PlayingAttributes
    let s: PlayingAttributes.ContentState
    let fill: Color
    let ink: Color
    /* The island draws no Button(intent:) (owner, 2026-12-04, on the phone: holding the island "opens the app
       anyway"). Every island state with one drew its expanded presentation blank, in the simulator's pictures of 30 Nov
       and on the phone, and a long press then opened the app; the one state with only a Link (reg closed: Stack) drew.
       The lock screen draws the same intent buttons (the owner's photo of the same night: Resume, Rebuy $10, Stack), so
       they stay there, and the island's are debugged on a branch. */
    var linksOnly: Bool = false

    var body: some View {
        HStack(spacing: 8) {
          if isWaiting(s) {
            if linksOnly {
                // A run not started: Home, where Start Event is.
                if let url = URL(string: "futurega.me://dashboard") {
                    Link(destination: url) { ActionFace(label: "Open", fill: fill, ink: ink) }
                }
            } else {
                // A run not started: the one button says so (2026-11-30); before iOS 17 it opens Home.
                if #available(iOS 17.0, *) {
                    if let tid = a.tournamentId {
                        Button(intent: IslandStartIntent(tournamentId: tid, startingChips: a.startingChips ?? 0)) {
                            ActionFace(label: "I'm playing", fill: fill, ink: ink)
                        }.buttonStyle(.plain)
                    }
                } else if let url = URL(string: "futurega.me://dashboard") {
                    Link(destination: url) { ActionFace(label: "Open", fill: fill, ink: ink) }
                }
            }
          } else {
            if !linksOnly {
                if #available(iOS 17.0, *) {
                    if let id = a.sessionId {
                        Button(intent: IslandPauseIntent(sessionId: id, pause: !isPaused(s))) {
                            ActionFace(label: isPaused(s) ? "Resume" : "Pause", fill: fill, ink: ink)
                        }.buttonStyle(.plain)
                        if let amt = a.rebuyAmount, amt > 0 {
                            Button(intent: IslandRebuyIntent(sessionId: id, amount: amt)) {
                                ActionFace(label: rebuyLabel(a), fill: fill, ink: ink)
                            }.buttonStyle(.plain)
                        }
                    }
                }
            }
            if let url = stackURL(a) {
                Link(destination: url) { ActionFace(label: "Stack", fill: fill, ink: ink) }
            }
            if !linksOnly {
                if #available(iOS 17.0, *) {
                    if let tid = a.tournamentId, s.canReenter == true {
                        Button(intent: IslandReenterIntent(tournamentId: tid, bullet: max(1, s.bullet ?? 1), startingChips: a.startingChips ?? 0)) {
                            ActionFace(label: "Re-enter", fill: fill, ink: ink)
                        }.buttonStyle(.plain)
                    }
                }
            }
          }
        }
    }
}

// MARK: - The lock screen: Home's playing card

/// One of the card's three stat boxes: the figure over its label, on the theme's panel colour.
private struct StatBox: View {
    let look: Look
    let value: Text
    let label: String

    var body: some View {
        VStack(spacing: 4) {
            value
                .font(Face.figure(17))
                .monospacedDigit()
                .foregroundColor(look.text)
                .multilineTextAlignment(.center)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            Text(label.uppercased())
                .font(Face.label(10))
                .tracking(0.8)
                .foregroundColor(look.muted)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
        .padding(.horizontal, 4)
        .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(look.panel))
    }
}

/// A tournament run under the band, as Home's playing card: the event, then the blinds over the level, the stack over
/// its big blinds, and the level's countdown; late registration's countdown and a note under them.
private struct TournamentCardBody: View {
    let look: Look
    let event: String
    let s: PlayingAttributes.ContentState
    /// The button row follows (LockScreenCard): one line of name and tighter gaps, to stay inside the lock screen's
    /// 160 points.
    var tight: Bool = false

    private var lateRegEnds: Date? {
        guard let close = s.lateRegClosesAt, close > Date() else { return nil }
        return close
    }

    var body: some View {
        VStack(alignment: .leading, spacing: tight ? 6 : 10) {
            Text(event)
                .font(Face.display(15))
                .foregroundColor(look.text)
                .lineLimit(tight ? 1 : 2)
            HStack(spacing: 8) {
                StatBox(look: look, value: Text(s.blinds.isEmpty ? "\u{2014}" : s.blinds), label: levelLabel(s))
                StatBox(look: look, value: Text(s.stack > 0 ? s.stack.formatted() : "\u{2014}"), label: stackLabel(s))
                if let start = startsIn(s) {
                    StatBox(look: look, value: Text(timerInterval: Date()...start, countsDown: true), label: "Starts in")
                } else if let end = liveEnd(s) {
                    StatBox(look: look, value: Text(timerInterval: Date()...end, countsDown: true), label: "Live")
                } else {
                    StatBox(look: look, value: Text("\u{2014}"), label: "Clock")
                }
            }
            // One line under the boxes: late registration's countdown, and the note beside it.
            if lateRegEnds != nil || nonEmpty(s.note) != nil {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if let close = lateRegEnds {
                        (Text("LATE REG  ").font(Face.label(11)).foregroundColor(look.muted)
                            + Text(timerInterval: Date()...close, countsDown: true).font(Face.figure(12)).foregroundColor(look.text))
                            .monospacedDigit()
                            .lineLimit(1)
                    }
                    if let note = nonEmpty(s.note) {
                        Text(note)
                            .font(Face.label(11))
                            .foregroundColor(look.muted)
                            .lineLimit(1)
                    }
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 8)
        .padding(.bottom, tight ? 8 : 12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A cash session under the band, as Home's cash card: the game and stakes, when it started, then the session's clock,
/// what is in play, and the last stack over its result.
private struct CashCardBody: View {
    let look: Look
    let event: String
    let s: PlayingAttributes.ContentState
    /// The button row follows (LockScreenCard): tighter gaps, to stay inside the lock screen's 160 points.
    var tight: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: tight ? 8 : 10) {
            // The game and stakes, and when it started ("Since 2:37 AM") on the same line, at its right.
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(event)
                    .font(Face.display(15))
                    .foregroundColor(look.text)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if let note = nonEmpty(s.note) {
                    Text(note)
                        .font(Face.label(11))
                        .foregroundColor(look.muted)
                        .lineLimit(1)
                }
            }
            HStack(spacing: 8) {
                StatBox(look: look, value: sessionClock(s), label: isPaused(s) ? "Paused" : "Session")
                StatBox(look: look, value: Text(nonEmpty(s.inPlay) ?? "\u{2014}"), label: "In play")
                StatBox(look: look, value: Text(nonEmpty(s.stackText) ?? "\u{2014}"), label: nonEmpty(s.stackLabel) ?? "No update yet")
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 8)
        .padding(.bottom, tight ? 8 : 12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct LockScreenCard: View {
    let context: ActivityViewContext<PlayingAttributes>

    /* iOS gives a Live Activity on the lock screen 160 points at most and clips the rest, top and bottom alike: with
       the button row the cash card reached about 180 and lost the top of its band (owner, 2026-12-04, a photo: "the
       live activity is rendering cut off at the top on the lock screen"). The budget with the row, Univers lines 1em
       and Baskerville's about 1.24em: band 18, top 8, name 19, gap 8 or 6, boxes 43, a tournament's late reg line
       6 + 12, foot 8, buttons 28, foot 10: cash about 142, a tournament about 158. */
    var body: some View {
        let look = Look(context.attributes)
        let s = context.state
        let buttons = context.attributes.sessionId != nil || context.attributes.tournamentId != nil
        VStack(spacing: 0) {
            // The venue band across the top, as on Home's playing card: the room's name, white, tracked capitals.
            Text((context.attributes.stripLabel ?? context.attributes.room).uppercased())
                .font(Face.figure(11))
                .tracking(1.6)
                .foregroundColor(.white)
                .lineLimit(1)
                .frame(maxWidth: .infinity)
                .frame(height: 18)
                .background(look.strip)
            if isCash(context.attributes) {
                CashCardBody(look: look, event: context.attributes.event, s: s, tight: buttons)
            } else {
                TournamentCardBody(look: look, event: context.attributes.event, s: s, tight: buttons)
            }
            if buttons {
                ActionRow(a: context.attributes, s: s, fill: look.panel, ink: look.text)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 10)
            }
        }
        .activityBackgroundTint(look.surface)
        .activitySystemActionForegroundColor(look.text)
        .widgetURL(URL(string: "futurega.me://dashboard"))
    }
}

// MARK: - The widget

@main
struct FuturegameWidgetsBundle: WidgetBundle {
    var body: some Widget {
        PlayingActivityWidget()
        BankrollWidget()   // the home-screen and lock-screen widget (BankrollWidget.swift)
    }
}

struct PlayingActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: PlayingAttributes.self) { context in
            LockScreenCard(context: context)
        } dynamicIsland: { context in
            let look = Look(context.attributes)
            let s = context.state
            let cash = isCash(context.attributes)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    if cash {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(nonEmpty(s.stackText) ?? "\u{2014}")
                                .font(Face.figure(17)).monospacedDigit().foregroundColor(Look.islandText)
                            Text((nonEmpty(s.stackLabel) ?? "No update yet").uppercased())
                                .font(Face.label(10)).tracking(0.8).foregroundColor(Look.islandMuted)
                        }
                    } else {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(s.blinds.isEmpty ? "\u{2014}" : s.blinds)
                                .font(Face.figure(17)).monospacedDigit().foregroundColor(Look.islandText)
                            Text(levelLabel(s).uppercased())
                                .font(Face.label(10)).tracking(0.8).foregroundColor(Look.islandMuted)
                        }
                    }
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if cash {
                        VStack(alignment: .trailing, spacing: 2) {
                            sessionClock(s)
                                .font(Face.figure(17)).monospacedDigit().foregroundColor(Look.islandText)
                                .multilineTextAlignment(.trailing)
                                .frame(maxWidth: 80, alignment: .trailing)
                            Text(isPaused(s) ? "PAUSED" : "SESSION").font(Face.label(10)).tracking(0.8).foregroundColor(Look.islandMuted)
                        }
                    } else {
                        VStack(alignment: .trailing, spacing: 2) {
                            if let start = startsIn(s) {
                                Text(timerInterval: Date()...start, countsDown: true)
                                    .font(Face.figure(17)).monospacedDigit().foregroundColor(Look.islandText)
                                    .multilineTextAlignment(.trailing)
                                    .frame(maxWidth: 72, alignment: .trailing)
                                Text("STARTS IN").font(Face.label(10)).tracking(0.8).foregroundColor(Look.islandMuted)
                            } else if let end = liveEnd(s) {
                                Text(timerInterval: Date()...end, countsDown: true)
                                    .font(Face.figure(17)).monospacedDigit().foregroundColor(Look.islandText)
                                    .multilineTextAlignment(.trailing)
                                    .frame(maxWidth: 72, alignment: .trailing)
                                Text("LIVE").font(Face.label(10)).tracking(0.8).foregroundColor(Look.islandMuted)
                            } else {
                                Text(s.stack > 0 ? s.stack.formatted() : "\u{2014}")
                                    .font(Face.figure(17)).monospacedDigit().foregroundColor(Look.islandText)
                                Text(stackLabel(s).uppercased()).font(Face.label(10)).tracking(0.8).foregroundColor(Look.islandMuted)
                            }
                        }
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 8) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            RoundedRectangle(cornerRadius: 2, style: .continuous)
                                .fill(look.strip)
                                .frame(width: 4, height: 14)
                            Text(context.attributes.event)
                                .font(Face.display(13)).foregroundColor(Look.islandText).lineLimit(1)
                            Spacer(minLength: 4)
                            if cash {
                                Text(nonEmpty(s.inPlay) ?? "\u{2014}")
                                    .font(Face.figure(13)).monospacedDigit().foregroundColor(Look.islandText)
                                + Text("  IN PLAY")
                                    .font(Face.label(11)).foregroundColor(Look.islandMuted)
                            } else if liveEnd(s) != nil || isWaiting(s) {
                                Text(s.stack > 0 ? s.stack.formatted() : "\u{2014}")
                                    .font(Face.figure(13)).monospacedDigit().foregroundColor(Look.islandText)
                                + Text(s.bigBlinds.map { "  \($0) BB" } ?? "")
                                    .font(Face.label(11)).foregroundColor(Look.islandMuted)
                            }
                        }
                        if context.attributes.sessionId != nil || context.attributes.tournamentId != nil {
                            ActionRow(a: context.attributes, s: s, fill: Look.islandPanel, ink: Look.islandText, linksOnly: true)
                        }
                    }
                }
            } compactLeading: {
                HStack(spacing: 4) {
                    RoundedRectangle(cornerRadius: 2, style: .continuous)
                        .fill(look.strip)
                        .frame(width: 4, height: 14)
                    if cash {
                        Text(nonEmpty(s.result) ?? "$")
                            .font(Face.figure(14)).monospacedDigit().foregroundColor(Look.islandText)
                    } else {
                        Text(s.level > 0 ? "L\(s.level)" : "\u{2014}")
                            .font(Face.figure(14)).foregroundColor(Look.islandText)
                    }
                }
            } compactTrailing: {
                if cash {
                    sessionClock(s)
                        .font(Face.figure(14)).monospacedDigit().foregroundColor(Look.islandText)
                        .multilineTextAlignment(.trailing)
                        .frame(maxWidth: 56)
                } else if let end = liveEnd(s) {
                    Text(timerInterval: Date()...end, countsDown: true)
                        .font(Face.figure(14)).monospacedDigit().foregroundColor(Look.islandText)
                        .multilineTextAlignment(.trailing)
                        .frame(maxWidth: 44)
                } else {
                    Text(s.blinds)
                        .font(Face.figure(14)).monospacedDigit().foregroundColor(Look.islandText)
                }
            } minimal: {
                Text(cash ? "$" : (s.level > 0 ? "L\(s.level)" : "FG"))
                    .font(Face.figure(13)).foregroundColor(look.strip)
            }
            .keylineTint(look.strip)
            .widgetURL(URL(string: "futurega.me://dashboard"))
        }
    }
}
