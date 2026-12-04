# App Store Connect: App Privacy answers

Version 2, 2026-12-04, for the 11 Dec submission (version 1 was the draft of 2026-10-08). Each answer cites
`docs/privacy/data-inventory.md` (cited as "Inv §n"), which in turn cites the code. Enter these in App Store
Connect, App Privacy, before submitting.

**Apple's definition, which drives every "No" below.** Data is *collected* when it leaves the
device in a way that lets you or a partner access it for longer than it takes to serve the
request in real time. Data processed only on the device is not collected.

**What changed since version 1** (Inv §15): the gates version 1 assumed have mostly opened. Hands (saved hands,
hand links) is every account's; pushes reach every player who turns them on; the Cash tab and cash sessions are
every player's, with a location of their own; a Travel Day keeps flights, stays and cars; the app reports its Apple
Ads attribution token (the native plugin is in every build since 30 Nov). Still closed in the store build: quick add
(typing or saying a hand) and the Watch, Study and the trainer, staking and the bankroll beyond MTT / Cash / All,
and in-app purchases (StoreKit ships in February). The play-money tables are play.futurega.me's alone, not the app's.

## Step 1: "Do you or your third-party partners collect data from this app?"

**Yes.**

## Step 2: Tracking

**"Do you or your third-party partners use data for tracking purposes?" No.**
No advertising SDK, no IDFA, no App Tracking Transparency prompt, no data brokers, and no data
combined with other companies' data for ads or ad measurement (Inv §12, "Not present"). Apple Ads attribution
through AdServices is not tracking and needs no ATT prompt (Apple's own rule for AdServices). Do **not** add
`NSUserTrackingUsageDescription`.

## Step 3: Data types

Purposes used below: **App Functionality** (AF) and **Analytics** (An). No type is used for Third-Party
Advertising, Developer's Advertising or Marketing, or Product Personalization. Location radius filtering is a
filter the user sets, not personalization.

### Contact Info

| Type | Collected | Linked to user | Tracking | Purposes | Justification |
|---|---|---|---|---|---|
| Name | **Yes** | Yes | No | AF | Full name required at registration (or given by Sign in with Apple) and shown to other members (Inv §1, §6). |
| Email Address | **Yes** | Yes | No | AF | Login, password reset, a change of address confirmed by email (Inv §1, §15). |
| Phone Number | No | — | — | — | Users never give a phone number. Backer phones exist only in the admin-only staking feature and the operator's own program (Inv §7, §8). |
| Physical Address | No | — | — | — | Not requested. A Travel Day's hotel is the user's own note about a trip (Other User Content), not their address. |
| Other User Contact Info | No | — | — | — | — |

### Health & Fitness
Health: **No**. Fitness: **No**.

### Financial Info

| Type | Collected | Linked | Tracking | Purposes | Justification |
|---|---|---|---|---|---|
| Payment Info | No | — | — | — | No payment code in the store build (StoreKit ships in February) (Inv §10). |
| Credit Info | No | — | — | — | — |
| Other Financial Info | **Yes** | Yes | No | AF | Tournament buy-ins, cashes and deal payouts in results and live updates; cash sessions' buy-ins, rebuys and cash-outs (Inv §4, §15). Apple's examples include income and assets. |

### Location

| Type | Collected | Linked | Tracking | Purposes | Justification |
|---|---|---|---|---|---|
| Precise Location | **Yes** | Yes | No | AF | "Current Location" coordinates are saved unrounded to the account (`users.saved_location`, Inv §2), and a player's Cash location is kept exactly (`cash_locations`, Inv §15). What leaves for the operator's own watchers is rounded to 0.1 degree with no id. |
| Coarse Location | **Yes** | Yes | No | AF | Typed place search saves a city-level point and the state to the account (Inv §2). |

### Sensitive Info
**No.** Nothing in Apple's list (racial or ethnic origin, sexual orientation, pregnancy,
disability, religious or philosophical beliefs, union membership, political opinion, genetic or
biometric data) is collected. Face ID (App lock) runs on the device only.

### Contacts
**No.** The app never reads the address book. Friends and groups are connections made inside the
app, by search, request or an invite link / QR code (Inv §5).

### User Content

| Type | Collected | Linked | Tracking | Purposes | Justification |
|---|---|---|---|---|---|
| Emails or Text Messages | **Yes** | Yes | No | AF | Group chat messages are stored with the sender (Inv §5). |
| Photos or Videos | **Yes** | Yes | No | AF | Profile photo is stored. Table Scanner images (Home, off until switched on) go to Anthropic, which keeps API inputs beyond the real-time request (Inv §3, §12). Camera overlays stay on device and do not count. |
| Audio Data | No | — | — | — | No microphone use in the store build: saying a hand is quick add's, which stays with admins (Inv §3, §15). |
| Gameplay Content | No | — | — | — | Saved poker hands are records of real hands, declared under Other User Content. The trainer and Study stay with admins (Inv §4). |
| Customer Support | No | — | — | — | No in-app support channel. A report of another user's message or hand goes to moderation, not support. |
| Other User Content | **Yes** | Yes | No | AF | Schedules, conditional plans, personal days and their flights, stays and cars, result and session notes, live updates, saved hands (which may name other players) and hand links, reports and blocks (Inv §4, §15). |

### Browsing History
**No.**

### Search History
**No.** Place searches and member searches are answered in real time and not stored by us. The
server forwards place queries to Nominatim with no identifier (Inv §2, §6). The room search filters a list in
the app.

### Identifiers

| Type | Collected | Linked | Tracking | Purposes | Justification |
|---|---|---|---|---|---|
| User ID | **Yes** | Yes | No | AF | Account id and username (Inv §1). |
| Device ID | No | — | — | — | No IDFA or IDFV. The push token (APNs) of a player who turns notifications on is stored to deliver them; Apple does not count a push token as a Device ID (Inv §9, §15). |

### Purchases
Purchase History: **No.** No in-app purchases in this build (Inv §10). **Flips to Yes** (Linked, AF) with the
February update that brings StoreKit: change this answer before that build is submitted.

### Usage Data

| Type | Collected | Linked | Tracking | Purposes | Justification |
|---|---|---|---|---|---|
| Product Interaction | **Yes** | Yes | No | An | The days an account is active, when it first saved an event, logged a result, shared or followed, and where its sign-up came from (Inv §10b). On the operator's server only. |
| Advertising Data | **Yes** | Yes | No | An | The Apple Ads campaign, ad group and keyword ids behind an install, which the app reports once after sign-in (AdServices token, Inv §10b, §15). |
| Other Usage Data | No | — | — | — | SKAdNetwork / AdAttributionKit postbacks are Apple's anonymous copies, linked to no one and not sent by the app. |

### Diagnostics
Crash Data: **No**. Performance Data: **No**. Other Diagnostic Data: **No**.
There is no crash-reporting SDK. Server-side error logs are not data collected from the device
(Inv §12, §13). A session's device label (for "Sign out others") is account security, under App Functionality
of the account itself, not diagnostics.

### Surroundings / Body
Environment Scanning: **No**. Hands: **No**. Head: **No**.

### Other Data
**No.**

## Summary card (as it will appear on the App Store)

**Data Linked to You:**
Contact Info (Name, Email Address), Financial Info (Other Financial Info), Location (Precise, Coarse), User
Content (Emails or Text Messages, Photos or Videos, Other User Content), Identifiers (User ID), Usage Data
(Product Interaction, Advertising Data).

**Data Not Linked to You:** none.

**Data Used to Track You:** none.

## Other App Store Connect fields that depend on privacy

- **Privacy Policy URL** (required): https://futurega.me/privacy, published from `privacy-policy-draft.md` once
  the owner answers its CHECK items. It must say what the summary card says, the Apple Ads attribution included.
- **Account deletion** (Guideline 5.1.1(v)): in place. `DELETE /api/account` clears every table in
  `USER_TABLES` (`lib/feature-mounts.js`); the entry point is Settings (and Search: "Delete account").
- **User Privacy Choices URL**: optional. Could point to the deletion instructions in the policy.
- **Third-party data**: the Table Scanner sends other people's names, read from a photograph, to Anthropic, and a
  saved hand may name other players. A sentence in the review notes covers it.
- **Privacy manifest**: the app target has no `PrivacyInfo.xcprivacy`, and AppDelegate reads `UserDefaults` (the
  App lock's privacy screen), a "required reason" API. Every upload has been accepted, but Apple reports a missing
  declaration by email (ITMS-91053) as well as by refusing: the owner checks the developer inbox for one. If there
  is one, the Mac adds an app-level manifest declaring `NSPrivacyAccessedAPICategoryUserDefaults` (reason `CA92.1`)
  and `NSPrivacyTracking = false` before the submission build.
