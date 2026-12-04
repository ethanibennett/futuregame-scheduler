# What we tout at launch

Written 2026-11-04 for the 5 January 2027 launch (App Store submission Fri 11 Dec). Built from the launch plan
(artifact 5k5qVK6Y8cPmzdMXjJEDgW, sections 3 and 11), `docs/app-store-listing.md`, `MONETIZATION-PLAN.md` and what the
code does today. The lines are drafts in the plan's approved language. **Status** says what a person can do today: a
feature admins can see is not yet a feature we can advertise.

The working plan built on this list is `docs/launch-plan.md` (v2, 17 Nov 2026).

## The rules every line follows

From the plan's section 11 and the listing:

- Sell planning, not outcomes: no "win", "crush", "beat the field", no profit or ROI, no "cash" meaning money.
- No online room named, in anything an ad links to. No casino logos, no "official" or "partner".
- Never name where the listings or the clocks come from (PokerAtlas, Bravo, WSOP+).
- Any figure on screen is sample data and says so; friends and hands are demo accounts with made-up names.
- Every paid post carries "For live tournament players 21+. No real-money gambling in the app. Not affiliated with any
  casino or poker room."

## 1. Lead with these: open to everyone today

What PokerAtlas does not offer comes first (plan, section 3): the clash, the plans, the crew, results beside the plan.

| # | Feature | The line | Status |
|---|---|---|---|
| 1 | Every live series in one schedule | "Every live series near you, each in its room's own time." | Live. /live counted 1,655 events in 76 series at 63 rooms over 30 days on 2026-11-04; use the count on the day |
| 2 | The clash, flagged first | "See the clash before you register for both." | Live: My Schedule's conflict banner. **Paywall conflict, below** |
| 3 | If-bag and if-bust plans | "Plan for bagging. Plan for busting." | Live: If I Bag / If I Bust on a saved event |
| 4 | Every flight, compared | "Pick the flight that fits your week." | Live (checked 2026-11-21): an opened Day 1 card's "Compare N flights" opens every Day 1 flight side by side (day and start, level length, late reg, Saved, Overlaps with a saved event, Save, "If I bust A"), open to everyone. Screenshot 4's "Nine flights. Pick the one that fits." is true of it |
| 5 | Late reg, counted down | "Never miss late reg." | Live: the bar on each running card |
| 6 | The room's live clock | "The live level and clock, wherever the room publishes one." | Live for some rooms, so always with that qualifier. Mid-Atlantic, checked: Borgata, Live! Philadelphia, Parx, Maryland Live! and MGM National Harbor on 2026-10-15; Live! Philadelphia again on 2026-11-21, after WSOP+ was added (Live! Cup VIII Flight I, level 4, 200/400, 267 entries). None at Harrah's AC, Horseshoe Baltimore or Wind Creek. Check again on capture day |
| 7 | Only what you can drive to | "Filter by distance from home." | Live |
| 8 | Mixed games first class | "HORSE, stud, draw, PLO hi-lo: filter by the games you play." | Live |
| 9 | Bring the crew | "See where your friends are playing. Send your week in one link." | Live: Social and the share link. Social's empty state is what a new user sees, so seed the screenshot |
| 10 | Every result recorded | "Every event. Every finish. Your season at a glance." | Live, as counts and finishes. Keep it below the planning features |
| 11 | Built by a player | "A working pro built the app he wanted." | True today. This is Ad 12, launch-day anchor |
| 12 | Free | "Free." until 1 March, then "Free to start." | Live |
| 13 | Logging free, with no cap | "Log every result and session, free, with no cap." | Live, and after 1 March too (owner, 2026-12-04; bankroll catalogue 39): Free logs unlimited results and cash sessions, sees the basic figures and imports; the paid plans add analysis, staking and the tax report (`lib/billing/features.js`). Say "no cap" against trackers that cap a free month, never name them in an ad |
| 14 | Switching | "Bring your history from the tracker you use now." | Live (owner, 2026-12-04; bankroll catalogue 40): Bankroll > Import reads a CSV from any tracker (Poker Bankroll Tracker and Pokerbase's Custom Sheet on sight, any other file's columns read for the player), with a how-to per app ("Moving from another app"); the empty results list offers it. No time claim ("two minutes") until it is timed on a real export |

## 2. The hand replayer: open to everyone (owner, 2026-11-05)

A fourth-week story in the plan (Ad 3, screenshot 9, the third preview, the keywords `replayer,hand`). Hands is one tab
for every account; Study, the Scanner, and typing or saying a hand stay with admins. `npm run check:replayer-games`
plays every game on offer through the real screens.

| Feature | The line | Status |
|---|---|---|
| Hand replayer | "Replay any hand, in any game." | Open. Our most shareable feature. A guest can build and replay a hand; keeping one takes an account |
| Every game | "Hold'em, Omaha, stud, draw, and more." | Open: 59 picker rows, every named game with its own rules (`docs/replayer-hidden-games.md`). Only the Super and Action stud toggles stay off |
| Share a replay | "Send the hand in one link." | Open. Works signed out |
| Export to PokerTracker | "Your saved hands, in PokerTracker and Hold'em Manager." | Open. PokerTracker analyses Hold'em and four-card Omaha; other games have no format or are skipped there, and the sheet says which |
| Quick add, typed or spoken | "Say the hand. It builds the replay." | Admins only. The plan opens it only if the parser eval passes against the real model, with a daily cap per user |

## 3. Play against the solver: not at launch

Play a hand, Hand trainer, Quick spots, Watch the solver, Solve a spot and Price a draw (Hands > Study) are now one thing
and read well, but keep them out of launch copy:

- They are admins only, and the solver routes are admin-only on the server.
- Render is missing the A-5 and Stud 8 blueprints, and three-way Razz's, so Study offers Razz, 2-7 and Badugi.
- Nobody has played them at scale. Grades need people who will read a caveat, and "graded by the solver" reads as a
  promise of better results.

A strong later story for serious players, and the plan's mixed-game audience (segment 4) is the place to start.

## 4. Do not tout yet

| Feature | Why |
|---|---|
| Bankroll, reports, analytics, expenses, tax | Betas for admins. Apple Ads treats gambling statistics as real-money gambling, and the plan keeps product pages to record-keeping |
| Cash games | Every account since 2026-12-01 (owner: "make all cash features available to all users"): the live board and Bankroll's Cash and All sections (cash sessions, the live session, its Live Activity). Still not touted: "cash" is a word the plan avoids. Ad 11's cash card is now true of the app, if the owner wants it back |
| Staking, backer pages, settlement | Admins only (segment 5, "held until staking ships"). Backer pages already work for the owner's own backers |
| Online rooms | Never in ads or on linked pages. Off until a user turns them on |
| The Mac app | The listing says it launches later, but the plan's sign-off still says "iPhone, iPad and Mac" |
| Calendar sync | **Built since** (Features 1, 2026-11-11): Export Schedule › Subscribe, a private `/cal/<token>.ics` link for Apple and Google calendars, open to every account. The plan (v2, section 8) makes it a Reel, "Your schedule, in the calendar you already use". Still on the Pro side of `MONETIZATION-PLAN.md` from 1 March, so decide that with the clash question before it is touted as free |
| The Swiss theme, the MCP connector, session bridge | Owner tools |

## 5. Decisions and gaps this list turned up

1. **Hands: decided, open to everyone (2026-11-05).** Fourteen named games (16 picker rows) and the Super and Action stud toggles are out until they have rules.
2. **Conflict detection is on the paid side of `MONETIZATION-PLAN.md`,** and it is our lead feature. From 1 March, "see the
   clash" would be a paid claim beside "Free to start", and Pro is also where the plan puts more than 5 saved events and
   more than 5 results a month. Worth deciding before the screenshots are made.
3. ~~**"Every flight side by side" needs to be true or reworded.**~~ **True since 2026-11-11** (Features 2,
   `FlightCompareSheet.jsx`; checked 2026-11-21): screenshot 4, /live, the listing and Ad 9 can keep the line.
4. **Mac in the sign-off.** Pick one: the listing says no, the plan's ads say yes (open question 5, due 4 Dec).
5. **Live clocks in the Mid-Atlantic.** The first ads pin those rooms. WSOP+ was added on 2026-10-23, so re-check Parx,
   Live!, Borgata and Maryland Live! on a running event before Ad 2 runs there. **Live! Philadelphia re-checked
   2026-11-21** (a running Bravo clock through `clockForEvent`); Borgata, Parx and Maryland Live! had no event in the
   feed that day. Borgata's Pure Grind runs from Wed 25 Nov: check it then.
