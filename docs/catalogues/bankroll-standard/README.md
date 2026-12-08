# The Bankroll Standard: 40 proposals, all picked

The catalogue (`index.html`, published at https://claude.ai/artifact/39apHtafEMTqsrcY37NHX7) proposed 40 ways to put
futurega.me's bankroll ahead of Poker Bankroll Tracker, Pokerbase, Poker Analytics and Left Pocket. The owner picked
every one on 2026-12-04 ("Bankroll picks: 1, 2, … 40"). This file tracks each; update its line when it ships.

Order of work: open what is built (1-7, 9), robustness (19-26), what only we can do (10-18), matching the field
(27-37), staking for every player (8), reach and price (38-40). Anything that lands before Fri 11 Dec 2026 goes into the
App Store review build.

| # | Proposal | Status |
|---|---|---|
| 1 | The Overview for every account | Shipped 2026-12-04 |
| 2 | Reports and filters for everyone (and Analytics) | Shipped 2026-12-04 |
| 3 | Locations | Shipped 2026-12-04 |
| 4 | Several bankrolls | Shipped 2026-12-04 |
| 5 | Expenses, income and Trips | Shipped 2026-12-04 |
| 6 | Goals and Rules | Shipped 2026-12-04 |
| 7 | Import from any tracker, for everyone | Shipped 2026-12-04 |
| 8 | Staking for every player | Shipped 2026-12-04 in part: series, backers, agreements, settlement sheets, packages and series backers' pages for every player. The standing roster (standing backers' pages, partial payments, Sunday reminders) is still the console owner's: it lives in the dashboard's records and needs its own move |
| 9 | The tax report | Shipped 2026-12-04 |
| 10 | Results that log themselves | Shipped 2026-12-04 (09:00 ET push for yesterday's unlogged events; opens the filled form) |
| 11 | The bust, measured | Shipped 2026-12-04 (every live update keeps the clock's level; a result shows "In at level 6 · out at level 14 (2K/4K) with 22 BB") |
| 12 | Tournament stats by structure | Shipped 2026-12-04 (Analytics: Registered at, Starting stack, Flight, Bullets, beside buy-in and field) |
| 13 | Your bust curve | Shipped 2026-12-04 (Analytics: "Where your tournaments end", by level or by big blinds, beside the cashes) |
| 14 | A series is one ledger | Shipped 2026-12-04 (a Travel Day item's cost books itself as travel or lodging; a trip ends "Worth it: up $X after $Y of travel and stay". Backers' shares wait for 8) |
| 15 | Cash sessions that fill themselves | Shipped 2026-12-04 (Start offers "Nearest running: Parx Casino (1.7 mi) · NLH 2/5 · 3 tables", Use it) |
| 16 | A session's hands | Shipped 2026-12-04 (a session's page and a result's card list the hands saved during it / tagged with it; a tap opens one in Hands) |
| 17 | Friends' sweat for cash games too | Shipped 2026-12-04 (a Share switch on the live screen, off by default; Social's "At the cash tables") |
| 18 | Packages shared to your groups | Shipped 2026-12-04 (Share to a group on a package; the feed shows See the package; requests and accepting as before. Staking is still the admins' until 8) |
| 19 | Logging with no signal | Shipped 2026-12-04 (starting a session still needs signal) |
| 20 | Exchange rates by date | Shipped 2026-12-04 |
| 21 | Recently deleted | Shipped 2026-12-04 (Bankroll > Import) |
| 22 | Edit history | Shipped 2026-12-04 (a result's card, a session's page; expenses recorded, read by the route) |
| 23 | Every screen agrees to the cent | Shipped 2026-12-04 (`test:money-agree`; it found Reports, backer shares and the owner API reading a result's currency from its venue alone) |
| 24 | Time zones and midnight | Shipped 2026-12-04 (a session keeps its zone; midnight and clock changes were already right) |
| 25 | Your data, always yours | Shipped 2026-12-04: the monthly copy (opt-in, bankroll records only: no backer links in email). Left Pocket's and Poker Analytics' CSVs go through the column reader; named presets wait for their published columns |
| 26 | A duplicate guard | Shipped 2026-12-04 (past cash sessions and expenses; a result was already one per event) |
| 27 | Is my win rate real? | Shipped 2026-12-04 (Reports: the likely range of the hourly and ROI, and a downswing simulator from the player's own results, under the filters) |
| 28 | A calendar heat map | Shipped 2026-12-04 (the Overview: Month, a played day listing its results, or Year, the twelve months as squares) |
| 29 | Rakeback, comps and promos | Shipped 2026-12-04 (Comps and Promos beside Rakeback, each naming its room; a rate per hour fills the amount; Reports' hourly with and without) |
| 30 | Mental game notes | Shipped 2026-12-04 (focus, tilt and sleep on a session's page and a result's card; Reports by each. Custom scales not built) |
| 31 | The Apple Watch at the table | Shipped 2026-12-04: the cash session from the wrist (clock, stack, rebuy, pause, cash out) for every account, built by the Mac's check; the complication (circular, rectangular, inline, corner: the session's clock, stakes and stack) 2026-12-05 |
| 32 | Home-screen widgets | Shipped 2026-12-04 (the Bankroll widget, small, medium and the lock screen: this month, the roll, a running cash session; Hide money masks it; built and signed by the Mac's check. On a phone from the next nightly build) |
| 33 | Ask your bankroll | Shipped 2026-12-04 (Reports' Ask: the model picks filters from the player's own lists, the app states the figure. Not yet tried against the live model: no key on this box) |
| 34 | The weekly review | Shipped 2026-12-04 (a Monday push to everyone who played last week: result, hours, best and worst, goals; opens the Overview) |
| 35 | Benchmarks | Shipped 2026-12-04 (Reports' How you compare: opt-in both ways, a level shown only where 20 or more count, as quartiles and your place) |
| 36 | Bulk edit on the desktop | Shipped 2026-12-04 in part: Bankroll > All's Lines, Select (shift for a run), Move to a bankroll, Tag (cash), Delete. Editing a line in place is not built |
| 37 | The season card | Shipped 2026-12-04 (the calendar's Year: Share <year>; Hide money gives days, events, cashes and hours only) |
| 38 | Android | To do (needs the owner's Google Play account) |
| 39 | Logging is free, forever, with no cap | Shipped 2026-12-04 (the plan matrix: unlimited results and sessions, basic figures and import on Free; the store page says so) |
| 40 | Switching as the pitch | Shipped 2026-12-04 (the empty results list opens the importer and its guides; /live and the store page name it; no "two minutes" until timed) |

## 1-7 and 9, as built (2026-12-04)

The screens were built and tested for the admins' beta; opening them was a gate, not new features. Server:
`requireBankroll` (= `requireRegistered`) in server.js replaces `requireAppAdmin` for `lib/bankrolls.js`,
`bankroll-ledger`, `bankroll-management`, `bankroll-import`, `bankroll-transactions`, `bankroll-reports`, `money-homes`,
`/api/analytics`, `/api/tax-report/entries`, and (in `lib/feature-mounts.js`) the tax links and the CSV column read;
`isBankrollReq` lets any registered account file a result under its own bankroll. The dashboard import and the money
cutover keep their owner checks; `/api/staking` stayed the admins' until 8. App: `bankrollOn` in App.jsx; Backers is left out
of a player's strip and rail (`withoutBackers` in CashLive.jsx).

Checked: every gate test now holds a guest to 403 and an ordinary account to its own data (bankrolls, ledger, reports,
transactions, money homes, tax report, analytics); a fresh non-admin walked every section in WebKit at 402 and 1440 with
no refused request but the owner-only dashboard import (which hides itself) and the scratch server's missing cash board.
