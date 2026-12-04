// futurega.me on the Apple Watch: say a hand, and finish it later in Hands on the phone (lib/watch.js).

import SwiftUI

@main
struct FuturegameWatchApp: App {
    @StateObject private var store = WatchStore()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
        }
    }
}

struct RootView: View {
    @EnvironmentObject var store: WatchStore

    var body: some View {
        NavigationStack {
            if store.paired {
                HomeView()
            } else {
                PairView()
            }
        }
    }
}

/// Pairing: a code shown here, typed into the phone app (Settings › Apple Watch).
struct PairView: View {
    @EnvironmentObject var store: WatchStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if let info = store.pairing {
                    Text("On your phone: futurega.me › Settings › Apple Watch. Type:")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Text(spaced(info.code))
                        .font(.system(size: 30, weight: .semibold, design: .monospaced))
                        .minimumScaleFactor(0.6)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity)
                    Button("Cancel", role: .cancel) { store.cancelPairing() }
                } else {
                    Text("Run your cash session from the wrist: stack, rebuy, pause and cash out.")
                        .font(.footnote)
                    if let m = store.pairMessage {
                        Text(m).font(.footnote).foregroundStyle(.orange)
                    }
                    Button {
                        Task { await store.startPairing() }
                    } label: {
                        Label("Pair", systemImage: "applewatch")
                    }
                }
            }
        }
        .navigationTitle("futurega.me")
        .task(id: store.pairing?.pairId) {
            if store.pairing != nil { await store.waitForPairing() }
        }
    }

    private func spaced(_ code: String) -> String {
        guard code.count == 6 else { return code }
        return String(code.prefix(3)) + " " + String(code.suffix(3))
    }
}

/// Say a hand: the system's own text input (dictation first), then what the server understood.
struct HomeView: View {
    @EnvironmentObject var store: WatchStore
    @State private var confirmUnpair = false

    var body: some View {
        List {
            // The cash session at the table (bankroll catalogue 31): its clock here, its buttons one tap in.
            Section("Cash") {
                if let c = store.cash {
                    NavigationLink {
                        CashView()
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(c.title).font(.footnote).lineLimit(1)
                            CashClock(session: c).font(.caption2).foregroundStyle(.secondary)
                        }
                    }
                } else {
                    Text("No cash session running. Start one on your phone.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            if store.handsAllowed {
                Section {
                    if store.sending {
                        HStack {
                            ProgressView()
                            Text("Reading the hand…").font(.footnote)
                        }
                    } else {
                        TextFieldLink(prompt: Text("Say the hand, street by street")) {
                            Label("Say a hand", systemImage: "mic.fill")
                        } onSubmit: { said in
                            Task { await store.send(said) }
                        }
                    }
                }
            }
            if store.handsAllowed && !store.hands.isEmpty {
                Section("Recent") {
                    ForEach(store.hands) { hand in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(hand.summary?.title ?? String(hand.text.prefix(40)))
                                .font(.footnote)
                                .lineLimit(1)
                            Text(statusLine(hand))
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                    }
                }
            }
            Section {
                Button("Unpair", role: .destructive) { confirmUnpair = true }
            }
        }
        .navigationTitle(store.handsAllowed ? "futurega.me" : "Cash")
        .task { await store.refresh() }
        .sheet(item: $store.outcome) { outcome in
            OutcomeView(outcome: outcome)
        }
        .confirmationDialog("Unpair this Watch?", isPresented: $confirmUnpair) {
            Button("Unpair", role: .destructive) { Task { await store.unpair() } }
        }
    }

    private func statusLine(_ hand: WatchHand) -> String {
        switch hand.status {
        case "done": return "Saved"
        case "parsed":
            if let q = hand.summary?.questions { return q == 0 ? "Ready to save on your phone" : "\(q) question\(q == 1 ? "" : "s") on your phone" }
            return "Waiting on your phone"
        case "failed": return "Not read yet: open it on your phone"
        default: return "Waiting on your phone"
        }
    }
}

struct OutcomeView: View {
    let outcome: SendOutcome
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                Label(outcome.title, systemImage: outcome.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                    .font(.headline)
                    .foregroundStyle(outcome.ok ? Color.green : Color.orange)
                ForEach(outcome.lines, id: \.self) { line in
                    Text(line).font(.footnote)
                }
                Text(outcome.next)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Button("Done") { dismiss() }
                    .padding(.top, 4)
            }
        }
    }
}

/// The cash session at the table (bankroll catalogue 31; lib/watch.js /api/watch/cash): the clock, what is in and the
/// last stack, then Stack, Rebuy, Pause or Resume and Cash out. An amount is said or written (the system's own input).
struct CashView: View {
    @EnvironmentObject var store: WatchStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if let c = store.cash {
                    Text(c.title).font(.headline).lineLimit(1)
                    if let room = c.room {
                        Text(room).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                    }
                    CashClock(session: c)
                        .font(.system(.title3, design: .rounded))
                        .monospacedDigit()
                    Text(figures(c)).font(.footnote).foregroundStyle(.secondary)
                    TextFieldLink(prompt: Text("Your stack now")) {
                        Label("Stack", systemImage: "square.stack.3d.up")
                    } onSubmit: { said in
                        act("stack", said)
                    }
                    Button {
                        Task { await store.cashAction("rebuy") }
                    } label: {
                        Label("Rebuy", systemImage: "plus.circle")
                    }
                    Button {
                        Task { await store.cashAction(c.paused ? "resume" : "pause") }
                    } label: {
                        Label(c.paused ? "Resume" : "Pause", systemImage: c.paused ? "play.fill" : "pause.fill")
                    }
                    TextFieldLink(prompt: Text("Cash out amount")) {
                        Label("Cash out", systemImage: "banknote")
                    } onSubmit: { said in
                        act("end", said)
                    }
                    if store.cashBusy { ProgressView() }
                    if let m = store.cashMessage {
                        Text(m).font(.footnote).foregroundStyle(.orange)
                    }
                } else {
                    Text(store.cashMessage ?? "No cash session running.").font(.footnote)
                }
            }
        }
        .disabled(store.cashBusy)
        .navigationTitle("Cash")
        .task { await store.refreshCash() }
    }

    private func act(_ action: String, _ said: String) {
        guard let v = WatchStore.amount(from: said) else {
            Task { @MainActor in store.cashMessage = "Say or write a number." }
            return
        }
        Task { await store.cashAction(action, amount: v) }
    }

    private func figures(_ c: CashSession) -> String {
        var parts = ["In \(CashMoney.text(c.buyIn, c.currency))"]
        if c.rebuys > 0 { parts.append("\(c.rebuys) rebuy\(c.rebuys == 1 ? "" : "s")") }
        if let s = c.stack { parts.append("stack \(CashMoney.text(s, c.currency))") }
        return parts.joined(separator: " · ")
    }
}

/// The session clock: counting up while it runs, standing still (and saying so) while paused.
struct CashClock: View {
    let session: CashSession

    var body: some View {
        if session.paused, let t = session.playedWhilePaused {
            Text("Paused · \(CashClock.hms(t))")
        } else if let start = session.clockStart {
            Text(start, style: .timer)
        } else {
            Text("Running")
        }
    }

    static func hms(_ t: TimeInterval) -> String {
        let s = Int(t)
        return String(format: "%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60)
    }
}

enum CashMoney {
    static func text(_ v: Double, _ currency: String) -> String {
        let f = NumberFormatter()
        f.numberStyle = .currency
        f.currencyCode = currency
        f.maximumFractionDigits = 0
        return f.string(from: NSNumber(value: v)) ?? "\(Int(v))"
    }
}
