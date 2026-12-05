// futurega.me on the Apple Watch (owner, 2026-11-19: "Apple Watch: dictation through quick add").
// The server half is lib/watch.js: the Watch pairs by a six-digit code typed into the phone app (Settings ›
// Apple Watch), then sends what was said to POST /api/watch/hands, where quick add reads it as speech.
// The Watch's token opens /api/watch/* only and lives in the Keychain.

import Foundation
import Security
import WatchKit

struct PairInfo: Decodable { let pairId: String; let code: String; let expiresAt: Double }
struct PairStatus: Decodable { let status: String; let token: String? }
struct HandSummary: Decodable, Hashable { let title: String; let lines: [String]; let questions: Int?; let next: String }
struct SendResult: Decodable { let id: Int; let status: String; let summary: HandSummary?; let kept: Bool?; let message: String? }
struct WatchHand: Decodable, Identifiable, Hashable {
    let id: Int
    let createdAt: Double
    let status: String
    let text: String
    let summary: HandSummary?
    let error: String?
}
struct HandList: Decodable { let hands: [WatchHand] }

/// The running cash session (GET /api/watch/cash, bankroll catalogue 31). buyIn is everything in so far, rebuys
/// included; rebuys how many; stack the last one posted.
struct CashSession: Decodable, Equatable {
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

    var title: String {
        let words = [game, stakes].compactMap { $0 }.joined(separator: " ")
        return words.isEmpty ? "Cash game" : words
    }

    private static func date(_ s: String?) -> Date? {
        guard let s else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)
    }
    var paused: Bool { pausedAt != nil }
    /// When the session clock started counting, its closed pauses taken out: Text(start, style: .timer) counts up.
    var clockStart: Date? { CashSession.date(startedAt).map { $0.addingTimeInterval(pausedSecs) } }
    /// Time played up to the pause in progress (the clock stands still while paused).
    var playedWhilePaused: TimeInterval? {
        guard let start = CashSession.date(startedAt), let p = CashSession.date(pausedAt) else { return nil }
        return max(0, p.timeIntervalSince(start) - pausedSecs)
    }
}
struct CashState: Decodable { let session: CashSession? }
struct CashResult: Decodable { let ok: Bool?; let session: CashSession? }
private struct ServerError: Decodable { let error: String? }

enum WatchAPIError: LocalizedError {
    case server(Int, String)
    case notPaired
    case offline

    var errorDescription: String? {
        switch self {
        case .server(_, let message): return message
        case .notPaired: return "This Watch is not paired."
        case .offline: return "No connection. Try again."
        }
    }
}

/// The Watch's token, in the Keychain (never in user defaults). Kept in the group the complication shares
/// (FGWidgetKeychainGroup in Info.plist, both targets' entitlements; FuturegameWatchWidgets/CashComplication.swift),
/// so the watch face asks futurega.me as this Watch. A read or delete with no group finds the item in any group.
enum Keychain {
    private static let service = "me.futurega.watch"
    private static let account = "token"

    /// The shared group, when the build named one (an unsigned build leaves the prefix unexpanded or empty).
    private static var group: String? {
        guard let g = Bundle.main.object(forInfoDictionaryKey: "FGWidgetKeychainGroup") as? String,
              !g.isEmpty, !g.contains("$("), !g.hasPrefix(".") else { return nil }
        return g
    }

    /// A token kept before the complication (the app's own group) moves to the shared one, once.
    static func shareWithComplication() {
        guard let g = group, let token = read() else { return }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: g,
        ]
        if SecItemCopyMatching(query as CFDictionary, nil) == errSecSuccess { return }
        write(token)
    }

    static func read() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func write(_ value: String) {
        delete()
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
            kSecValueData as String: Data(value.utf8),
        ]
        if let g = group { query[kSecAttrAccessGroup as String] = g }
        if SecItemAdd(query as CFDictionary, nil) != errSecSuccess, group != nil {
            // Signed without the group (an older profile): the app's own group, and no complication.
            query.removeValue(forKey: kSecAttrAccessGroup as String)
            SecItemAdd(query as CFDictionary, nil)
        }
    }

    static func delete() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

enum WatchAPI {
    static let base = URL(string: "https://futurega.me")!

    static func call<T: Decodable>(_ method: String, _ path: String, token: String? = nil, body: [String: Any]? = nil, timeout: TimeInterval = 40) async throws -> T {
        var req = URLRequest(url: base.appendingPathComponent(path))
        req.httpMethod = method
        req.timeoutInterval = timeout
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await URLSession.shared.data(for: req)
        } catch {
            throw WatchAPIError.offline
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw WatchAPIError.notPaired }
        guard (200..<300).contains(status) else {
            let message = (try? JSONDecoder().decode(ServerError.self, from: data))?.error ?? "Something went wrong (\(status))."
            throw WatchAPIError.server(status, message)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    static func startPairing() async throws -> PairInfo {
        try await call("POST", "api/watch/pair", body: ["device": WKInterfaceDevice.current().name])
    }

    static func pairStatus(_ pairId: String) async throws -> PairStatus {
        try await call("GET", "api/watch/pair/\(pairId)")
    }

    /// The server keeps the hand at once and reads it (up to about 25 s) before it answers.
    static func send(_ text: String, token: String) async throws -> SendResult {
        try await call("POST", "api/watch/hands", token: token, body: ["text": text], timeout: 45)
    }

    static func recent(token: String) async throws -> [WatchHand] {
        let list: HandList = try await call("GET", "api/watch/hands", token: token)
        return list.hands
    }

    // ── The cash session at the table (lib/watch.js /api/watch/cash) ──

    static func cash(token: String) async throws -> CashSession? {
        let s: CashState = try await call("GET", "api/watch/cash", token: token, timeout: 20)
        return s.session
    }

    /// action: stack | rebuy | pause | resume | end. amount: the stack, the rebuy (nil: the first buy-in) or the cash out.
    static func cashAction(_ action: String, amount: Double? = nil, token: String) async throws -> CashSession? {
        var body: [String: Any] = [:]
        if let amount { body["amount"] = amount }
        let r: CashResult = try await call("POST", "api/watch/cash/\(action)", token: token, body: body, timeout: 25)
        return r.session
    }

    static func unpair(token: String) async {
        struct Ok: Decodable { let ok: Bool? }
        let _: Ok? = try? await call("DELETE", "api/watch/self", token: token)
    }
}
