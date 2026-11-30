# futurega.me launch and marketing plan

**Version 2, written Tue 17 Nov 2026.** Seven weeks to launch day, 24 days to the App Store submission.
Published as a page at https://claude.ai/artifact/MuMh23jRPFqngqsdRnQnZK (built from this file by the converter in
the session's scratchpad; this file is the source).

This is the working plan: what we do between now and day 90, who does each piece, and what has to be true
before each step. It supersedes the 13 Oct launch plan (artifact `5k5qVK6Y8cPmzdMXjJEDgW`), which stays
the source for the channel research, the benchmark figures and the 39 cited sources; nothing in the
channel strategy there is reversed here, only brought up to date. The companion documents are
`docs/launch-features.md` (what each ad and screenshot may claim, with status), `docs/app-store-listing.md`
(the paste-ready store page) and `MONETIZATION-PLAN.md` (prices and gating).

The rules every line of copy follows are unchanged and are not repeated in full: sell planning, not
outcomes; never name an online room, a casino logo or a data provider; every figure on screen is sample
data; every paid post carries the 21+ footer. They are in `docs/launch-features.md`, "The rules every line
follows", and the 13 Oct plan's section 11.

---

## 1. The plan on one page

| | |
|---|---|
| **Launch day** | Tue 5 Jan 2027, 07:00 ET. Manual release of a build approved in December. |
| **Soft launch** | Public TestFlight link Tue 1 Dec (Beta App Review by Tue 24 Nov). 100 to 300 players: the owner's network, the Philadelphia rooms, current testers. |
| **Submission** | Fri 11 Dec, iPhone and iPad, 18+, manual release. Leaves room for one rejection before Apple's holiday slowdown. No Mac set: the Mac app launches later (owner, 15 Oct). |
| **Price** | Free at launch. Paywall Mon 1 Mar 2027 (`PAYWALL_LIVE=1`), with the Summer Pass on sale and a founding annual price until 15 Apr. |
| **Budget** | $10,000 over 90 days in three gates: $2,000, then $3,000 at Gate 1 (Tue 19 Jan), then $5,000 at Gate 2 (Mon 15 Feb). Gate 3 (Mon 22 Mar) decides the WSOP budget. |
| **Lead channels** | Apple Ads on poker-intent search terms first. Meta Reels and Stories pinned on the Mid-Atlantic rooms second. The owner on camera (Ad 12) as launch week's anchor. TikTok, YouTube and Reddit organic until their reviews say otherwise. |
| **Landing** | App Store product pages (one per theme) and futurega.me/live, which carries no online room. |
| **Measurement** | First party and server side. No Meta SDK, no ATT prompt. Growth cohorts in Admin → Growth today; Apple Ads and SKAdNetwork attribution once the Mac compiles the native half. |
| **Owner's time** | 3 to 4 hours a week until December, 15 to 20 in launch week, 5 to 6 a week after. |

**What changed since 13 Oct, in one paragraph.** The feature set is far larger: Hands (the replayer) is
open to everyone, 59 games deep and held to an outside engine; the Features catalogue put 44 features in
(a calendar subscription, flights side by side, invite links, saved-event change alerts, a lock-screen Live
Activity, Sign in with Apple, report and block, offline hands); the Laws of UX audit renamed Home and
cleaned every money field. The landing page, live-only defaults, growth measurement, the server half of
attribution, the server half of App Store billing and the paywall switch are built. The listing is
drafted. The owner answered six of the seven open questions. Ad work has been paused since 14 Oct, with
seven of the twelve ads rendered. The live feed roughly doubled: 2,302 live events in 109 series at 84
rooms over the next 30 days (counted 17 Nov), against 1,236 / 71 / 62 on 15 Oct.

---

## 2. Where we stand: the 13 Oct actions and questions

### The ten actions

| # | Action | Status on 17 Nov |
|---|---|---|
| 1 | Approve dates, price, budget; answer the data and ACR questions | **Done** (owner, 15 Oct): no data agreement, so no provider is named anywhere; ACR stays in the store build until review objects; prices stand. |
| 2 | Set the launch feature set | **Done** (owner, 5 Nov): Hands open to everyone. Quick add (typed or spoken) stays with admins until the parser eval passes; the eval runs from Admin with the server's key. Bankroll, cash, staking stay betas. |
| 3 | Live-only defaults and futurega.me/live; the Mid-Atlantic clock check | **Done.** New browsers start live-only with the state filter on. /live is live and counts the next 30 days. Clocks confirmed through the app for Borgata and Parx (17 Oct) and through Bravo for Live! Philadelphia, Maryland Live! and MGM National Harbor (15 Oct); WSOP+ clocks since 23 Oct cover every WSOP-run stop. Not Harrah's AC, Horseshoe Baltimore or Wind Creek. |
| 4 | Open the ad accounts | **Owner; not visible from the repo.** Apple Ads (advanced), Meta business verification and app registration, Reddit Ads, the Small Business Program, the App Store Connect campaign provider token, the TikTok rep email. Confirm each in section 10. |
| 5 | First-party growth measurement | **Done.** `growth_events`, `user_days`, source capture (first touch, `?src=`, UTM, platform, "How did you hear about us?"), the 13-week cohort report in Admin → Growth. Not yet: the Monday scorecard as an email. |
| 6 | Native attribution and store hygiene | **Server half done** (`lib/attribution.js`: postback endpoints, the Apple Ads token resolver). **Native half on the Mac** (issue #279): the AdServices token post, SKAdNetwork conversion values, the Info.plist endpoints. The β and `webContentsDebuggingEnabled` wait for the submission build, deliberately. |
| 7 | Paid cuts | **Paused since 14 Oct** (memory `ads-paused`). Rendered: Ads 1, 2, 3, 4, 5, 6 and 9 at 15 s and 30 s. Stills only: 11. Need the owner: 7, 8, 10, 12. None has had the guardrail edits (section 8). Resuming is an explicit owner decision. |
| 8 | The App Store page | **Drafted** (`docs/app-store-listing.md`). Owner to supply: the privacy policy's 21 CHECK answers, a support address, the review demo account. Screenshots and previews not yet captured. |
| 9 | Film Ad 12, sign the creators | **Owner, due Tue 15 Dec.** |
| 10 | The paywall | **Server half done** (`lib/billing/apple.js`, `features.js`, `PAYWALL_LIVE`). StoreKit 2 plugin in a February update (owner, 30 Nov). Seven products to create in App Store Connect, Lifetime Pro among them (section 11). Web checkout undecided. |

### The seven questions

| Question | Answer |
|---|---|
| Data agreement with PokerAtlas or Bravo? | No. Keep both quiet; no provider is named in the app, the ads, the keywords or the press pitch. |
| ACR in the store build? | Stays, until a reviewer objects. The fix is to drop it from the store build; the web keeps it. |
| Mid-Atlantic clocks? | Yes for Borgata, Parx, Live! Philadelphia, Maryland Live!, MGM National Harbor. Ad 2's "The room's real clock" line can run in the Mid-Atlantic, filmed on a Borgata or Parx event. |
| Web app payment? | Subscribers through the App Store keep their plan on the web (built: the purchase lands on the account). A web checkout of its own is **open**; see section 11. |
| Mac in the sign-off? | No. "Free on iPhone and iPad." The Mac app launches later. |
| Playing the BWPO? | **Open.** It sets launch week's hours. |
| Price against PokerAtlas PRO? | Prices stand; the owner asks testers. Revisit at Gate 3. |

---

## 3. Positioning

**For live tournament players who plan their weeks around series, futurega.me turns every live series
near you into a plan.** It flags the clash before you register, keeps the backup for when you bust, puts
your crew and your results beside the plan, and replays any hand in any game. Listings apps let you
favourite events and follow clocks. futurega.me plans what you will play, flight by flight.

Campaign line: **"Your whole poker calendar."** Sign-off: **"futurega.me · Free on iPhone and iPad."**
From 1 March: "Free to start."

### The pillars, revised

The 13 Oct plan had six. Two things moved: the replayer is now a pillar (it is open, deep and the most
shareable thing we have), and three catalogue features give the planning pillar claims PokerAtlas PRO
cannot match or charges for.

| Pillar | The claim | Proof in the product today | Ads |
|---|---|---|---|
| Every series, one schedule | Every live series near you, each in its room's own time. | 2,302 live events, 109 series, 84 rooms in the next 30 days (17 Nov). Distance, game and buy-in filters. Mixed games first class. | 1, 7, 11 |
| Plan for bagging, plan for busting | The clash flagged before you register. If-bag and if-bust plans. Every flight side by side. | The conflict banner; the plans on a saved event; `FlightCompareSheet` (catalogue 2, built). **Clash detection flags same-start events only** (open question since 20 Oct, section 11). | 9, 2, 8 |
| Late reg and the room's clock | Late reg counted down on every running card; the room's live clock where it publishes one. | Bravo, PokerAtlas and WSOP+ clocks; the `ClockRow` on the card; the Live Activity on the lock screen (iOS, built 15 Nov). | 2, 8 |
| It keeps up with you | Subscribe to your schedule in Apple, Google or Outlook Calendar. A push when a saved event moves or a followed room posts a series. | `/cal/<token>.ics` (catalogue 1); `event_changes`, `room_follows` (4, 8). PokerAtlas PRO sells calendar sync; we give it away until 1 March. | new (section 8) |
| Bring the crew | See where your friends are playing. Send your week in one link. An invite link that connects the friend who signs up from it. | Social, the share link, `/i/<token>` invites and the QR at the table (36, 37), plans in common (40), send a hand (26). | 5 |
| Replay any hand, in any game | Hold'em, Omaha, stud, draw, 59 games. Share it in one link. Export to PokerTracker. | Hands, open to everyone (5 Nov); the share link works signed out; the oracle holds every game. | 3 |
| Record every result | Every event, every finish, your season at a glance. Counts and finishes, never money, in ads. | Results; Bankroll stays a beta and out of copy. | 4, 10 |
| Built by a player | A working pro built the app he wanted. | The owner, at his own table. | 12, 11 |

Not touted at launch (unchanged from `docs/launch-features.md` section 4): bankroll, reports, tax, cash
games, staking and backer pages, online rooms, the Mac app, Study and the solver, the Swiss theme.

---

## 4. Audiences

Unchanged from 13 Oct, in the order the money goes. The figures and sources are in that plan's section 4.

1. **Mid-Atlantic regulars** (PA, NJ, MD, DE, DC). The owner's home rooms, the densest poker map in the
   East, cheap to pin, and word of mouth travels room to room. The first dollars.
2. **Series travelers.** The biggest buyers of a planner; demand runs from the WSOP schedule drop (mid
   February) to the Main Event (July). From Gate 1.
3. **Crews.** A referral loop, not a targeting audience. Every invite link and shared week lowers every
   other segment's cost. Always on.
4. **Mixed-game players.** Small, loyal, underserved, quick to talk. From Gate 2, and the right first
   audience for Study when it opens.
5. **Staked pros and backers.** Highest value (Pro+). Held until staking ships to users.
6. **Online-only grinders.** No paid spend ever; served in the app, filtered to their state.

**What the feed says about January.** The watcher lists series, not daily tournaments, and on 17 Nov it
holds 39 series with events between 28 Dec and 15 Feb. The US ones: Seminole Hard Rock Poker Showdown
(116 events), the Venetian's DeepStack Showdown and New Year's Extravaganza (125 together), Wynn Signature
January, Thunder Valley's UNCORK, two MSPT stops, TCH Houston. **In the Mid-Atlantic, only Borgata's Pure
Grind Minor Mystery Bounty (5 events).** The BWPO 2027 schedule is not published; the 2026 one came out in
December and ran 2 to 18 Jan. Until it lands, the Mid-Atlantic pins have little to point at, so the
contingency in section 6 (launch on the generic pages, start the Borgata pins the day the schedule is in)
is the likely path, not the fallback. Series pins (M2) should also be built for Hollywood FL and the Venetian,
which are the big January rooms the feed does carry.

---

## 5. The countdown: Tue 17 Nov to Mon 4 Jan

Seven weeks. Each week lists what only the owner can do, what Claude does here, and what the Mac has to
build. A week's exit is the test of whether we are on time.

### Week 1 · Tue 17 Nov – Sun 22 Nov · decide and unblock

**Owner**
- Decide: resume ad work (section 8), or launch on organic creative only. This is the one decision that
  gates the most work, so it comes first.
- Decide: is the clash check free or Pro from 1 March (section 11). It changes screenshot 2 and every ad.
- Answer the privacy policy's 21 CHECK items (`docs/privacy/privacy-policy-draft.md`): operator name,
  contact address, retention, response time. Pick the support address.
- Confirm the ad accounts of action 4 exist (section 10 lists each).
- Submit the current TestFlight build to **Beta App Review** for a public link, by Tue 24 Nov. The
  review takes a few days and a public link is a different thing from the internal testers we have.

**Claude**
- Publish `/privacy` and `/support` once the answers are in.
- Reword screenshot 9's caption and Ad 3's line for a replayer without quick add: "Replay any hand, in
  any game." (section 8).
- Confirm the three "check first" items in `docs/launch-features.md`: flights side by side on screen
  (catalogue 2 is built; confirm the sheet's wording against screenshot 4), Social's empty state seeded for
  the screenshot, the clock's caveat wording.
- Send the Mac the #279 list in one handoff issue with a date (section 9).

**Exit:** the privacy policy is live, the Beta App Review is in, the two decisions are made.

### Week 2 · Mon 23 Nov – Sun 29 Nov · the store build takes shape

**Owner**
- Make the review demo account on the TestFlight build: a few saved events, one bag/bust plan, one logged
  result, three friends among the demo accounts. Credentials go in the review notes only.
- Email a TikTok US sales rep about eligibility (the answer takes weeks; TikTok stays organic until it is
  in writing).
- Shortlist three Mid-Atlantic creators (5K to 100K followers, 21+). Terms in section 7.

**Claude**
- Screenshot plan: seed a scratch DB that makes every one of the nine screens look right (events near
  Philadelphia, a Day 1 with plans and a clash, a running card with a clock, a nine-flight event, the
  location sheet at 100 miles, Social with demo friends, the game filter on mixed games, Results as counts,
  an 8-handed showdown). Capture at iPhone 6.9-inch and iPad 13-inch with the grid overlay off.
- The Monday scorecard as a report Admin can open (the 13 Oct section 14 table, read from the server), so
  launch week has it. An email can follow.
- Run every guard on the store build's branch: `check:controls`, `check:clipping`, `check:replayer-games`,
  `check:replayer-collisions`, the full `test:*` set.

**Mac** (#279): the InAppReview plugin (the ratings prompt is built and waits for it), the AdServices
token post, the SKAdNetwork values and Info.plist endpoints, the StoreKit 2 plugin. These are the native
pieces of actions 6 and 10 and they have been waiting since 15 Oct; the plan needs them in a TestFlight
build by Fri 4 Dec to be in the submission.

**Exit:** nine screenshots captured; the demo account exists; the Mac has a dated list.

### Week 3 · Mon 30 Nov – Sun 6 Dec · soft launch

**Owner**
- **Tue 1 Dec: the public TestFlight link goes out** to 100 to 300 players: the owner's network, the
  Philadelphia and Atlantic City rooms, the Discord. Ask each for one thing: save your week and tell us
  what is missing.
- Watch the BWPO announcement (Borgata and BetMGM Poker publish it in early December). The day it lands,
  say so here.
- If ads resumed: approve the guardrail recuts (section 8).

**Claude**
- Read the testers' first week in Admin → Growth: activation (first save within 7 days) is the number.
  The soft launch's exit is 50% or better. Under 40%, the first-run flow is the problem, not the ads, and
  onboarding gets the week.
- The BWPO schedule: the day Borgata publishes it, confirm the feed carries it or import it by hand that
  day (`docs/schedule-import-gotchas` in memory: the import hits prod and flights can collide on
  `stable_id`). Then the promotional text, the Series product page and the In-App Event go to review.
- Three preview videos cut from the ads if ads resumed; otherwise from screen recordings of the app
  (footage must be the app itself).
- `webContentsDebuggingEnabled: false` and the β dropped, on the submission branch only.

**Exit:** testers on the public link; activation read; the submission build frozen by Fri 4 Dec with the
native pieces in.

### Week 4 · Mon 7 Dec – Sun 13 Dec · submit

**Owner**
- **Fri 11 Dec: submit** to App Review with manual release, 18+, the review notes from the listing, the
  demo account. Expect the 5.3 review to take longer; that is why it is the 11th.
- Set the Server Notifications URL. The seven in-app purchase products (`docs/app-store-listing.md`, "In-app
  purchases") go to review with the February build that sells them (owner, 30 Nov), not this one.

**Claude**
- Draft the press pitch (PokerNews, CardPlayer, pokerfuse), the room-manager email, the Reddit and Two
  Plus Two posts, the launch-day Instagram captions, each in the owner's voice, for approval the week of
  28 Dec.
- Build the Apple Ads campaigns (section 10's six campaigns, paused) and the Meta campaigns M1 and M2
  (paused), as far as the accounts allow without a live app. Ad groups point at the matching product page.

**Exit:** the build is in review; the campaigns exist, paused.

### Week 5 · Mon 14 Dec – Sun 20 Dec · film, sign, reply to review

**Owner**
- **Tue 15 Dec: film Ad 12.** One take, your words, your table: why you built it, what it does, "Out now.
  Tell me what to build next." Fifteen and thirty seconds.
- Sign the three creators: barter through the BWPO (a year of Pro+ from 1 March, a creator code, 30 days
  of Partnership-ad rights), paid Reels only after Gate 2. FTC label, 21+ with ID, no casino logos, no
  online rooms, no outcome claims.
- Answer App Review the same day if it asks. If it objects to ACR: drop ACR from the store build, resubmit.

**Claude**
- The custom product pages: Schedule, Clocks, Planner, Mixed games (Tracker waits for Gate 1). Each has
  its own screenshots and promo text; each ad group, creator link and Reddit post points at one.
- The In-App Event for the BWPO, if its schedule is in: "Plan every flight of the Borgata Winter Poker
  Open", publishable at most 14 days before it starts, so it goes live with the release.

**Exit:** Ad 12 filmed; creators signed; approval in hand or a resubmission in.

### Week 6 · Mon 21 Dec – Sun 27 Dec · quiet week

Apple's review runs slow this week. Nothing is submitted. The owner is off. Claude keeps the feed healthy
(the January series will be landing in the watcher now) and answers testers.

### Week 7 · Mon 28 Dec – Mon 4 Jan · load the week

**Owner**
- **Mon 28 Dec: the press pitch goes out, embargoed to 5 Jan.** The founder story with the app's own
  BWPO count once the schedule is in. The clocks and the data sources stay out of the pitch.
- Ask every tester to install from the store and rate it on launch day (Apple counts ratings from the
  store build only).
- **Sun 3 Jan: launch-week posts queued** in Meta Business Suite: Ad 12, the BWPO carousel, Ad 1, Ad 9.
  If you are playing the BWPO, this is the whole week's posting; comments get answered on breaks.

**Claude**
- The final Sunday carousel before launch, for Philadelphia / Atlantic City and DC / Baltimore (section 7
  on the regions).
- Set `APP_STORE_ID` and `APP_STORE_PT` on Render the moment the app has a store id, so /live shows the
  App Store button with each ad's `?ct=`. Swap the text button for Apple's badge artwork.
- A last read of Admin → Growth on the testers: activation and D7 are the baselines launch week is judged
  against.

**Exit:** approved build waiting on manual release; posts queued; press embargoed; baselines written down.

---

## 6. Launch week run-sheet: Tue 5 Jan – Sun 10 Jan

| When | What | Who |
|---|---|---|
| Tue 07:00 ET | Release the build. Check the store page, the badge on /live, the first install's attribution. | Owner releases; Claude checks |
| Tue 08:00 | Ad 12 posted on Instagram, TikTok and Shorts, pinned. Caption footer on every post. | Owner |
| Tue 09:00 | Reddit r/poker and Two Plus Two posts, mod-cleared in advance, written as the owner. Every comment answered for 48 hours. | Owner |
| Tue 10:00 | Room-manager emails to the Mid-Atlantic rooms whose series are in: the link, where to send corrections, a request to share it. Never implying endorsement. | Claude drafts, owner sends |
| Tue 12:00 | Apple Ads live at $15 to $35 a day: Brand, Competitor, Schedule intent, Planner, Discovery. Tracker waits for Gate 1. Meta M1 live; M2 Borgata pins live only if the BWPO schedule is in. | Owner turns on, Claude watches |
| Tue, all day | Testers rate. Press embargo lifts. | |
| Wed | Ad 12 enters Meta M1 and M5 as an ad. First read of Apple Ads search terms; negatives added. | Claude |
| Thu | Creators' barter posts begin (if the BWPO is on). First "Moved from … to …" pushes land for anyone whose saved event re-timed: watch the complaints. | Owner / Claude |
| Sun | Carousel as usual. First weekly scorecard the next morning. | Claude |
| Mon 11 Jan | Scorecard 1: spend, CPI, new accounts by source, activation, D1, ratings, ad-account health. Kill rules applied (section 10). | Claude reports, owner decides |

**If the BWPO schedule is not in the app by launch:** launch on the generic product pages, keep M2 off,
and start the Borgata pins and the In-App Event the day the schedule lands. The 2026 Championship Day 1s
were 10 to 12 January, so even a late schedule gives the pins their best days.

---

## 7. Days 1 to 90: phases, gates and budget

Carried from 13 Oct with the dates confirmed. The reasoning and the benchmark sources are there.

| Phase | Dates | What happens | Exit |
|---|---|---|---|
| Launch | Tue 5 Jan – Sun 31 Jan | Apple Ads and Meta M1 (+ M2 Borgata through the BWPO). Wave 1 hooks: Ads 1, 2, 9, 12. Every comment and review answered. | **Gate 1, Tue 19 Jan**, with up to $2,000 spent: Apple Ads CPI ≤ $6, activation ≥ 45%, no ad-account restrictions. Pass releases M3 (travelers) and M5 (warm) for 1 Feb and the next $3,000. |
| Expand | Mon 1 Feb – Sun 7 Mar | Wave 2: Ad 5 (crew), Ad 8 (creators), Ad 3 (replayer). WSOP 2027 schedule day (expected mid February): imported within two hours, carousel, Apple Ads terms raised, In-App Event and Series page to review. **Mon 1 Mar: paywall live**, Summer Pass on sale, founding annual price. | **Gate 2, Mon 15 Feb**, with up to $5,000 spent: blended cost per activated user ≤ $15 and D7 ≥ 20%. Pass releases M4 (mixed games), the Reddit test, paid creator Reels, one podcast read, the last $5,000. |
| Convert | Mon 8 Mar – Mon 5 Apr | Wave 3: scale the winners; Ad 4 (results, no money) to warm audiences; product-page test on screenshot 1. | **Gate 3, Mon 22 Mar**: ≥ 3% of activated founding users paid, or ≥ 8% of ended trials converted (only trials started 1 to 8 Mar have ended). Pass: plan the $30,000 WSOP budget for May and June. Fail: fix the price or the paywall before spending more. |
| Day 90 | Mon 5 Apr | Review against the KPIs below; set the WSOP budget; brief Ad 7 and the Las Vegas creators. Founding price ends 15 Apr. | |

A failed gate holds spend at its current daily rate; fix the step that failed and re-test for two weeks.

### Budget, recommended scenario ($10,000)

| Channel | Amount | Share | Released |
|---|---|---|---|
| Apple Ads | $3,000 | 30% | from launch; capped by search volume near $50 a day |
| Meta | $4,500 | 45% | M1/M2 from launch; M3/M5 at Gate 1; M4 at Gate 2 |
| Creators (Ad 8) | $1,500 | 15% | barter through the BWPO; paid from Gate 2 |
| Podcasts | $500 | 5% | one host read, booked at Gate 2, aired in March |
| Reddit | $500 | 5% | the February test, from Gate 2 |
| X | $0 | | the $30,000 scenario only |

By month: January $2,500, February $3,500, March to 5 April $4,000. The $2,000 lean and $30,000 scale
scenarios are in the 13 Oct plan, section 10.

### Day-90 KPIs (Mon 5 Apr)

| KPI | Target | Act when |
|---|---|---|
| New accounts | 2,500 | under 150 in a week |
| Activation (first save within 7 days) | ≥ 55% | under 40% |
| D7 retention | ≥ 25% | under 18% |
| D30 retention | ≥ 12% | under 8% |
| Cost per activated user (paid) | ≤ $12 | over $20 |
| Paid conversion from 1 Mar (activated users buying within 30 days) | ≥ 5%; trials ≥ 12% | under 3% |
| Ratings | ≥ 100 at ≥ 4.6 | average under 4.3 |
| Organic share of new accounts | ≥ 40% | under 25% |

Every one of these is read from the server (Admin → Growth), App Store Connect, or the ad platforms. The
weekly scorecard (13 Oct, section 14) is the Monday 09:00 ET version of this table.

---

## 8. Creative

### The twelve ads, status and what each needs before it runs

| Ad | Story | Rendered | Before it runs |
|---|---|---|---|
| 1 | Every series | 15 s + 30 s | Replace the online "Nightly C-Note" card with a live room; "And online too." becomes "Each in its room's own time." |
| 2 | Late reg | 15 s + 30 s | Film the clock card on a Borgata or Parx event (clocks confirmed). The Mid-Atlantic cut may keep "The room's real clock." Confirm the if-bag / if-bust wording against the shipping UI. |
| 3 | The replayer | 15 s + 30 s | **Reword:** quick add is admins only, so "Tell it the hand like you'd text it" and "Type the hand" come out. The story is "Replay any hand, in any game. Send it in one link." The table beats stay; the typing beat goes. |
| 4 | Results | 15 s + 30 s (no-cash cut) | Counts and finishes only. Wave 3, warm audiences, after 1 March. |
| 5 | Where is everyone | 15 s + 30 s | Demo names; confirm the share screen's wording; add the invite link's beat ("the friend who signs up from your link lands on your week"). |
| 6 | Backers | 15 s + 30 s | **Held** until staking ships to users. "Markups and %" overclaims today. |
| 7 | WSOP | storyboard | May. |
| 8 | POV day 3 | storyboard | The creators' own posts. FTC label, 21+, casino filming rules; drop "backers updated". |
| 9 | Which flight | 15 s + 30 s | "$500K GTD" becomes "9 FLIGHTS"; the flights-side-by-side sheet is built, so film the real one. |
| 10 | Year in review | storyboard | December 2027. |
| 11 | Mixed games | stills | Drop the live cash card. Wave 2, M4. |
| 12 | Why I built it | needs the owner | Film by 15 Dec. |

**New creative worth one Reel each, no storyboard yet,** from features built since 13 Oct: the calendar
subscription ("Your schedule, in the calendar you already use"), the saved-event alert ("It moved. You
knew first."), the Live Activity ("Your table, on the lock screen"). Each is a 15-second screen recording
with a caption; none needs Remotion. They go to organic first and into M1 if they hold a 3-second view
rate above 25%.

**Resuming ad work.** Every rendered ad needs its guardrail recut (the table above) and a critique round
before it runs. Remotion code is in the untracked `marketing/ads-remotion/`, renders in
`weekly-graphics/ads/`. The work is paused by the owner's rule (memory `ads-paused`: resume only on an
explicit ask); the Fri 4 Dec date for the paid cuts holds only if that ask comes in week 1 or 2.

### The Sunday carousels

Task Scheduler renders "This week near you" carousels and Stories every Sunday at 18:00 into
`weekly-graphics/<monday>/<region>/`. On 15 Nov it produced Texas (24 tournaments), Florida (30) and
Northeast US (8, from 3 rooms); Europe fell under the 5-tournament minimum. Two things to change before
launch:

- **Regions.** The plan's first audience is the Mid-Atlantic, and "Northeast US" is the nearest region
  with 8 tournaments this week, because the feed lists series, not dailies. Add Philadelphia / Atlantic
  City and DC / Baltimore as regions, accept that some weeks they skip, and add Las Vegas and Florida
  (already produced) as the travelers' regions from February.
- **Posting.** Whether these are reaching @futuregame is the owner's; the plan had them posting from
  Sun 1 Nov. If they are not, start now: the account's history is part of what a creator and a reporter
  check in December.

### Screenshots and previews

Nine screenshots in the listing's order; the captions and screens are in `docs/app-store-listing.md`.
Screenshot 9's caption changes to "Replay any hand, in any game." Three previews (886 × 1920, 15 to 30 s,
app footage only): "Your whole poker calendar" 25 s, "Late reg" 15 s, "Replayer" 15 s.

---

## 9. What the Mac has to build (issue #279)

Everything native in this plan sits on one list, and all of it has waited since 15 Oct. It needs to be in
a TestFlight build by **Fri 4 Dec** to make the 11 Dec submission.

1. **InAppReview plugin** (`SKStoreReviewController`). The web side is built (`utils/review-prompt.js`:
   after the third save or a logged bag, never within an hour of a bust, 120 days between asks).
2. **AdServices**: `AAAttribution.attributionToken()` at first launch, posted to `POST /api/growth/apple-ads`.
3. **SKAdNetwork / AdAttributionKit**: conversion values at each milestone (the six-bit schema in the
   13 Oct plan, section 13) and the two Info.plist postback endpoints, which the server already serves.
4. **StoreKit 2**: ask `GET /api/subscription/apple/account-token`, buy with that `appAccountToken`, post
   `Transaction.jwsRepresentation` to `POST /api/subscription/apple/verify`. **In a February update, not the
   launch build** (owner, 30 Nov: "February it is"): reviewers test any purchase submitted with a build, so in
   the launch build an upgrade would have to be reachable while everything is free. Built by Mon 15 Feb, with
   the seven products, Lifetime Pro among them (section 11).
5. **The Widgets extension's distribution profile** (`app.futurega.me.beta.FuturegameWidgets`): the first
   TestFlight export after 15 Nov needs the Admin key to create it. A "Cloud signing permission error" on
   the nightly is this.
6. **Universal links**: `applinks:futurega.me` is in the entitlements and the AASA is served; check an
   invite link and a shared hand open the app on a TestFlight device.

The nightly build runs when the Mac is awake; the watchdog redispatches a dark-wake failure. A build that
has to land on a date (4 Dec, the submission build) is dispatched by hand and watched.

---

## 10. Channels

### Paid

**Apple Ads: the first dollar.** Advanced, US, iPhone and iPad, new users only, Search Results placement
only, no age or gender refinement (it drops the majority with personalised ads off), manual max CPT bids.
Six campaigns, paused until launch morning:

| Campaign | Terms | Start CPT | Page |
|---|---|---|---|
| Brand | futurega.me, futuregame, future game poker | $1.00 | Default |
| Competitor | hendon mob, pokerbase, poker bankroll tracker. **Never** pokeratlas or bravo. | $2.00 | Schedule |
| Schedule intent | poker tournaments, poker tournament schedule, poker schedule, poker calendar, poker series, live poker, wsop schedule, wsop circuit, borgata poker, parx poker | $2.50 | Schedule; Series |
| Planner and late reg | late registration, poker planner, tournament planner | $2.00 | Planner |
| Tracker intent | poker tracker, bankroll tracker, poker results, poker log, tournament tracker. **From Gate 1.** | $2.50 | Tracker |
| Discovery | broad match + Search Match; harvest terms with 2+ installs into exact each Monday | $1.20 | Default |

Negatives on every campaign: poker game, free poker, poker online, texas holdem game, zynga, governor of
poker, wsop game, slots, casino games, real money, sportsbook, pokerstars, ggpoker, acr, poker clock,
tournament clock, poker timer, pokeratlas, poker atlas, bravo poker.

**Meta: Reels and Stories, pinned.** App promotion optimised for installs, 21+ hard control, Audience
Network off, Advantage+ audience with no suggestions on the pins. No Meta SDK, so judge quality from our
own postback copies and the server's cohorts, not Meta's numbers.

| Campaign | Starts | Audience | Ads |
|---|---|---|---|
| M1 Mid-Atlantic live | Tue 5 Jan | 15-mile pins on Philadelphia (Parx, Live!), Atlantic City, Bethlehem, Hanover MD, Baltimore, National Harbor | 1, 2, 9, 12; 5 from Feb |
| M2 Series pins | each series | 5-mile pin on the host room + 25-mile metro. Borgata through the BWPO once its schedule is in; Hollywood FL and the Venetian for the January series the feed already holds | 9, 2, 1 |
| M3 Series travelers | Mon 1 Feb (Gate 1) | US 21+, interests WSOP, PokerGO, poker tournaments; extra pins on the Strip, LA, South Florida while series run | 9, 1, 8, 3 |
| M4 Mixed games | Mon 15 Feb (Gate 2) | US 21+, stud, razz, Omaha, HORSE interests; capped $15 a day | 11 |
| M5 Warm | Mon 1 Feb | engaged with @futuregame in 90 days, 50% video viewers; ≤ 15% of Meta spend | 5, 12, 3; 4 after 1 Mar |

**Kill and scale rules** (Meta): kill a hook at 3,000 impressions under a 20% 3-second view rate; kill an
ad at $16 with no install or $40 with CPI over $14; scale at CPI ≤ $8 and cost per activated user ≤ $14
after 15 installs, +20% every 72 hours, never faster. Apple Ads: pause a keyword at $20 with no install or
CPA over $10 after 5 installs; raise a bid 15% at CPA ≤ $4 with impression share under 40%. Judge on
two-week windows.

**Reddit:** a $500 test from Gate 2 in r/poker and the four Mid-Atlantic metros, after asking Reddit's ad
review whether a poker app may target r/poker at all. **TikTok:** organic only until a US sales rep says
otherwise in writing. **YouTube and Google:** no paid in the 90 days; the live-only cuts go up as Shorts.
**X:** the $30,000 scenario only.

### The ad accounts (action 4): confirm each exists

Apple Ads (Advanced) with billing · Meta Business verification and the app registered · Reddit Ads · App
Store Small Business Program (15% commission, so the $49.99 annual nets about $42) · App Store Connect
campaign provider token (`APP_STORE_PT`) · the TikTok rep email · a creator agreement template with the
FTC and 21+ terms.

### Organic, community and partners

| Lever | What | Cadence | Who |
|---|---|---|---|
| @futuregame Instagram | The Sunday carousels and Stories; three Reels a week from the ad cuts or screen recordings; Stories daily during big series | Sun 19:00 ET, scheduled in one sitting | Claude queues, owner approves and schedules |
| Founder posts | Ad 12 pinned, then the real week: the saved schedule, a bag, a late-reg sprint. A player's account outperforms a brand's here | 2 a week | Owner |
| Creators | Three Mid-Atlantic players; barter through the BWPO, paid Reels from Gate 2 ($300 to $500 a Reel); Partnership ads from their handles | Sign by 15 Dec | Owner |
| Reddit, Two Plus Two | One launch post each, mod-cleared, as the owner; 48 hours of replies; never seeded comments | 5 to 6 Jan | Owner |
| Room managers | The link, where corrections go, a request to share; no implied endorsement | Week of 4 Jan, then before each series | Claude drafts, owner sends |
| Press | Founder story to PokerNews, CardPlayer, pokerfuse with the BWPO count from the app; no clocks, no data sources | Embargoed pitch Mon 28 Dec | Claude drafts, owner sends |
| Podcasts | Free guest spots first (RecPoker, Bernard Lee), pitched in January; one paid read in March if Gate 2 passes | Jan to Mar | Owner |
| Referral loop | Invite links (`/i/<token>`, the QR) everywhere a plan is finished; the shared week; the shared hand; every share image carries futurega.me. From 1 March, give a month, get a month | Always on | Claude |
| Series moments | Within two hours of a schedule drop (BWPO in December, WSOP 2027 in February): import, carousel, Apple Ads terms, In-App Event and Series page to review | Each major schedule | Claude |
| Discord | The owner's bot already DMs backers. A public futurega.me server is **not** in this plan: it needs daily moderation the owner does not have in launch week. Revisit at day 90 for the mixed-game crowd. | | |

---

## 11. Pricing, the paywall and three open decisions

The prices stand (owner, 15 Oct): Pro $7.99 a month, $49.99 a year (founding $39.99 until 15 Apr), Summer
Pass $18.99 to 1 Aug; Pro+ $14.99, $99.99, $34.99. A 14-day Pro trial. The server's `features.js` carries
`MONETIZATION-PLAN.md` §6 as written, off until `PAYWALL_LIVE=1` on Mon 1 Mar.

**Lifetime Pro** (owner, 30 Nov): $149 once (`app.futurega.me.pro.lifetime`, a non-consumable), sold only in the
founding window, Mon 1 Mar to Thu 15 Apr beside the founding annual, and to the first 500 buyers. It is Pro for as
long as futurega.me runs, including what Pro gains later; never Pro+, which stays a subscription (its business tools,
staking, the scanner and tax, cost the most to run and are what the highest payers want). Why limited and not a
standing plan: a lifetime member keeps costing every year (the clocks, pushes, feeds and every Claude call), and the
player who buys it is the one most likely to have renewed the annual; at $149 against $49.99 a buyer pays off after
three years. Poker players already pay once for their tools (PokerTracker 4 and Hold'em Manager, $60 to $160), which
is the case for offering it at all. Apple cannot cap a product's sales, so the server counts them and the app stops
offering it at 500 or after 15 Apr. Built in February with StoreKit (section 9, item 4): one more product in the
plugin, and the server grants Pro with no end date (a `lifetime` entry in `lib/billing/apple.js` DEFAULT_PRODUCTS).
Before 1 Mar, if not already done: Apple's Small Business Program, 15% instead of 30% (the figures here assume 30%).

Three things to decide before the screenshots are made, because each changes what launch may say:

1. **The clash check: free or Pro?** §6 gates `conflicts` behind Pro; every ad leads with it, and
   screenshot 2 shows it. Recommendation: **free.** It is the hook, it is one computation, and "Free to
   start" beside a paid clash claim is the kind of line that costs a rating. Gate the plans' depth instead
   (more than 5 saved events, calendar sync, export, the replayer's saved hands past a number).
2. **What counts as a clash?** `detectConflicts` flags events that start at the same moment only. Two
   Day 1s four hours apart on the same day are the clash a player means. Decide the rule (same day at the
   same room? overlapping by estimated length?) before screenshot 2 is captured on it. Open since 20 Oct.
3. **The web checkout.** App Store subscribers already keep their plan on the web. Meta and Reddit
   traffic lands on futurega.me; Android visitors get the web app. Either the web stays free past 1 March
   (simplest; Apple's rules on linking out are then moot) or it gets Stripe behind the same
   `subscriptions` table (`MONETIZATION-PLAN.md` §11 planned three sources). Recommendation: **web stays
   free until Gate 3 reads**, then decide with conversion data. Due Mon 15 Feb.

---

## 12. Measurement

**Built and live:** `growth_events` (signup with source, onboarded, activated, result_logged, share_sent,
followed), `user_days`, first touch from /live `?ct=` and the app's `?src=`, UTM capture, the sign-up
form's "How did you hear about us?", the cohort report in Admin → Growth (13 weeks: sign-ups, activated,
D7, D30, sources, the first-week line). Server side: SKAdNetwork and AdAttributionKit postback copies at
`/.well-known/...`, the Apple Ads token resolver crediting `apple-ads/<campaignId>`.

**Waiting on the Mac:** the AdServices token post and the SKAdNetwork values (section 9). Until they ship,
Apple Ads attribution comes from App Store Connect's campaign reports and the "How did you hear" answer,
which at this scale is the most reliable signal anyway.

**Naming:** `utm_source` = meta, apple, reddit, x, creator-<handle>, podcast-<show>, press, ig-organic;
`utm_medium` = paid, organic, referral; `utm_campaign` = 2701-midatl; `utm_content` = ad02-clock-phl. App
Store `ct` follows the same pattern, 30 characters at most: `meta-ad02-phl-2701`.

**The Monday scorecard** (09:00 ET): spend against plan by channel; CPI by channel; new accounts by source;
7-day activation; D1, D7, D30 by cohort and source; cost per activated user; saves per activated user in
the first 7 days; shares and follows per 100 new users; product-page conversion; ratings; creative (3-s
view rate, 15-s hold, link CTR, frequency); ad-account health; from 1 March, trial starts and trial to
paid. Build it as an Admin report in week 2; email later.

**Baselines before launch:** the public TestFlight cohort (1 Dec on) gives activation and D7 for people who
asked for the app. Launch week's numbers are read against those, not against the targets alone.

---

## 13. Risks and what we do about each

| Risk | Likelihood | What we do |
|---|---|---|
| App Review rejects on 5.3 (gambling) or ACR | Real; the plan budgets one rejection | Submit 11 Dec. The review notes say what the app is. If ACR is the objection, drop it from the store build and resubmit the same day; the web keeps it. |
| The Mac is asleep and the submission build does not land | It has happened; nightly runs failed 10 and 11 Nov | Dispatch the 4 Dec build by hand and watch it; the watchdog covers dark wakes; the owner keeps the Mac awake that day. |
| The BWPO schedule is late or not in the feed | Likely late (not published on 17 Nov) | Launch on generic pages; M2 and the In-App Event start the day it lands; import by hand if the feed misses it. |
| Mid-Atlantic pins have little to point at in early January | Likely (the feed holds one Borgata series there) | Lead M1 with Ad 12, Ad 1 and the planner story, not a room; M2 goes to Hollywood FL and the Venetian meanwhile. |
| A data source goes dark or objects | Low in 90 days; press raises it | Never name them; keep the estimated clock; the app reads well on estimates. The 28 Dec pitch leaves clocks out. |
| Meta or Apple Ads flags poker creative | Moderate | Live-only creative and landing; budget two Account Quality appeals; Tracker intent waits for Gate 1 so a review cannot touch launch week. |
| The owner is playing the BWPO | Open | Posts queued 3 Jan; comments on breaks; Claude drafts every reply for approval; 15 to 20 hours is the binding limit. |
| Activation under 40% in the soft launch | Unknown until 1 Dec | Onboarding gets week 3; ads do not start on a funnel that leaks at the first save. |
| Change pushes annoy ("Moved from …") | Low; one push per event per run | Watch the first week's unsubscribes in `notification_prefs`; the 15-minute same-day rule already keeps Triton-style re-times to a bell line. |
| The clash claim reads as paid after 1 March | Certain unless decided | Section 11, decision 1, this week. |

---

## 14. Decisions the owner owes, dated

| By | Decision | Why then |
|---|---|---|
| Fri 20 Nov | Resume ad work, or launch on organic creative only | The 4 Dec paid-cut date and the previews depend on it |
| Fri 20 Nov | Clash check free or Pro; what counts as a clash | Screenshot 2 and every Wave 1 ad |
| Fri 20 Nov | Privacy policy CHECK answers; support address | The listing cannot be submitted without the URLs |
| Tue 24 Nov | Beta App Review submitted for the public TestFlight link | 1 Dec soft launch |
| Mon 30 Nov | Playing the BWPO? | Launch week's hours |
| Fri 4 Dec | The submission build frozen, native pieces in (the Mac) | 11 Dec |
| Tue 15 Dec | Ad 12 filmed; creators signed | Launch day's anchor; barter posts during the BWPO |
| Mon 15 Feb | The web checkout | 1 Mar paywall |
| Mon 22 Mar | Gate 3: the WSOP budget | May and June |

---

## 15. Sources and counts

Live counts: `GET https://futurega.me/api/public/live-summary` on 17 Nov 2026 (18 Nov to 18 Dec: 2,302
events, 109 series, 84 rooms; the route excludes online events, restarts and Personal). January series:
the local feed mirror on 17 Nov, `source_pdf = 'mtt-feed'`, events dated 28 Dec to 15 Feb (39 series).
Feature status: `CLAUDE.md`, `docs/session-handoff.md`, `docs/launch-features.md`, `lib/feature-mounts.js`,
`lib/billing/features.js`, `vite-app/src/utils/review-prompt.js`. Ad renders: `weekly-graphics/ads/`.
Carousels: `weekly-graphics/run.log`. BWPO 2026 dates and the WSOP 2026 dates (26 May to 15 Jul) from
PokerNews and pokerfuse coverage; neither 2027 schedule is published as of 17 Nov. Platform rules,
benchmarks and the audience sizing are cited in the 13 Oct plan's section 17 and are not re-sourced here.
