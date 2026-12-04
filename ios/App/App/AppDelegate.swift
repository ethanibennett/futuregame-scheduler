import UIKit
import Capacitor
import LocalAuthentication
import AuthenticationServices
import StoreKit
#if canImport(AdServices)
import AdServices
#endif
#if canImport(ActivityKit) && !targetEnvironment(macCatalyst)
import ActivityKit
import AppIntents
import Security
#endif
#if canImport(WidgetKit) && !targetEnvironment(macCatalyst)
import WidgetKit
import Security
#endif

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Override point for customization after application launch.
        #if targetEnvironment(macCatalyst)
        // Mac Catalyst only: a Mac window can be dragged arbitrarily small, which collapses
        // the layout. Pin a minimum below which the phone-portrait layout stops being usable.
        // Capacitor uses an app-based AppDelegate (no SceneDelegate), so there is no
        // scene(_:willConnectTo:) to set this in; instead apply it whenever a window scene
        // connects or activates, and again on didBecomeActive. Observing didActivate alone
        // (the first cut) left the window shrinkable to 515x319, so all three hooks stay.
        // `sizeRestrictions` is non-nil only on Mac. 480x720 are UIKit points: under
        // "Scale Interface to Match iPad" the Mac window floors at 370x555 screen points.
        for name in [UIScene.willConnectNotification, UIScene.didActivateNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { note in
                (note.object as? UIWindowScene).map(AppDelegate.applyWindowFloor)
            }
        }
        #endif
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
        // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Restart any tasks that were paused (or not yet started) while the application was inactive. If the application was previously in the background, optionally refresh the user interface.
        #if targetEnvironment(macCatalyst)
        application.connectedScenes.compactMap { $0 as? UIWindowScene }.forEach(AppDelegate.applyWindowFloor)
        #endif
    }

    #if targetEnvironment(macCatalyst)
    static func applyWindowFloor(_ scene: UIWindowScene) {
        scene.sizeRestrictions?.minimumSize = CGSize(width: 480, height: 720)
    }
    #endif

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    // @capacitor/push-notifications: relay the APNs registration callbacks to the plugin.
    // Without these two, PushNotifications.register() never resolves and no device token ever
    // reaches the JS layer.
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        // Called when the app was launched with a url. Feel free to add additional processing here,
        // but if you want the App API to support tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        // Called when the app was launched with an activity, including Universal Links.
        // Feel free to add additional processing here, but if you want the App API to support
        // tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

}

// iOS 26+ makes UIScene lifecycle adoption MANDATORY: an app built against that
// SDK that ships no scene manifest is killed at launch inside
// `_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption` (EXC_BREAKPOINT
// on the main thread) — which is exactly what crashed build 1326 on iOS 27 the
// moment the Mac's Xcode updated to the new SDK. Adopting a scene fixes it.
//
// The window and its CAPBridgeViewController are still built from Main.storyboard
// (UISceneStoryboardFile in the manifest), so this delegate does NOT create the
// UI. It only re-homes the two things the app delegate used to own that a scene
// now owns: the Mac Catalyst window floor, and deep-link delivery — once a scene
// lifecycle is in use, openURL / continue-userActivity are delivered here, not to
// the app delegate. Living in this already-compiled file keeps it out of the
// Xcode project file (no new Compile Sources entry to hand-edit).
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        #if targetEnvironment(macCatalyst)
        (scene as? UIWindowScene)?.sizeRestrictions?.minimumSize = CGSize(width: 480, height: 720)
        #endif
        // A cold launch FROM a URL / universal link arrives in connectionOptions,
        // not through the openURL callbacks below.
        if let url = connectionOptions.urlContexts.first?.url {
            DeepLinksPlugin.launchURL = url
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
        }
        if let activity = connectionOptions.userActivities.first {
            if let web = activity.webpageURL { DeepLinksPlugin.launchURL = web }
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: activity, restorationHandler: { _ in })
        }
        #if DEBUG
        // The in-app link check (.github/workflows/app-link-check.yml): the simulator launches a Debug build with
        // FG_OPEN_URL (SIMCTL_CHILD_FG_OPEN_URL) and the link opens as a cold launch from a tapped link does.
        if let s = ProcessInfo.processInfo.environment["FG_OPEN_URL"], let url = URL(string: s) {
            DeepLinksPlugin.launchURL = url
        }
        // And as a link tapped while the app is already open: delivered 8 s after launch, as Capacitor's proxy delivers one.
        if let s = ProcessInfo.processInfo.environment["FG_OPEN_URL_LATER"], let url = URL(string: s) {
            DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
                NotificationCenter.default.post(name: .capacitorOpenUniversalLink, object: ["url": url])
            }
        }
        // The Live Activity's pictures (scripts/island-shots.sh): a made-up activity, started at launch.
        #if canImport(ActivityKit) && !targetEnvironment(macCatalyst)
        if let demo = ProcessInfo.processInfo.environment["FG_ISLAND_DEMO"] {
            if #available(iOS 16.2, *) { IslandDemo.run(demo) }
        }
        #endif
        #endif
    }

    // The app lock's privacy screen (Features 43): while the lock is on, the snapshot the app switcher
    // takes is a blur, not the Dashboard's figures. The setting is written by AppLockPlugin.
    private var privacyView: UIView?

    func sceneWillResignActive(_ scene: UIScene) {
        guard UserDefaults.standard.bool(forKey: "fgPrivacyScreen"), privacyView == nil else { return }
        guard let w = window ?? (scene as? UIWindowScene)?.windows.first else { return }
        let blur = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterial))
        blur.frame = w.bounds
        blur.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        w.addSubview(blur)
        privacyView = blur
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        privacyView?.removeFromSuperview()
        privacyView = nil
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        guard let url = URLContexts.first?.url else { return }
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
    }

    #if targetEnvironment(macCatalyst)
    func windowScene(_ windowScene: UIWindowScene, didUpdate previousCoordinateSpace: UICoordinateSpace, interfaceOrientation previousInterfaceOrientation: UIInterfaceOrientation, traitCollection previousTraitCollection: UITraitCollection) {
        windowScene.sizeRestrictions?.minimumSize = CGSize(width: 480, height: 720)
    }
    #endif
}

// ── Instagram Stories share plugin ──────────────────────────────────────────
// Lives here, in an already-compiled source file, ON PURPOSE. The standalone
// ios/App/App/Plugins/InstagramStoriesPlugin.swift was NEVER added to the Xcode
// project's Compile Sources (0 references in project.pbxproj), so it was never
// built — the plugin did not exist at runtime, InstagramStories.shareSticker
// threw "not implemented", and the JS quietly fell back, which is why tapping
// GIF built the file but never opened Instagram. Capacitor auto-registers any
// compiled CAPBridgedPlugin via the Obj-C runtime, so compiling it here (rather
// than hand-editing the project file, which can't be verified without a build)
// makes it real.
@objc(InstagramStoriesPlugin)
public class InstagramStoriesPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "InstagramStoriesPlugin"
    public let jsName = "InstagramStories"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "shareSticker", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareVideo", returnType: CAPPluginReturnPromise)
    ]

    @objc func shareSticker(_ call: CAPPluginCall) {
        guard let base64 = call.getString("stickerBase64") else {
            call.reject("Missing stickerBase64")
            return
        }

        guard let stickerData = Data(base64Encoded: base64) else {
            call.reject("Invalid base64 data")
            return
        }

        let topColor = call.getString("backgroundTopColor") ?? "#000000"
        let bottomColor = call.getString("backgroundBottomColor") ?? "#000000"
        // Optional background image (base64 JPEG/PNG)
        let bgBase64 = call.getString("backgroundImageBase64")

        // Instagram attributes a Stories share to the Facebook app whose ID is
        // passed as source_application, and without it it tends to ignore the
        // pasted sticker. Read the ID from Info.plist (FacebookAppID) rather
        // than hardcoding it; when it is absent we still open the bare URL and
        // let the JS side fall back to the share sheet.
        let fbAppID = (Bundle.main.object(forInfoDictionaryKey: "FacebookAppID") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)

        DispatchQueue.main.async {
            var urlString = "instagram-stories://share"
            if let id = fbAppID, !id.isEmpty {
                urlString += "?source_application=\(id)"
            }

            guard let url = URL(string: urlString) else {
                call.reject("Cannot create Instagram URL")
                return
            }

            guard UIApplication.shared.canOpenURL(url) else {
                call.reject("Instagram is not installed")
                return
            }

            var items: [[String: Any]] = [[:]]

            // Sticker image — the animated GIF
            items[0]["com.instagram.sharedSticker.stickerImage"] = stickerData

            // Background colors (gradient behind the sticker)
            items[0]["com.instagram.sharedSticker.backgroundTopColor"] = topColor
            items[0]["com.instagram.sharedSticker.backgroundBottomColor"] = bottomColor

            // Optional background image
            if let bgB64 = bgBase64, let bgData = Data(base64Encoded: bgB64) {
                items[0]["com.instagram.sharedSticker.backgroundImage"] = bgData
            }

            UIPasteboard.general.setItems(items, options: [
                .expirationDate: Date().addingTimeInterval(300)
            ])

            UIApplication.shared.open(url, options: [:]) { success in
                if success {
                    call.resolve(["shared": true])
                } else {
                    call.reject("Failed to open Instagram")
                }
            }
        }
    }

    // Share a full-frame 9:16 VIDEO as the Story background. Instagram's only
    // animated slot is `backgroundVideo` (the sticker slot is still-image only),
    // so an animated replay has to arrive here. The replay is already composited
    // over the chosen photo at 1080x1920 on the JS side, so this fills the whole
    // Story and Instagram opens its editor on top of it — the poster adds text,
    // stickers and music before posting. Background colors are only a fallback
    // fill for any letterboxing.
    @objc func shareVideo(_ call: CAPPluginCall) {
        guard let base64 = call.getString("videoBase64") else {
            call.reject("Missing videoBase64")
            return
        }
        guard let videoData = Data(base64Encoded: base64) else {
            call.reject("Invalid base64 data")
            return
        }

        let topColor = call.getString("backgroundTopColor") ?? "#000000"
        let bottomColor = call.getString("backgroundBottomColor") ?? "#000000"

        let fbAppID = (Bundle.main.object(forInfoDictionaryKey: "FacebookAppID") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)

        DispatchQueue.main.async {
            var urlString = "instagram-stories://share"
            if let id = fbAppID, !id.isEmpty {
                urlString += "?source_application=\(id)"
            }

            guard let url = URL(string: urlString) else {
                call.reject("Cannot create Instagram URL")
                return
            }

            guard UIApplication.shared.canOpenURL(url) else {
                call.reject("Instagram is not installed")
                return
            }

            var items: [[String: Any]] = [[:]]
            items[0]["com.instagram.sharedSticker.backgroundVideo"] = videoData
            items[0]["com.instagram.sharedSticker.backgroundTopColor"] = topColor
            items[0]["com.instagram.sharedSticker.backgroundBottomColor"] = bottomColor

            UIPasteboard.general.setItems(items, options: [
                .expirationDate: Date().addingTimeInterval(300)
            ])

            UIApplication.shared.open(url, options: [:]) { success in
                if success {
                    call.resolve(["shared": true])
                } else {
                    call.reject("Failed to open Instagram")
                }
            }
        }
    }
}

// ── App lock (Features 43, 2026-11-11) ───────────────────────────────────────
// Face ID / Touch ID with the device passcode as the fallback (.deviceOwnerAuthentication), for the
// JS lock screen (vite-app/src/utils/app-lock.js). setPrivacyScreen stores the flag SceneDelegate
// reads to blur the app-switcher snapshot. Needs NSFaceIDUsageDescription in Info.plist.
@objc(AppLockPlugin)
public class AppLockPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AppLockPlugin"
    public let jsName = "AppLock"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "available", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "authenticate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPrivacyScreen", returnType: CAPPluginReturnPromise)
    ]

    @objc func available(_ call: CAPPluginCall) {
        let ctx = LAContext()
        var error: NSError?
        let can = ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error)
        var bio: NSError?
        _ = ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &bio)
        var kind = "passcode"
        switch ctx.biometryType {
        case .faceID: kind = "faceID"
        case .touchID: kind = "touchID"
        default: kind = "passcode"
        }
        call.resolve(["available": can, "biometry": kind])
    }

    @objc func authenticate(_ call: CAPPluginCall) {
        let reason = call.getString("reason") ?? "Unlock futurega.me"
        let ctx = LAContext()
        ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
            DispatchQueue.main.async {
                call.resolve(["ok": ok])
            }
        }
    }

    @objc func setPrivacyScreen(_ call: CAPPluginCall) {
        UserDefaults.standard.set(call.getBool("enabled") ?? false, forKey: "fgPrivacyScreen")
        call.resolve()
    }
}

// ── Sign in with Apple (Features 41, 2026-11-11) ─────────────────────────────
// Apple's own sheet; the identity token goes to POST /api/auth/apple, which checks it against Apple's
// published keys. Needs the com.apple.developer.applesignin entitlement.
@objc(AppleSignInPlugin)
public class AppleSignInPlugin: CAPPlugin, CAPBridgedPlugin, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    public let identifier = "AppleSignInPlugin"
    public let jsName = "AppleSignIn"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "authorize", returnType: CAPPluginReturnPromise)
    ]
    private var pendingCall: CAPPluginCall?

    @objc func authorize(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.pendingCall = call
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.fullName, .email]
            if let nonce = call.getString("nonce") { request.nonce = nonce }
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            controller.performRequests()
        }
    }

    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        if let w = self.bridge?.viewController?.view.window { return w }
        return ASPresentationAnchor()
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let call = pendingCall else { return }
        pendingCall = nil
        guard let cred = authorization.credential as? ASAuthorizationAppleIDCredential,
              let data = cred.identityToken,
              let token = String(data: data, encoding: .utf8) else {
            call.reject("No identity token")
            return
        }
        var result: [String: Any] = ["identityToken": token, "user": cred.user]
        if let email = cred.email { result["email"] = email }
        if let given = cred.fullName?.givenName { result["givenName"] = given }
        if let family = cred.fullName?.familyName { result["familyName"] = family }
        call.resolve(result)
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        guard let call = pendingCall else { return }
        pendingCall = nil
        let canceled = (error as NSError).code == ASAuthorizationError.canceled.rawValue
        call.reject(canceled ? "canceled" : error.localizedDescription)
    }
}

// ── Links that open in the app (Features 47, 2026-11-11) ─────────────────────
// futurega.me/h/, /shared/ and /i/ links open here when the app is installed (applinks:futurega.me in
// the entitlements, apple-app-site-association served by server.js). Capacitor's delegate proxy posts
// each opened URL; this relays it to JS as "appUrlOpen". A cold launch's link can arrive before the
// bridge exists, so SceneDelegate keeps it in launchURL for getLaunchUrl.
@objc(DeepLinksPlugin)
public class DeepLinksPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "DeepLinksPlugin"
    public let jsName = "DeepLinks"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getLaunchUrl", returnType: CAPPluginReturnPromise)
    ]
    static var launchURL: URL?

    override public func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(onUniversalLink(_:)), name: .capacitorOpenUniversalLink, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(onOpenURL(_:)), name: .capacitorOpenURL, object: nil)
    }

    @objc func onUniversalLink(_ note: Notification) {
        guard let obj = note.object as? [String: Any], let url = obj["url"] as? URL else { return }
        notifyListeners("appUrlOpen", data: ["url": url.absoluteString], retainUntilConsumed: true)
    }

    @objc func onOpenURL(_ note: Notification) {
        guard let obj = note.object as? [String: Any], let url = obj["url"] as? URL else { return }
        notifyListeners("appUrlOpen", data: ["url": url.absoluteString], retainUntilConsumed: true)
    }

    @objc func getLaunchUrl(_ call: CAPPluginCall) {
        if let url = DeepLinksPlugin.launchURL {
            DeepLinksPlugin.launchURL = nil
            call.resolve(["url": url.absoluteString])
        } else {
            call.resolve([:])
        }
    }
}

// ── The event you are playing on the lock screen (Features 10, 2026-11-11) ──────
// A Live Activity started when a run starts on the Dashboard, updated as the room's clock moves and ended
// at a bust, a bag or Finish. The level's end is a date, so the lock screen counts it down by itself
// (Text(timerInterval:)) with no push per second. Its UI lives in the FuturegameWidgets extension target
// (ios/App/FuturegameWidgets/), which carries the same PlayingAttributes, field for field. iPhone only:
// Mac Catalyst has no Live Activities.
#if canImport(ActivityKit) && !targetEnvironment(macCatalyst)
@available(iOS 16.2, *)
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
        // The island's actions (owner, 2026-11-29: "catching up on the things we're only partly doing like the Dynamic
        // Island"): a cash session paused (its clock stands at `elapsed` seconds; running, startedAt is its start moved
        // on by its pauses, so the timer counts the time played), and a tournament run's bullet and whether another
        // entry is open. Optional, so an older state still decodes.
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
    // The app's look (owner, 2026-11-15): the venue band's colour and name, the chosen theme's colours.
    var strip: String?
    var stripLabel: String?
    var palette: [String: String]?
    // What the island's buttons act on: the cash session (its id, a rebuy's amount, its currency) or the tournament
    // (its id and starting stack, a re-entry's). Optional, so an activity from an older app still decodes.
    var sessionId: Int?
    var rebuyAmount: Int?
    var currency: String?
    var tournamentId: Int?
    var startingChips: Int?
}

// ── The island's buttons (2026-11-29) ───────────────────────────────────────────────────────────
// Pause or resume a cash session, add a rebuy of its first buy-in, re-enter a tournament: tapped in the Dynamic
// Island or on the lock screen, each is a LiveActivityIntent, which iOS runs HERE, in the app's process (launched in
// the background when it is not running), never in the widget. The widget (ios/App/FuturegameWidgets) declares the
// same intents, field for field, to draw its buttons; their perform there does nothing. Each calls futurega.me's own
// API with the signed-in account's token, which the app's JS hands over when the activity starts (setAuth) and which
// lives in the Keychain, readable after the phone's first unlock (a tap on the lock screen), never in the activity's
// attributes or state. Then the activity is redrawn from the server's answer; the app redraws it in full the next
// time it is open. Stack updates are not here: a number cannot be typed in the island, so that button opens the app.

/// The account the island acts for: { token, api } in the Keychain.
enum IslandAuth {
    private static let service = "me.futurega.island"
    private static let account = "auth"

    static func save(token: String, api: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: ["token": token, "api": api]) else { return }
        clear()
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account, kSecValueData as String: data,
                                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        SecItemAdd(q as CFDictionary, nil)
    }

    static func clear() {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account]
        SecItemDelete(q as CFDictionary)
    }

    static func load() -> (token: String, api: String)? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account, kSecReturnData as String: true,
                                kSecMatchLimit as String: kSecMatchLimitOne]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data,
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: String],
              let token = obj["token"], let api = obj["api"], !token.isEmpty, api.hasPrefix("https://") else { return nil }
        return (token, api)
    }
}

@available(iOS 16.2, *)
enum IslandActions {
    /// POST `path` under the API with `body`; the JSON answer, or nil (no account, no connection, a refusal other than
    /// a 409, which still carries the session as it is).
    private static func post(_ path: String, _ body: [String: Any]) async -> [String: Any]? {
        guard let auth = IslandAuth.load(), let url = URL(string: auth.api + path) else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 15
        req.setValue("Bearer \(auth.token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        guard let (data, resp) = try? await URLSession.shared.data(for: req),
              let code = (resp as? HTTPURLResponse)?.statusCode, code < 300 || code == 409 else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private static func iso(_ v: Any?) -> Date? {
        guard let s = v as? String else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: s) ?? ISO8601DateFormatter().date(from: s)
    }

    private static func money(_ v: Int, _ code: String?) -> String {
        let f = NumberFormatter()
        f.numberStyle = .currency
        f.currencyCode = code ?? "USD"
        f.maximumFractionDigits = 0
        return f.string(from: NSNumber(value: v)) ?? "\(v)"
    }

    private static func each(_ apply: (Activity<PlayingAttributes>) async -> Void) async {
        for a in Activity<PlayingAttributes>.activities { await apply(a) }
    }

    /// A cash session's clock and figures from the server's session: paused (the clock stands still at the time
    /// played) or running (the timer counts from the start moved on by every pause), and what is in play.
    private static func redrawCash(_ session: [String: Any]) async {
        guard let id = session["id"] as? Int else { return }
        await each { a in
            guard a.attributes.sessionId == id else { return }
            var s = a.content.state
            let start = iso(session["started_at"])
            let closed = (session["paused_secs"] as? Int) ?? 0
            if let pausedAt = iso(session["paused_at"]), let start = start {
                s.paused = true
                s.elapsed = max(0, Int(pausedAt.timeIntervalSince(start)) - closed)
            } else {
                s.paused = false
                s.elapsed = nil
                if let start = start { s.startedAt = start.addingTimeInterval(TimeInterval(closed)) }
            }
            if let buyIn = session["buy_in"] as? Int { s.inPlay = money(buyIn, a.attributes.currency) }
            await a.update(ActivityContent(state: s, staleDate: nil))
        }
    }

    /// A session that ended elsewhere (2026-12-04): the server answers a tap on it with a 409 that carries no session
    /// (every other 409 carries one), and its card goes from the lock screen.
    private static func endCash(_ id: Int) async {
        await each { a in
            guard a.attributes.sessionId == id else { return }
            await a.end(nil, dismissalPolicy: .immediate)
        }
    }

    static func setPaused(sessionId: Int, paused: Bool) async {
        guard let r = await post("/cash-sessions/\(sessionId)/\(paused ? "pause" : "resume")", [:]) else { return }
        guard let session = r["session"] as? [String: Any] else { return await endCash(sessionId) }
        await redrawCash(session)
    }

    static func rebuy(sessionId: Int, amount: Int) async {
        guard amount > 0, let r = await post("/cash-sessions/\(sessionId)/rebuy", ["amount": amount]) else { return }
        guard let session = r["session"] as? [String: Any] else { return await endCash(sessionId) }
        await redrawCash(session)
    }

    /// A tournament re-entry, as the Home card's Re-enter posts it: the bullet that went, then the new one at the
    /// starting stack.
    static func reenter(tournamentId: Int, bullet: Int, startingChips: Int) async {
        let next = bullet + 1
        guard await post("/live-update", ["tournamentId": tournamentId, "stack": startingChips, "update_text": "Bullet \(next)", "isBusted": true]) != nil,
              await post("/live-update", ["tournamentId": tournamentId, "stack": startingChips, "update_text": "Re-entry \u{2014} Bullet \(next)",
                                          "playStartedAt": ISO8601DateFormatter().string(from: Date())]) != nil else { return }
        await each { a in
            guard a.attributes.tournamentId == tournamentId else { return }
            var s = a.content.state
            s.bullet = next
            s.stack = startingChips
            s.bigBlinds = nil
            s.note = "Bullet \(next)"
            await a.update(ActivityContent(state: s, staleDate: nil))
        }
    }

    /// "I'm playing" on a run that is waiting (2026-11-30): the run starts as Home's Start Event starts it (a live
    /// update at the starting stack, play started now), then the activity shows it in play.
    static func start(tournamentId: Int, startingChips: Int) async {
        guard await post("/live-update", ["tournamentId": tournamentId, "stack": startingChips, "update_text": "Registered \u{2014} GL!",
                                          "playStartedAt": ISO8601DateFormatter().string(from: Date())]) != nil else { return }
        await each { a in
            guard a.attributes.tournamentId == tournamentId else { return }
            var s = a.content.state
            s.waiting = false
            s.startsAt = nil
            s.stack = startingChips
            s.bullet = 1
            s.note = nil
            await a.update(ActivityContent(state: s, staleDate: nil))
        }
    }
}

@available(iOS 17.0, *)
struct IslandPauseIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Pause or resume the session"
    @Parameter(title: "Session") var sessionId: Int
    @Parameter(title: "Pause") var pause: Bool
    init() {}
    init(sessionId: Int, pause: Bool) { self.sessionId = sessionId; self.pause = pause }
    func perform() async throws -> some IntentResult {
        await IslandActions.setPaused(sessionId: sessionId, paused: pause)
        return .result()
    }
}

@available(iOS 17.0, *)
struct IslandRebuyIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Add a rebuy"
    @Parameter(title: "Session") var sessionId: Int
    @Parameter(title: "Amount") var amount: Int
    init() {}
    init(sessionId: Int, amount: Int) { self.sessionId = sessionId; self.amount = amount }
    func perform() async throws -> some IntentResult {
        await IslandActions.rebuy(sessionId: sessionId, amount: amount)
        return .result()
    }
}

@available(iOS 17.0, *)
struct IslandReenterIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Re-enter the tournament"
    @Parameter(title: "Tournament") var tournamentId: Int
    @Parameter(title: "Bullet") var bullet: Int
    @Parameter(title: "Starting stack") var startingChips: Int
    init() {}
    init(tournamentId: Int, bullet: Int, startingChips: Int) { self.tournamentId = tournamentId; self.bullet = bullet; self.startingChips = startingChips }
    func perform() async throws -> some IntentResult {
        await IslandActions.reenter(tournamentId: tournamentId, bullet: bullet, startingChips: startingChips)
        return .result()
    }
}

@available(iOS 17.0, *)
struct IslandStartIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Start playing the tournament"
    @Parameter(title: "Tournament") var tournamentId: Int
    @Parameter(title: "Starting stack") var startingChips: Int
    init() {}
    init(tournamentId: Int, startingChips: Int) { self.tournamentId = tournamentId; self.startingChips = startingChips }
    func perform() async throws -> some IntentResult {
        await IslandActions.start(tournamentId: tournamentId, startingChips: startingChips)
        return .result()
    }
}
#endif

#if DEBUG && canImport(ActivityKit) && !targetEnvironment(macCatalyst)
// The Live Activity's pictures (scripts/island-shots.sh, run by ios-build-check.yml; Debug builds only, so never in
// an uploaded app). FG_ISLAND_DEMO=cash|paused|tournament|closed starts a made-up activity (no account, nothing sent
// to futurega.me) and, once the app is in the background, sends it an alert: iOS shows an alert as the expanded
// island on a phone with one, and as the lock screen's card in a banner on a phone without, which is how the script
// photographs both without a lock button to press. Each step is printed for the script to wait on.
@available(iOS 16.2, *)
enum IslandDemo {
    private static var task = UIBackgroundTaskIdentifier.invalid

    private static func say(_ s: String) {
        print("[island-demo] " + s)
        fflush(stdout)
    }

    static func run(_ name: String) {
        let now = Date()
        let attrs: PlayingAttributes
        let state: PlayingAttributes.ContentState
        if name == "cash" || name == "paused" {
            let played = 2 * 3600 + 14 * 60 + 7
            attrs = PlayingAttributes(kind: "cash", event: "NLH 2/5", room: "Parx Casino", strip: "#126812",
                                      stripLabel: "Parx Casino", sessionId: 1, rebuyAmount: 500, currency: "USD")
            state = PlayingAttributes.ContentState(
                level: 0, blinds: "", levelEndsAt: nil, stack: 0, bigBlinds: nil, lateRegClosesAt: nil,
                note: "Since 8:01 PM \u{00B7} 1 rebuy", startedAt: now.addingTimeInterval(-Double(played)),
                inPlay: "$1,000", stackText: "$1,640", stackLabel: "Stack +$640", result: "+$640",
                paused: name == "paused", elapsed: played)
        } else if name == "waiting" {
            attrs = PlayingAttributes(event: "NLH Deepstack Championship - Day 1A", room: "Borgata",
                                      strip: "#6d28c8", stripLabel: "Borgata Winter Poker Open",
                                      tournamentId: 1, startingChips: 40000)
            state = PlayingAttributes.ContentState(
                level: 1, blinds: "100/200", levelEndsAt: nil, stack: 40000, bigBlinds: 200, lateRegClosesAt: nil,
                note: "Starting stack", canReenter: false, bullet: 1, waiting: true, startsAt: now.addingTimeInterval(725))
        } else {
            let open = name != "closed"
            attrs = PlayingAttributes(event: "NLH Deepstack Championship - Day 1A", room: "Borgata",
                                      strip: "#6d28c8", stripLabel: "Borgata Winter Poker Open",
                                      tournamentId: 1, startingChips: 40000)
            state = PlayingAttributes.ContentState(
                level: open ? 9 : 15, blinds: open ? "1,500/3,000" : "4,000/8,000",
                levelEndsAt: now.addingTimeInterval(open ? 872 : 1865), stack: open ? 84500 : 212000,
                bigBlinds: open ? 28 : 26, lateRegClosesAt: open ? now.addingTimeInterval(3731) : nil, note: nil,
                canReenter: open, bullet: 1)
        }
        Task { @MainActor in
            for a in Activity<PlayingAttributes>.activities { await a.end(nil, dismissalPolicy: .immediate) }
            let activity: Activity<PlayingAttributes>
            do {
                activity = try Activity.request(attributes: attrs, content: ActivityContent(state: state, staleDate: nil),
                                                pushType: nil)
            } catch {
                say("refused: \(error.localizedDescription)")
                return
            }
            say("started " + name)
            // Time to run once the script has put the app in the background (about 30 s in the simulator).
            task = UIApplication.shared.beginBackgroundTask(withName: "island-demo") {
                UIApplication.shared.endBackgroundTask(IslandDemo.task)
                IslandDemo.task = .invalid
            }
            var waited = 0
            while UIApplication.shared.applicationState != .background && waited < 240 {
                try? await Task.sleep(nanoseconds: 250_000_000)
                waited += 1
            }
            if UIApplication.shared.applicationState != .background { say("never in the background"); return }
            say("background")
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            for n in 1...2 {
                await activity.update(ActivityContent(state: state, staleDate: nil),
                                      alertConfiguration: AlertConfiguration(title: "futurega.me", body: "Island check",
                                                                             sound: .default))
                say("alert \(n)")
                try? await Task.sleep(nanoseconds: 9_000_000_000)
            }
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
    }
}
#endif

@objc(LiveActivityPlugin)
public class LiveActivityPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LiveActivityPlugin"
    public let jsName = "LiveActivity"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "available", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAuth", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearAuth", returnType: CAPPluginReturnPromise)
    ]

    /// The account the island's buttons act for (IslandAuth): set when an activity starts, cleared at sign-out.
    @objc func setAuth(_ call: CAPPluginCall) {
        #if canImport(ActivityKit) && !targetEnvironment(macCatalyst)
        if let token = call.getString("token"), !token.isEmpty, let api = call.getString("api"), api.hasPrefix("https://") {
            IslandAuth.save(token: token, api: api)
        }
        #endif
        call.resolve()
    }

    @objc func clearAuth(_ call: CAPPluginCall) {
        #if canImport(ActivityKit) && !targetEnvironment(macCatalyst)
        IslandAuth.clear()
        #endif
        call.resolve()
    }

    @objc func available(_ call: CAPPluginCall) {
        #if canImport(ActivityKit) && !targetEnvironment(macCatalyst)
        if #available(iOS 16.2, *) {
            call.resolve(["available": ActivityAuthorizationInfo().areActivitiesEnabled])
            return
        }
        #endif
        call.resolve(["available": false])
    }

    #if canImport(ActivityKit) && !targetEnvironment(macCatalyst)
    @available(iOS 16.2, *)
    private func state(_ call: CAPPluginCall) -> PlayingAttributes.ContentState {
        func date(_ key: String) -> Date? {
            guard let ms = call.getDouble(key), ms > 0 else { return nil }
            return Date(timeIntervalSince1970: ms / 1000)
        }
        return PlayingAttributes.ContentState(
            level: call.getInt("level") ?? 0,
            blinds: call.getString("blinds") ?? "",
            levelEndsAt: date("levelEndsAt"),
            stack: call.getInt("stack") ?? 0,
            bigBlinds: call.getInt("bigBlinds"),
            lateRegClosesAt: date("lateRegClosesAt"),
            note: call.getString("note"),
            startedAt: date("startedAt"),
            inPlay: call.getString("inPlay"),
            stackText: call.getString("stackText"),
            stackLabel: call.getString("stackLabel"),
            result: call.getString("result"),
            paused: call.getBool("paused"),
            elapsed: call.getInt("elapsed"),
            canReenter: call.getBool("canReenter"),
            bullet: call.getInt("bullet"),
            waiting: call.getBool("waiting"),
            startsAt: date("startsAt")
        )
    }
    #endif

    @objc func start(_ call: CAPPluginCall) {
        #if canImport(ActivityKit) && !targetEnvironment(macCatalyst)
        if #available(iOS 16.2, *) {
            let palette = (call.getObject("palette") ?? [:]).compactMapValues { $0 as? String }
            let attrs = PlayingAttributes(
                kind: call.getString("kind"),
                event: call.getString("event") ?? "Tournament",
                room: call.getString("room") ?? "",
                strip: call.getString("strip"),
                stripLabel: call.getString("stripLabel"),
                palette: palette.isEmpty ? nil : palette,
                sessionId: call.getInt("sessionId"),
                rebuyAmount: call.getInt("rebuyAmount"),
                currency: call.getString("currency"),
                tournamentId: call.getInt("tournamentId"),
                startingChips: call.getInt("startingChips")
            )
            let content = ActivityContent(state: state(call), staleDate: nil)
            Task {
                for a in Activity<PlayingAttributes>.activities { await a.end(nil, dismissalPolicy: .immediate) }
                do {
                    let a = try Activity.request(attributes: attrs, content: content, pushType: nil)
                    call.resolve(["id": a.id])
                } catch {
                    call.reject(error.localizedDescription)
                }
            }
            return
        }
        #endif
        call.reject("Live Activities are not available here")
    }

    @objc func update(_ call: CAPPluginCall) {
        #if canImport(ActivityKit) && !targetEnvironment(macCatalyst)
        if #available(iOS 16.2, *) {
            let content = ActivityContent(state: state(call), staleDate: nil)
            Task {
                for a in Activity<PlayingAttributes>.activities { await a.update(content) }
                call.resolve()
            }
            return
        }
        #endif
        call.resolve()
    }

    @objc func end(_ call: CAPPluginCall) {
        #if canImport(ActivityKit) && !targetEnvironment(macCatalyst)
        if #available(iOS 16.2, *) {
            // .immediate (owner, 2026-12-04: "Live activity isn't closing when a live cash session is ended"): .default
            // keeps an ended activity on the lock screen for up to four hours, its last content standing, the session's
            // clock still counting.
            Task {
                for a in Activity<PlayingAttributes>.activities { await a.end(nil, dismissalPolicy: .immediate) }
                call.resolve()
            }
            return
        }
        #endif
        call.resolve()
    }
}

// ── The App Store ratings prompt (launch plan §12, handoff #279) ─────────────
// vite-app/src/utils/review-prompt.js decides when (after the third saved event or a logged bag, never within an hour
// of a bust, 120 days between asks); this only asks iOS, which shows the sheet at most three times a year whatever is
// asked, and never in a TestFlight build.
@objc(InAppReviewPlugin)
public class InAppReviewPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "InAppReviewPlugin"
    public let jsName = "InAppReview"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "requestReview", returnType: CAPPluginReturnPromise)
    ]

    @objc func requestReview(_ call: CAPPluginCall) {
        Task { @MainActor in
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first else {
                call.resolve(["asked": false])
                return
            }
            if #available(iOS 16.0, *) {
                AppStore.requestReview(in: scene)
            } else {
                SKStoreReviewController.requestReview(in: scene)
            }
            call.resolve(["asked": true])
        }
    }
}

// ── Install attribution (launch plan §12, handoff #279) ──────────────────────
// No Meta SDK and no tracking prompt. token(): AdServices' attribution token, which vite-app/src/utils/attribution.js
// posts to POST /api/growth/apple-ads once signed in (the server asks Apple which campaign, if any, brought the
// install). conversion({ fine, coarse, lock }): the install's SKAdNetwork conversion value, which attribution.js raises
// at each milestone of the first 48 hours (fine bits +1 an account, +2 setup done, +4 a first save, +8 three saves,
// +16 a friend or a shared schedule, +32 a result logged). Apple asks for AdAttributionKit to be told as well; that
// call waits: its framework exists from iOS 17.4, the app supports iOS 15, and a framework linked before it exists
// stops the app at launch on an older phone, which the simulator check cannot see. Its copy endpoint is in Info.plist.
@objc(AttributionPlugin)
public class AttributionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AttributionPlugin"
    public let jsName = "Attribution"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "token", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "conversion", returnType: CAPPluginReturnPromise)
    ]

    @objc func token(_ call: CAPPluginCall) {
        #if canImport(AdServices) && !targetEnvironment(macCatalyst)
        do {
            call.resolve(["token": try AAAttribution.attributionToken()])
        } catch {
            call.reject(error.localizedDescription)
        }
        #else
        call.reject("Attribution is not available here")
        #endif
    }

    @objc func conversion(_ call: CAPPluginCall) {
        #if !targetEnvironment(macCatalyst)
        let fine = max(0, min(63, call.getInt("fine") ?? 0))
        let lock = call.getBool("lock") ?? false
        if #available(iOS 16.1, *) {
            let coarse: SKAdNetwork.CoarseConversionValue
            switch call.getString("coarse") {
            case "high": coarse = .high
            case "medium": coarse = .medium
            default: coarse = .low
            }
            SKAdNetwork.updatePostbackConversionValue(fine, coarseValue: coarse, lockWindow: lock) { error in
                if let error = error { call.reject(error.localizedDescription) } else { call.resolve(["fine": fine]) }
            }
        } else if #available(iOS 15.4, *) {
            SKAdNetwork.updatePostbackConversionValue(fine) { error in
                if let error = error { call.reject(error.localizedDescription) } else { call.resolve(["fine": fine]) }
            }
        } else {
            call.resolve()
        }
        #else
        call.resolve()
        #endif
    }
}

// ── Home-screen widgets (bankroll catalogue 32, 2026-12-04) ──────────────────
// The widget (FuturegameWidgets/BankrollWidget.swift) asks futurega.me itself for this month's games, the roll and
// the running cash session (GET /api/widget), as the account. The app hands it what it needs in ONE Keychain item
// both targets can read (the access group both list in keychain-access-groups, named by Info.plist's
// FGWidgetKeychainGroup): the token, the API, Hide money (the device's own setting) and the theme's colours, then
// has every widget read again (utils/widget-sync.js calls this at sign-in, on a theme change and as the app goes to
// the background). Sign-out clears it. Not on the Mac: no widget is embedded there.
#if canImport(WidgetKit) && !targetEnvironment(macCatalyst)
enum WidgetShare {
    static let service = "me.futurega.widget"
    static let account = "settings"

    /// "<team prefix>app.futurega.me.beta.shared", from Info.plist; nil where the build named none.
    static var group: String? {
        guard let g = Bundle.main.object(forInfoDictionaryKey: "FGWidgetKeychainGroup") as? String,
              g.contains("."), !g.hasPrefix(".") else { return nil }
        return g
    }

    private static func base() -> [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account]
        if let g = group { q[kSecAttrAccessGroup as String] = g }
        return q
    }

    static func save(_ obj: [String: Any]) -> Bool {
        guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return false }
        clear()
        var q = base()
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }

    static func clear() { SecItemDelete(base() as CFDictionary) }
}
#endif

@objc(WidgetsPlugin)
public class WidgetsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WidgetsPlugin"
    public let jsName = "Widgets"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "sync", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise)
    ]

    /// { token, api, hideMoney, palette }: kept for the widget, then every widget reads again. -> { saved }.
    @objc func sync(_ call: CAPPluginCall) {
        #if canImport(WidgetKit) && !targetEnvironment(macCatalyst)
        guard let token = call.getString("token"), !token.isEmpty,
              let api = call.getString("api"), api.hasPrefix("https://") else {
            call.reject("token and api are required")
            return
        }
        var obj: [String: Any] = ["token": token, "api": api, "hideMoney": call.getBool("hideMoney") ?? false]
        if let p = call.getObject("palette") { obj["palette"] = p.compactMapValues { $0 as? String } }
        let ok = WidgetShare.save(obj)
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve(["saved": ok])
        #else
        call.resolve(["saved": false])
        #endif
    }

    @objc func clear(_ call: CAPPluginCall) {
        #if canImport(WidgetKit) && !targetEnvironment(macCatalyst)
        WidgetShare.clear()
        WidgetCenter.shared.reloadAllTimelines()
        #endif
        call.resolve()
    }
}

// ── Root view controller: registers the app-local plugin ─────────────────────
// Capacitor only auto-registers its built-ins and the PACKAGE plugins listed in
// capacitor.config.json's packageClassList (registerPlugins() reads that file; it
// does NOT scan the Obj-C runtime). So a plugin defined in the app is never picked
// up, and the JS side reports 'InstagramStories plugin is not implemented on ios'
// — exactly the toast we saw, even though the class was compiled. Register it
// explicitly in capacitorDidLoad, where the bridge already exists. Main.storyboard
// instantiates this subclass as the root VC (customClass=MainViewController).
class MainViewController: CAPBridgeViewController {
    private let safeArea = SafeAreaPlugin()

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(InstagramStoriesPlugin())
        bridge?.registerPluginInstance(AppLockPlugin())
        bridge?.registerPluginInstance(AppleSignInPlugin())
        bridge?.registerPluginInstance(DeepLinksPlugin())
        bridge?.registerPluginInstance(LiveActivityPlugin())
        bridge?.registerPluginInstance(InAppReviewPlugin())
        bridge?.registerPluginInstance(AttributionPlugin())
        bridge?.registerPluginInstance(WidgetsPlugin())
        bridge?.registerPluginInstance(safeArea)
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        safeArea.changed()
    }
}

// ── The safe area, told to the page (owner, 2026-11-27) ──────────────────────
// A hand link opened in the app ("why is it so high"): the page reloads at the link's path, and on that load the
// web view's env(safe-area-inset-*) came back 0, top and bottom, so the replay ran up under the clock and its
// buttons sat on the home bar. The window always knows its real insets, so the page asks for them
// (utils/native-insets.js) at boot, on resize and on return, and is told of every change here; it sets --sa-t,
// --sa-b, --sa-l and --sa-r from them, the properties every inset in the CSS goes through. A side the window
// reports as 0 is left to env(). Not on the Mac, whose window has no notch or home bar.
@objc(SafeAreaPlugin)
public class SafeAreaPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SafeAreaPlugin"
    public let jsName = "SafeArea"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise)
    ]

    private func insets() -> [String: Any] {
        #if targetEnvironment(macCatalyst)
        return [:]
        #else
        guard let view = bridge?.viewController?.view else { return [:] }
        let i = view.window?.safeAreaInsets ?? view.safeAreaInsets
        return ["top": Double(i.top), "bottom": Double(i.bottom), "left": Double(i.left), "right": Double(i.right)]
        #endif
    }

    @objc func get(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(self.insets()) }
    }

    func changed() {
        let now = insets()
        if !now.isEmpty { notifyListeners("change", data: now) }
    }
}
