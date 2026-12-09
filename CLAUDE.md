# futuregame scheduler (futuregame-scheduler)

The poker tournament scheduler/tracker at **futurega.me** — one of five projects in the
futuregame suite (see "The suite" below). This directory is the project's **Windows home**;
sessions opened here own scheduler work.

## Architecture (post-2026-08 reorg — the old single-file frontend is GONE)
- **Frontend**: Vite + React app in `vite-app/` → builds to `public-vite/` (served by the
  server, and wrapped by Capacitor for iOS/Android — see `capacitor.config.json` webDir).
  The legacy single-file `public/index.html` era is dead; its final tree is preserved on
  branch `wip/windows-mtt-feed`. **Two pages since 2026-10-15:** the app (`index.html`, `src/main.jsx`) and
  futurega.me/live, the ads' landing page (`live.html`, `src/live-main.jsx`, about a fifth of the app's JS).
  `live.html` is generated from `index.html` by `vite-app/scripts/make-live-html.mjs`, which `vite.config.js`
  runs on every start (gitignored; edit index.html, never live.html). Anything the landing page needs
  must be imported by it: it does not get the app's CSS or code.
- **Desktop layout**: any window >= 1024px wide (browser, iPad app, Mac app) gets a side rail +
  2 panes (Schedule = list | right pane, the selected event on top and My Schedule under it;
  the third column was dropped 2026-10-10; the two panes sit 2g apart on the background, 2026-10-13) on the SAME g as the phone (g stays 430px/37; panes
  are 9N+1 g, widened by a classic scrollbar's width where one shows). Every tab's panes end on the
  shell's right edge (2026-11-11): Hands and Cash are list | second pane, the rest one pane to the edge.
  **Social is list | second pane too** (owner, 2026-12-01: "this page looks pretty subpar"; `SocialView.jsx`, `social.css`):
  the list (the search with At the table, Requests, Playing now with the breaks timeline, Friends by their next event,
  Groups) in the main pane, and in App's `.dk-pane-side` (`dkSideSocial`) the selected friend (the first playing, else
  the first, is always selected): what they are playing (the room's band, four figures), In common, their Upcoming as My
  Schedule's lines (`ScheduleLine`'s `tag`: "You too"), the actions; two columns from 7 detail columns. A group's chat
  takes that pane until closed. On the phone a friend opens inside their card with the same blocks, and a group takes the tab.
  Bankroll splits per section (Bankroll design 83-85, 2026-11-11): Overview (its tables), MTT and Cash (the selected
  result or session and the totals) and the Import review (Import and the check) claim App's `.dk-pane-side` through
  `hooks/useBankrollSide.js` (`useBankrollSide` / `SidePortal`); with no claim the tab is one pane. On desktop the
  ten Bankroll sections are rows in the rail (86, `DesktopRail` `RailSections`) and the section strip is hidden,
  so a script opens a section by `.dk-rail-subitem` there.
  **My Schedule in the 64g pane** (`.dk-mine-block.is-two-col`, `.sched-days`): two 30g columns only when a day holds
  two cards or more, the days sharing the row in date order and a day of two cards or more taking the row, its cards
  side by side; with none, the block narrows to one 35g column, its header with it (owner, 2026-11-17: "If there isn't
  enough for a second column in My Schedule, we should just narrow it to one"). Swiss keeps its own date column.
  **My Schedule as Cards or Lines** (owner, 2026-12-01: "add the option to show my schedule as lines like in the bankroll
  sessions"; `components/ScheduleLines.jsx`, `schedule-lines.css`, `localStorage.myScheduleView`): a switch in the header
  (the phone: the row's left; the desktop: a 3r row under the title), and in Lines each event under its date pill is
  Bankroll's 4r line (time 5g | the room's bar | event, room muted | buy-in). A tapped line opens as its card on the phone
  (`openLineId`; the card's `onClose` makes it a line again) and selects on the desktop; Lines are one 35g column there.
  **Bankroll's lists keep their head** (owner, 2026-11-19: "nothing should be visible or pressable that scrolls past
  that point"): on MTT, Cash and All, desktop and phone, the band, the section strip (phone), Log Result / Start session
  and the list bar are `position: sticky` where they sit, each gap a `--bg` `::after` strip that takes a tap, then the
  Lines header, and the month breaks stick at `--tr-break-top` under all of it (`tracking-cards.css`, the offsets in r
  beside each rule). A piece added to that head moves every offset under it.
  **The + on every tab** (owner, 2026-11-27: "Let's add this button to every screen and include New Hand as an option";
  `components/BankrollFab.jsx`, `utils/bankroll-fab.js`, `bankroll-fab.css`): App mounts the round + for every signed-in
  account whatever the tab (`tab`, `holdable` only on Bankroll), its menu the Log menu's choices then **New hand** (Hands'
  saved list, the New Hand picker at its top: `newHandAsk`). Phone: 2r above the nav, the cash bar or the Hands tools
  row; desktop: the main pane's foot-right, except Bankroll's, which keeps its "+ Add" in the band. Never over the
  replay over the whole window or sideways, a hand's entry, a trainer's footer, or any Hands screen but the list.
  A selected list card keeps its outline in the standard themes (the brand ring was dropped 2026-10-20; only Swiss,
  which still draws it, removes the card's own ring under it).
  Everything narrower, and
  every phone, is the phone layout, pixel-identical. Design and per-tab plan: `docs/desktop-layout.md`.
- **Backend**: `server.js` — Express 5 + sql.js (SQLite loaded to memory, saved on write).
  `JWT_SECRET` env required. `DB_PATH` env overrides the default `poker-tournaments.db`.
  Responses are gzip/br-compressed (`compression`), except `text/event-stream` — SSE
  must stay uncompressed or events sit in the zlib buffer. `trust proxy` is 1 hop on
  Render (`RENDER` env) and off elsewhere; `TRUST_PROXY` overrides, and the first
  credential request after boot logs `[auth-limit] proxy chain …` with the suggested
  value. Login/register/forgot/reset are limited by `lib/auth-limiter.js` (10 per
  15 min, sliding, per IP and per account). `npm run test:auth-limit` boots
  `server.js` on a scratch port with a stubbed `./solver` — the pattern for any
  server test in a worktree.
  **Sessions and privacy** (owner, 2026-11-10; `npm run test:privacy`): every account JWT carries `tv`,
  the account's `users.token_version`; a password reset bumps it, so every session signed before is
  refused (`signSession`/`sessionRefusal`; a token with no `tv` reads as 0). `POST /api/logout` drops the
  `fg_session` cookie. A guest is always id 0, so the server keeps no guest schedule: writes are refused
  and `GET /api/my-schedule` is empty; a guest's picks stay on the device (`App.jsx` `guestPicks`). What
  anyone but the player sees of a schedule (share link, a friend, a group) goes through
  `scheduleForOthers`: no private plan, no Didn't play marker, no Personal day's note.
  The one write a guest (or a signed-out viewer) makes is a hand's short link (owner, 2026-11-28: "Let guests get short
  links too"; their Copy link was the whole hand in a `#h/` URL, 470 characters for a nine-handed hand): `POST
  /api/hand-links` with no sharer (`uploaded_by` NULL, so no guest retitles another's link or sees a question link
  uncovered), fragment-safe characters only, a plain preview title or "Poker hand", 30 an IP every 10 minutes; an account
  is not limited. `npm run test:hand-links` (ports 4790-4799).
- **Solver**: NOT in this repo (carved out 2026-08-09). `./solver` here is a **gitignored
  junction** → `D:\projects\futuregame-solver\solver` (server.js requires into it at
  boot for the trainer features). On Render, `build.js` clones the private
  `futuregame-solver` repo via `SOLVER_REPO_TOKEN`.
- **Mac app**: the same `ios/App` project builds a native macOS app via **Mac Catalyst**
  (enabled 2026-09-14, `docs/mac-catalyst.md`). Capacitor's Swift package ships no
  Catalyst slice, so the project overrides it with the local package
  `ios/App/capacitor-swift-pm/` whose xcframeworks are gitignored and produced by
  `scripts/build-capacitor-xcframeworks.sh` — **every** app build, iOS included, fails
  with "no such package" until that script has run once (the ship script calls it).
- **Build**: `node build.js` = vite build + solver fetch (token) or junction fallback.
  Note: `spawnSync('npm')` fails on native Windows — run `npm install` / `npm run build`
  inside `vite-app/` directly when building locally.
- **Deploy**: push to `master` → Render auto-deploys **futurega.me** (fail-loud build).
- **Hand-history I/O**: saved hands export as PokerStars-format text (PT4 / Hold'em Manager) from
  the replay's Share sheet and Hands → Export for PokerTracker — writer in
  `vite-app/src/utils/hand-history/` (pure, Node-testable), import framework in `lib/hh-import/`
  (a PokerStars-format parser; `wsop-replay` waits for a sample). PT4 analyses Hold'em and four-card
  Omaha only (not stud, draw or 5/6-card Omaha) and files them as PokerStars hands; only a hand the
  user saved or entered exports, never one that arrived by a share link. It is a second reader of the
  text quick add's fast path (`lib/quick-add/hh.js`) already reads; why they stay two, and the test
  that holds them together, are in the doc (§8). `npm run test:hh-io`; design, grammar sources and the
  owner's PT4 check: `docs/hand-history-io.md`.
- **The replayer drill** (owner, 2026-11-03: "play through a hand like in the drill trainer, just using the
  replayer platform"; `components/ReplayerDrill.jsx`, `utils/replayer-drill.js`, `lib/drill-study.js`): Hands →
  **Play a hand** (app admins; the solver routes are admin-only). The Trainer's deal/step routes play the hand on
  the replayer's own table (`HandReplayerReplayView`'s `drill` prop: the hand grows with each answer, plays to its
  edge, and the action bar takes the transport's place until it is over), graded when it ends, saved to the Trainer's
  history and scoreboard. **Discards are marked by tapping the cards on the felt** (owner, 2026-11-04; `drill.discard`,
  `CardRow`'s `onCardTap`, class `card-tap`): a marked card lifts and dims as a real throw does; the bar holds only Stand
  pat / Draw N. **A draw is graded by both tools, each labelled** (owner): the drill grader (its source named;
  a caveat when its floor at 0 hid a discard that beat all its options) and the study tool over every discard (`POST
  /api/solver/trainer/:game/study-draw`), which says **Not rankable** inside the band it cannot separate, with no figure.
  That route replays the seed's REAL deal, checks it reaches the hero's real cards, and prices on the **public history**
  including the opponent's forced stand pats, which the engine does not record; on that line the table does not depend on
  the opponent's cards at all. A single-seed gap between two histories is noise, not a finding: the same history under
  another seed moves its worst row 4 to 6 chips. `npm run test:replayer-drill` holds both on real hands (needs
  `./solver`). Guards' views `replayer-drill-*` (canned answers, `scripts/drill-states.mjs`);
  `scripts/drive-replayer-drill.mjs` plays whole hands in a browser against a real solver and checks the table's chips
  against the server's. a5td and stud8 answer 503 where their blueprints are gitignored, here and on Render.
- **Every game the replayer offers has to work** (owner, 2026-11-05, opening Hands to everyone): `npm run check:replayer-games`
  (`scripts/check-replayer-games.mjs`, a scratch server: `--seats`, `--width`, `--only`) drives each picker row through the real
  screens: enter a hand built to tell that game's rules apart, step the replay, check the winner and every chip, reopen it, open
  its share link signed out; then every `test/hh-io/fixtures` hand through the replay, chips to the end (`--only fixtures`). Forced bets
  are capped at the stack, blind before ante, as in the export (`capPost`). A named game with no rules of its own goes in `UNBUILT_GAMES` (`utils/variant-catalog.js`), out of
  the picker, because it would be scored as a plainer game: the Bomb Pot row is there (2026-11-10, entry audit 25: it dealt blinds and a preflop round; double-board PLO stays, through the Double board switch). **The fourteen built 2026-11-05** (Pineapple, Courchevel, Stud Hi/Lo Regular, Razzdugi, Razzdeucy, Archie 66 and 99, Ari, the Dramahas, Dramadugi, Omajack):
  rules, sources and the owner's open defaults in `docs/replayer-hidden-games.md`; every Dramaha row has a Limit row beside it, and in a game of two different hands the odd chip goes to the half using the most of the player's own cards (owner, `oddChipToLo`). A new game type goes in `HAND_CONFIG`, `GAME_EVAL`, the
  variant strips, `GAME_CODES` and, for a draw game, the category lists. Hands is one tab for every account; Study, the Scanner and
  typing or saying a hand stay with admins.
- **The New Hand picker is three wheels** (owner, 2026-11-22: "Let's build the wheels picker"; `components/VariantWheels.jsx`,
  `utils/variant-wheels.js`, styles in `variant-picker.css`; the approved prototype is `docs/prototypes/variant-wheels.html`): a
  structure wheel (No Limit, Pot Limit, Limit), a game wheel of families (Hold'em, Omaha, Stud, Razz, 2-7, A-5, Badugi, 5-Card …
  OFC, then Custom when the account has custom games; a draw family is named by its hand, owner 2026-11-27: "just say A-5 and
  2-7") and a family's variants on a third wheel that › opens to the right, each row only what tells it from its family (owner,
  2026-11-22: "Let's try not to repeat here"; `VARIANT_LABEL`): Stud's read Hi, 8/b, Hi/Lo Regular; 2-7's Triple Draw, Double Draw,
  Single Draw; 5-Card's Single Draw, Double Draw; the label only, the row and its game type unchanged. **The double draws**
  (owner, 2026-11-27: "add Pot Limit 2-7 Double Draw and Pot Limit Double Draw Hi"): `PL 2-7 DD` and `PL DD Hi`, category
  `draw_double` (Pre-Draw, First Draw, Second Draw) in the replayer, the share links (codes `2D`, `HD`) and quick add's copy;
  played end to end by `check:replayer-games`. Not exported (PokerStars has no such game, as for the games built 2026-11-05), and
  quick add's parser is not told of them. **Limit 5-Card Draw and Pot Limit Badugi** (owner, 2026-11-27, "add … too") the same
  way: `L 5CD Hi` (a small bet before the draw, a big bet after: `flSmallStreets: [0]`) and `PL Badugi` (aces low, four cards,
  as Badugi everywhere it is named), codes `L5` and `PB`. Two recent games with one abbreviation say their structure on the chips ("NL 5CD",
  "PL 5CD"). **Action Razz** (owner, 2026-11-28: "J, Q, K anywhere in seven; plain low wins if none"): Razz with Action on (the
  switch under the wheels, below), code `AZ`, Razz's bring-in and order of play. A hand with no jack, queen or king in its seven scores past every
  hand with one (`bestLowFor`, `ACTION_PAST` in poker-engine.js; every reader of a low goes through it), so each pot layer goes to
  its lowest qualifier, or its plain low where nobody in it qualifies; the name says ", no face card". `action-razz.test.mjs`. Over them, the last three
  games picked (else NLH, PLO, 2-7 TD) and Search, which opens the palette (`VariantPicker.jsx` `Palette`: slang, the mixes, a game's
  rules; ⌘K and / still open it). The wheels are a second view of `buildCatalog`: every position not struck through is a catalog
  row and every row is one position (Action Razz: Razz's, with its switch on), and a pick goes through `pickVariant`, so the game type is the palette's. Turning a game puts
  the structure on its usual one, and any structure the game has a game type for can be turned to, NL Stud and NL Razz included
  (owner, 2026-11-22: "Default to the standard limit for each game but allow users to change it"; no line under the wheels).
  **Any structure for any game** (owner, 2026-12-04: "We should not be disallowing limits on games. We should default to the
  typical betting structure for the game as we do, but we should be able to enter any"; `utils/betting-structure.js`): the
  47 pairs that were struck through (No Limit Badugi, PL Short Deck, NL 2-7 TD, the double draws at No Limit and Limit…) are
  rare catalog rows (`anyStructure`) at the game type the map names, else the game's usual one, and the hand carries the
  structure picked (`hand.betting`: 'nl' | 'pl' | 'fl', set in startNewHand where the type bets otherwise). Every reader of
  how a hand is bet goes through `cfgOfHand` / `bettingConfig` (the entry's legal bets and raises, the blinds' defaults, the
  stakes and titles, SPR); limit at a game with no limit rules bets small on the first half of its rounds with four
  raises. The name says the structure ("NL 2-7 TD", `nameWithBetting`), a share link carries it (`*B` n | p | l; an older
  decoder plays the usual structure), and the PokerStars export refuses it (`unsupported-game`). Only OFC, with no
  betting, keeps one structure. `variant-wheels.test.mjs` and `betting-structure.test.mjs` (in `npm test`) hold it: every
  position open, every row dealt at its own structure, and no catalog game outside the families in `WHEEL_GAMES`;
  `check:replayer-games` plays the new rows end to end (it judges a hand's structure by its saved `betting`, and reopens
  a saved hand by its exact title, since "Short Deck | …" is inside "L Short Deck | …"). Scripts that pick a game open the palette with `.vw-search` (the launcher, `.vp-launcher`, is gone). Guards:
  `hands-wheels-*` (controls), `hands-wheels` (clipping).
  **The switches under the wheels** (owner, 2026-11-28: "Instead of having action on the wheels and super in the setup screen,
  let's just have a toggle for each that fades in when those games are selected"; `SwitchRow` in VariantWheels.jsx, `.vw-opt`):
  Action under Razz (`SWITCH_GAMES` in variant-wheels.js: on picks the Action Razz row, which stands at Razz's position; the
  palette and the quick picks still find it by name) and Super under any stud game (`superStud` in HandReplayerView, which
  Create makes `hand.superStud`; the button reads "Create Super Stud Hi Hand"; leaving the stud games turns it off). Hidden, a
  row (its name 1g left of the switch on the right edge, no note: owner, "No explanations needed", "move Action and super next
  to their toggles") is folded to no height and faded out; picked, it
  opens to its 4r and fades in (`grid-template-rows` 0fr to 1fr), so
  Create moves down with it. Guards: `hands-wheels-switches` (controls), "hands wheels, switches on" (clipping).
- **Super Stud** (owner, 2026-11-28: "discard is after 3rd street betting, before 4th is dealt, applies to any stud game";
  `utils/super-stud.js`, `super-stud.test.mjs` in `npm test`): a switch under the wheels when a stud game is picked
  (above), not a wheel row and not in the hand's setup. The published deal (BARGE, the Asian Poker Tour): four down and the door on 3rd street, then
  two down cards thrown by everyone still in before 4th (`SUPER_THROW`, the one constant if the owner plays it otherwise).
  `hand.superStud`; 3rd street's `cards.hero` stays two down and the door, as in every stud hand, so scoring, the felt's
  awards and the readers of a stud hand are unchanged, and the hero's throw is `cards.heroThrown` beside it (an opponent's
  is never seen). The entry asks the five on 3rd Street ("Four down, one up", typed into `cards.heroSuper`) and the throw on
  its own screen after 3rd street's betting ("Super: the discard", `super_throw`; owner, 2026-11-29: "Don't pre-dim
  discards, let the user choose them. Also say "discard" instead of "throw"": no card marked until chosen there,
  `superThrowChosen`, its Continue writing `cards.heroThrowPicked`). The felt holds four down and the door
  through 3rd street (`superThirdOnFelt`, CardRow's `studDown`), dims the two thrown as its betting closes and fades them
  as 4th is dealt (`cardsAway`, as a draw's throw); the hero's throw joins Dead cards from 4th. Links: `*S` and a `q` token
  on 3rd street, which an older decoder drops. The pill and the title say "Super Stud Hi". Not exported (PokerStars has
  none): `unsupported-game`, so a Super hand's saved row has no net. `check:replayer-games` plays Super Stud Hi and Super
  Razz, each throwing the cards that would have won; guard views `hands-wheels-switches` and `hands-entry-super` (controls).
- **The entry's name fields suggest names** (owner, 2026-11-23: "an autopopulate function for the name fields in the hand
  replayer entry screen"; `utils/player-names.js`, `player-names.test.mjs` in `npm test`): a focused name field offers, as
  chips under it, up to four players from the account's saved hands (`nameBook` over the list `/api/replayer/hands`
  already sends), nobody already seated; typed letters narrow them (the whole name, a word, the initials, anywhere;
  accents ignored). A hand's players are stored in seat order, so the seat beside a named one leads with whoever sat
  there beside that player in their newest hand (`predictSeat`), and **Fill the rest** names every unnamed seat in that
  hand's order, offered only where the table as entered agrees with it and never on the hero's seat (`restOfTable`).
  A pick moves focus to the next unnamed seat; a made-up name (Opp 2) is selected on focus so typing replaces it; ↑/↓
  and Enter pick from the keyboard; the chips scroll clear of the keyboard and the step's footer (`visualViewport`).
  **The pro list** (owner, 2026-11-23: "Pro list only", over a live event's field or the Hendon Mob): once two letters
  are typed, the chips also offer known players after your own, by the whole name or a word of it, most results first.
  `vite-app/src/data/pro-names.json` is built by `node scripts/build-pro-names.mjs` from Wikipedia's results pages
  (every WSOP year and final table, WSOP Europe / Asia Pacific, WPT and EPT seasons, the Hall of Fame, the high
  rollers), its own chunk loaded the first time a name field is focused. Names over the field's 20 characters are
  shortened "A. Vuilleumier". Wikipedia limits anonymous clients: the script asks 20 pages a request and honours
  Retry-After (one page a request was refused with 429 after a few dozen); `--cache <dir>` keeps the pages to re-run
  the extraction offline, `--dry` prints each page's count.
- **The replayer is held to an outside engine** (owner, 2026-11-10: "This is something we can get perfect";
  `test/replayer-oracle/`, its README): PokerKit plays random hands of twenty games (heads-up to ten-handed, cash to the
  cent and tournament, straddles, short stacks), `generate.py` settles each to the TDA rules the app follows, and every
  reader of a saved hand must leave every seat on that stack: the export (`check-export.mjs`) and a share link
  (`check-shorthand.mjs`), both in `npm run test:replayer-oracle` on the committed 1,200-hand `corpus.jsonl`, and the
  felt in WebKit (`npm run check:replayer-oracle`, ports 4840-4849; `--build <folder>` serves another build folder
  through `test/helpers/public-dir-preload.js`, for a check while something else reads `public-vite`). PokerKit is not a
  dependency: it lives in a throwaway venv, only to make more hands. What it pinned down: cash pots settle in exact cents
  (`chipRound`; the felt still shows whole dollars, owner: "No cents"), and a stud tie's odd chip goes to the high card by
  suit (`studOddChipKey`, TDA 2015). Each place PokerKit itself settles differently is a `pk-` tag, explained in the README.
  **The entry screens are held to it too** (`npm run check:replayer-entry-oracle`, ports 4860-4869; `docs/entry-audit/`):
  corpus hands typed in key by key, each screen's offer checked against PokerKit's. What it fixed: the pot-limit pot counts a
  big-blind ante; a raise is offered only where one is legal (someone could call more, the stack covers more than the call,
  and the betting was reopened: a full raise, or shorts adding up to one, TDA rule 43; half a bet in limit); the smallest raise
  is the last FULL raise; a typed amount out of range is refused with the range, never cut; a folded hero is never scored.
  Amounts in the entry go through `parseAmount`/`AmountField` (cents in cash, whole chips in a tournament, "1,500", "25k").
- **Play-money tables** at **play.futurega.me** (owner, 2026-11-22: "deploy to play.futurega.me, no effect on the mobile
  app"; design, the owner's eleven answers and the deploy runbook: `docs/play-money-platform.md` §11-12). Free chips only,
  never bought, cashed out, transferred or shown to others. **Every registered account plays, hosts and invites** (owner,
  2026-11-26: "Every account, full access"; a guest does not; a host keeps 5 open tables at most, `HOST_MAX`); `TABLES=1`
  is the switch. `TABLES_PLAYERS` (2026-11-24) is read no more.
  **Eight at once** (owner, 2026-11-26: "we want 8 players to be able to play at once"): a table made since then deals
  nothing until its host presses Start the game (anyone seated may, while the host is not), or every seat is taken
  (`Table.startGame`, `startGate`, `POST /tables/:id/start`), so everyone seated by then is dealt the first hand; before,
  the first two to sit started heads-up and the rest waited for the big blind. A table journaled before has started. The
  tab's title says "Your turn" (a phone that can buzzes once) while it is the player's turn.
  **"Your turn" pushes** (2026-11-26; `lib/play-push.js`, `vite-app/public/play-sw.js`, `utils/play-push.js`): the lobby's
  Turn alerts panel ("Tell me when it is my turn") subscribes the browser for the account, from the play origin only
  (`play_push_subs`, its own table, never the app's `push_subscriptions`; re-keyed to whoever opts in on that browser
  last; off on Turn off, sign-out, refused notifications, or a 404/410 from the push service). The worker is registered
  only then, never at load: Playwright's Windows WebKit hangs the whole page when one registers. The tables service
  reports a turn only when none of the player's streams at that table is on a visible page (each stream opens with
  `&sid=&visible=`, and the page beacons `POST /tables/:id/presence` when it is hidden or shown; `service.mjs`
  `present`); `internal/turn` pushes "<table name> / Your turn" once a hand (`play_push_log`), TTL the decision clock
  plus the bank plus 15 s, one Topic a table, and a tap opens `play.futurega.me/table/<id>` (or the page already open,
  by `postMessage`). Delivery: on where RENDER is set, `PLAY_DELIVERY=1|0` overrides, every boot logs
  `[tables] your-turn push is ON|OFF`. An iPhone gets web push only from the Home Screen, so the play page has its own
  manifest (`play-manifest.json`, "futurega.me play"; the panel tells a Safari tab to Add to Home Screen). `/play-sw.js`
  and `/play-manifest.json` are served on the play host only. Tests: `test:tables` (web-push stubbed by
  `test/stub-delivery-preload.js` with `DELIVERY_STUB_DETAIL=1`), `play-push.test.mjs` in `npm test`, the guards'
  `tables-push` and `tables-push-on` views.
  **A seat taken between hands** is never shown the hand just played from that seat (2026-11-26, found by
  `test:tables-eight`): `Table.viewFor` finds the viewer in the last hand by user (`state.ids`), not by the seat they sit
  in now, which showed a newcomer the previous player's hand, unshown cards included.
  **Sit and go** (owner, 2026-11-26: "Buy in, top 3 paid"; `lib/tables/sng.mjs`, `cfg.format 'sng'`): the host sets level
  1's blinds, the buy-in (balance chips), the chips each and the minutes a level; a seat is entered for the buy-in (left
  before the start, it comes back: `refund`). Started, nobody joins or rebuys, the blinds climb `LADDER` (×1.5, ×2, ×3…)
  at the next hand after each level's minutes, a seat sitting out is dealt and blinded, a player with no chips is out
  (status `out`, cleared at the next deal), placed by the stack they began that hand with (level: a tie sharing the
  places' prizes), and paid as the place is decided (`prize`). Seven or more entrants pay 50/30/20, five or six 65/35,
  four or fewer the winner. A host closing one under way chops what is left of the pool by chips. Won, it stays 30
  minutes to be looked at, then closes; the scheduler keeps its places (`sng-result`, `play_tables.status 'finished'`,
  `config.results`, in its players' list for a day).
  **Its own site, never the app.** `vite-app/play.html` (generated from index.html by `scripts/make-play-html.mjs`,
  gitignored, like live.html) loads `src/play-main.jsx` → `components/PlayApp.jsx`: a sign-in by email and password
  (its own origin, so its own `localStorage` token), then `TablesView`. `server.js` answers every page on a host in
  `PLAY_HOSTS` (default `play.futurega.me`; a test names its own) with `play.html`, the API as usual, and never serves
  `play.html` on futurega.me. The app (`main.jsx`, `App.jsx`) imports none of it: no Tables tab, no settings row, and the
  "your turn" push is play.futurega.me's own (above), never the app's or the phone app's. An invite is
  `play.futurega.me/join/<token>` (`PLAY_URL`).
  **The app's entry and quick add are untouched until after launch** (owner's pick, 2026-11-22): they keep their own
  copies of the rules. Moving them onto `poker-rules/` (decision 11, with the fixes it brought: the owner's `deckRanOut`
  rule for a thrown card, quick add questioning 56 legal corpus hands over a rounding slip, the shared PokerKit model) is
  on branch `play-money-rules-move`, to merge after 5 Jan 2027. What the tables need from shared code is gated on the
  hand being a table's (`hand.table`, set by `live-hand.js`): a `MUCK` hand gives up its claim (TDA) in the export and
  the felt's pot awards, and a hero's folded draw hand is out of the export's no-card-twice check. Every other hand
  settles exactly as before.
  **The rules**: `vite-app/src/utils/poker-rules/betting.js` (ported from the entry), held to PokerKit in plain Node by
  `test/replayer-oracle/check-rules.mjs` (its model is `test/replayer-oracle/model.mjs`); `forced.js` the straddles,
  bring-in, best board, open pair, seat order. `live-hand.js` deals from a deck it is given and settles with the
  export's arithmetic (`settle.js`); `viewFor`/`savedHandFor` never carry a card the seat has not seen. Twenty games:
  board, Stud Hi / Stud 8 / Razz, 2-7 TD, PL 2-7 TD, Badugi, NL 2-7 SD, PL 5CD Hi (a draw after each betting round,
  the muck reshuffled under a short stub, never the drawer's own throw). `check-live.mjs` deals the corpus through it.
  **Posting to come in at once** (owner, 2026-11-22): a seat waiting for the big blind may post one (`Table.postIn`,
  `POST /tables/:id/post { on }`, the bar's Post now / Wait) and is dealt the next hand that does not make it the small
  blind. The post is `players[i].post`, a LIVE big blind from its own seat: its bet on the first street, nobody's turn
  moves, and with no raise it has the option (`betting.js postOf`). It is written as PokerStars writes a new player's
  ("posts big blind", after the blinds; `prepare.js`), drawn on the felt as a wager at the opening (`postIn` in
  HandReplayerView), and carried in a share link (`*P<seat>@<amount>` in the blind field, with `T` for a table's hand).
  PokerKit has no such hands: `live-hand.test.mjs` plays 120+ random NLH, PLO and LHE hands with posts and holds each to
  the same hand without them (the post paid as a call), every other seat offered the same; `npm run check:tables-felt`
  deals table hands (posts, mucked showdowns) through the felt oracle, opened from Hands and from a share link.
  **The service**: `tables/server.mjs` (`lib/tables/`: dealer with crypto.randomInt, runtime, SSE per viewer, a journal
  and an outbox in the gitignored `tables-data/`; PORT default 3101, never 3001), its own Render service; the
  scheduler's half is `lib/play-tables.js` (`TABLES=1` + `TABLES_URL` + `TABLES_SECRET`; the chip balance, invites,
  blocks both ways, 2-minute seat tickets, every hand saved to each player's Hands). A seat taken mid-game waits for the
  big blind (`Table.lineUp`). Chat: the runtime keeps it, the host mutes, a report is a `reports` row of kind
  `'table-message'` whose text the scheduler reads from the service; Admin's Remove reaches the service through
  `play_chat_reports`. On SIGTERM the service drains (no new hand, up to `TABLES_DRAIN_MS`).
  Tests: `npm run test:tables` (ports 4940-4949; with `test/tables-runtime.test.mjs`, a fake clock), `npm run
  check:tables` (two WebKit pages on the play page through an NLH, a Stud Hi and a 2-7 TD hand, ports 4950-4959),
  `npm run check:tables-felt` (ports 4840-4849); the guards' `tables-*` views stage the play page from the build
  (`scripts/tables-states.mjs`, which fails a view whose bar reaches past the screen: landscape has one 7.25r row for it, so
  the table's bar never wraps, and a bet row is 53g; until 2026-11-24 it was cut off in every desktop window; the `start`
  and `sng-*` views since 2026-11-26). All need the built app. **Eight at once**: `npm run test:tables-eight` (ports
  4970-4979; eight ordinary accounts over the real routes and streams, random legal play on the service's own deals for
  120 hands, then a sit and go to a winner; every event held for privacy and agreement, the chips in every hand, the
  balances and their journals at the end, every hand saved to everyone dealt in; `--game PLO`, `--hands N`, `--verbose`)
  and `npm run check:tables-eight` (eight WebKit browsers, one each, phones and desktops, at one table: nothing face up
  that is not the player's own or the board's, the bar on the screen, a latecomer dealt in on the big blind).
- **The Table Scanner reads seating lists** (owner, 2026-12-09: "expand the table scanner to be able to parse lists like
  this", of "354-1  George Antonakos  -  88,000"; `lib/scan-table.js`, `POST /api/scan-table`, `components/TableScanner.jsx`):
  two readings of a screenshot, picked in the browser by its colours. A LIST (format `list`; `pokerstars` from an older
  client): PokerStars Live's columns or plain lines as a redraw is posted ("T12 S5 Name 30k", "Table 12, Seat 5: Name"),
  each player's seat as "table-seat", a hero only where one row stands out; one table is titled "Table 354", several
  open the table picker. WSOP Live's felt (`wsop`): its prompt answers `{"notTable": true}` for a list (one on a green
  message bubble), and the server reads it again as a list. The answer says `kind` (`list` | `table`). Haiku 4.5
  (`VISION_MODEL_FAST`), 20 scans an hour an account. `npm run test:scan-table` (the readings; no model).
  **On every account's Home** (owner, same day: "Make it on by default for all current and new users"): the Edit home
  section is `table-scanner`, on by default, last in the NOW pane. It was `scanner`, off by default, and a saved layout
  writes every switch out, so the id changed to reach saved homes; `normalise` drops the old id (`RETIRED` in
  utils/home-layout.js). Also the Playing card's Scan button and, for admins, Hands > Scanner.
- **Hands > Study** (owner, 2026-11-04: one training experience; `components/StudyHub.jsx`, `StudyHead.jsx`, `study-hub.css`):
  the Hands row is Replayer, Study, Scanner, and Study is one list of the solver tools: Practice (Play a hand, Hand trainer,
  Quick spots, Three-way Razz), Look up (Price a draw, Pre-draw ranges; Watch the solver and Solve a spot are hidden for now, owner
  2026-11-28/29, `HIDDEN_TOOLS`, the tools unchanged). Each opens under the same header and
  game pills, in player-facing wording (no blueprint, CFR, oracle or infoset on screen; a player's figures sit behind a
  disclosure). `GET /api/solver/availability` says which blueprints are on disk, by file alone, and Study hides the rest:
  a5td, stud8 and razz3 here and on Render.
- **Study this draw** (the replayer's button, app admins; fixed 2026-11-04; `utils/draw-study-spot.js`, `replayRealHand` in
  `lib/drill-study.js`): a saved hand's draw on the Draw Study page, priced on the cards really held. The spot is the hero's
  draw at the end of the street on screen, sent as the STARTING hand, both seats' tokens with their seats, and the hero's
  real replacements (`drawn` on `POST /api/solver/draw-study` and `/exact`), which the server places in a built deck. The
  opponent goes as counts, never cards, with a sampled stand-in who can take them. It refuses, saying why, rather than
  price other cards: unrecorded draws, more than two players with chips in, and **a hero who broke a made hand** (td27: any
  8-low or better), which the engine can only stand pat. At a made hand's own draw it prices breaking it, and only the pat
  can be taken. Tests in `npm run test:replayer-drill`.
- **Pre-draw ranges** (Study > Look up, app admins; added 2026-11-06; `components/RangesView.jsx`,
  `GET /api/solver/ranges/:gameId`): the four 6-max 2-7 triple draw pre-draw ranges — opening, over a limp,
  facing an open, facing a 3-bet — as the positional ladder and as the concrete holdings the solve can tell
  apart, with the 90/50/10 thresholds drawn where the rows cross them and a search box over the holdings.
  td27 only; any other game is a 404, deliberately not an empty 200.
  🎯 **THE DESIGN DECISION WORTH KEEPING: the route serves FILES, and nothing in this repo types those
  numbers.** They are written by the solver's own tools — `solver/multiway/entry-hand-table.js` for the 250
  hand rows and `solver/multiway/range-doc-gate.js` for the 36 ladder/limped/3-bet/4-bet/group figures — and
  the second of those **only writes at all on a PASS**, because it is the gate that holds
  `docs/LJ-OPENING-RANGE.md` to an independent re-derivation from the MCCFR snapshots. A drifted, unresolved,
  null-arm, inject-arm or basis-diff run emits nothing. So the screen, the research document and the
  snapshots cannot silently disagree — which is the exact drift that let a stud8 sidecar steer six weeks of
  priorities. The route re-checks `verified.drifted` on read and 503s, since that is the last place a
  hand-edited file would surface.
  ⚠ A re-solve was deliberately NOT built: this is a lookup whose answer is fixed at the rung the document
  declares, and re-deriving it would mean a pass over six ~95 MB snapshots to answer it.
  ⚠ `RANGES_DIR` overrides the directory. It exists because the refusal branches have to be demonstrated by
  a test, and the only other way is to perturb the shipped data file — which is exactly what the first
  version of the test did, and it corrupted that file when a `| head` closed the pipe and killed node before
  its restore ran. Tests in `npm run test:solver-ranges` (17 assertions: the 401, the 403 from the
  `/api/solver` admin gate, the 404, a payload-equals-the-file IDENTITY arm, both 503 refusals fired on
  fixtures, a can-it-still-pass control on an unperturbed fixture, and a sha check that the shipped files
  were never written).

## Runs 24/7 on this box (don't duplicate)
pm2 app **futuregame-scheduler** serves this checkout on **port 3001**, restarting
nightly at 05:00 (hygiene only now — the MTT feed re-ingests hourly in-process).
`pm2 logs futuregame-scheduler`. Sundays at 18:00 Task Scheduler `futuregame-weekly-graphics` runs `scripts/weekly-graphics.cmd`
(`npm run graphics:weekly`): the "This week near you" Instagram carousels + Stories for the coming
week, per region, into the gitignored `weekly-graphics/<monday>/<region>/`, logging to
`weekly-graphics/run.log`. It reads the schedule from the pm2 server on 3001. Reboot persistence via Task Scheduler
`futuregame-pm2-resurrect` (and `futuregame-tmux-resurrect` for the tmux
sessions — see "Working from the Mac" below). Don't start a second server on 3001 — test on a scratch
port with a `DB_PATH` copy. Env lives in the gitignored `ecosystem.config.cjs`
(`JWT_SECRET`, `SYNC_TOKEN`, `TESTFLIGHT_WATCHDOG`); after editing it, `pm2 restart ecosystem.config.cjs
--update-env && pm2 save`.

## Data flows
- **MTT feed (in)**: `mtt-series-watcher` emits seed JSONs to `./mtt-feed/` hourly (:15);
  `ingestMttFeed()` UPSERTs by (venue, event_number) at boot + hourly (:20), assigning
  feed rows a deterministic `stable_id` (`MTT-<venue>-<event_number>`). After each ingest,
  `pushMttFeedToProd()` mirrors the feed rows to futurega.me via
  `POST /api/tournaments/feed-sync/:token` — gated by a shared `SYNC_TOKEN` env (set on
  Render + in the local pm2 config; both sides self-disable without it). The push also
  carries `feedVenues` so prod prunes series that left the window (see Hazards). The
  nightly 05:00 restart is no longer the ingest trigger, just hygiene.
- **Rooms' dailies** (owner, 2026-12-01: "we need to add dailies and other non-series events to the schedule since so many
  low-stakes players use atlas for this"; picks: rooms near players, mixed into the list behind a switch): the MTT watcher
  emits PokerAtlas's non-series tournaments (its 7d94144) as ordinary mtt-feed rows, one manifest venue per room,
  `"<Room> Dailies"`, with `category: 'daily'`, `property` the room, notes "Daily", from 12 hours ago to 7 days ahead,
  de-duplicated against series rows and each other there. Here `isDaily` (utils.js) reads the category: the card says
  "Daily" where a flight says "Flight C"; dailies ride on the sheet's side events button, named **Side/Daily** (owner,
  2026-12-01: "Let's roll dailies into the side events button"; it replaced a Series | Dailies | All switch the same day):
  off hides both (`hideSideEvents`), its chip "No side or daily"; and a Dailies venue is never a new series
  (`lib/room-follows.js` venuesNow, `NewNearYouCard`). The watcher crawls every PokerAtlas room within range of players'
  places (owner's pick), which it reads from `GET /api/feed/player-places` (`lib/player-places.js`; `SYNC_TOKEN` as a Bearer
  header, never the URL; else 404): the Schedule places of accounts active in 30 days (`user_days`), points rounded to 0.1
  degrees with the widest radius given (5-300 mi, none 100), regions as a point, states or a box, no ids or labels.
  `npm run test:player-places` (ports 5010-5019).
- **Every feed name says its game once, as its short name** (owner, 2026-11-29: "Need to work harder on normalizing
  event names more consistently, this is redundant"; `lib/game-names.js` `canonicalEventName`, `npm run
  test:game-names`): "O8 Omaha 8 or Better Championship" is "O8 Championship", "No Limit Hold'em Bounty" "NLH Bounty",
  "7-Card Stud Stud 8" "Stud8". Applied where every feed row enters this app: `ingestFeed` (both feeds, so the push to
  production carries it) and the feed-sync receiver; `nameSig` (listed twice, bridge twins) reads names through it too.
  The watcher's normalizer put the short name in front but took out only NLH and PLO in words, and most of its sources
  and the online watcher never pass through it. It changes only how the games are written (no reordering; a list of
  games keeps every game; Super, Swap and Showtime Hold'em keep their names) and is idempotent: of 4,206 names in both
  feeds on 29 Nov, 274 change and one still names a game in words.
- **Venue strips**: the feed's `venue` is a SERIES title, but the UI shows the poker ROOM.
  `VENUE_MAP` in `vite-app/src/utils/utils.js` maps series → property; property names come
  from the watcher's `series_directory` table (PokerAtlas `venue_name`), never guessed.
  Since 2026-08-31 the feed also carries `property` (the room name) per row, and
  `getVenueInfo(venue, property)` derives an unmapped series' strip from THAT — the
  title-derived fallback only fires when the directory named no room (~23% of events).
  VENUE_MAP still wins where curated. **So never ask `getVenueInfo(venue)` what SERIES a row is**: once any card has asked
  with the property, the answer is the room's ("WSOPC Horseshoe Las Vegas 2027" reads "Horseshoe Las Vegas"), which put
  bracelets and no rings on the January Horseshoe stop (owner, 2026-11-27: "WSOPC always rings (except for non-ring side
  events)"). `isWsopCircuitSeries` reads the title itself (WSOPC, WSOP Circuit, International and Super Circuit; not
  EuroPoker's or Samurai's), and the bracelet venues are Horseshoe and Paris LAS VEGAS, and WSOP Paradise.
  **WSOP Paradise** (Baha Mar; owner, 2026-11-28: "should be labeled WSOP paradise and should have bracelet icons where
  applicable"): `isWsopParadiseSeries` reads the title ("2026 WSOP Paradise", any year), `getVenueInfo` gives it its
  own strip (`WSOP_PARADISE_INFO`, never the room's "Baha Mar"), and every numbered event is a bracelet, its Event #1
  the "Circuit Championship Mystery Bounty" included; a later day, a side event or a satellite is not. The series'
  data errors were the watcher's (its commit 0395b4a: one title, the operator's times, buy-ins, chips, clocks, games).
  **Structure sheets from WSOP LIVE** (owner, 2026-11-28: "Surely there are WSOP paradise structure sheets as well"; WSOP
  publishes none for Paradise): `futurega.me/structure/wsop/<flightId>` (`lib/wsop-structure-page.js`, mounted in server.js)
  renders one WSOP+ flight's levels, a column group per game for a mix, its breaks, starting chips, the late registration
  level as WSOP writes it and the event's own description; public, cached 10 minutes, `npm run test:wsop-structure`. The
  watcher's WSOP+ source (`sources/wsop-plus.ts`) links every flight there as its `structure_sheet_path`, and lists every
  day, flight and side event of a series the crosswalk names (`wsopPlusSeries`).
- **Venue geo**: `PROPERTY_COORDS` (keyed by strip abbr) + `getVenueCoords(venue)` back the
  location filters; a series inherits its property's coordinate. Values were geocoded via
  Nominatim (the same service `/api/geocode` uses) from `venue_name` + `city_state`; lines
  marked `city-level` are rooms OSM doesn't map by name and sit on the town centre — fine
  at the 100-mile default, replace if a tight radius matters. Each entry carries a `region`
  (US state or country code) because `LOCATION_REGIONS` tests states, not bounding boxes: a
  rectangle around Texas also catches Bossier City LA and Hard Rock Tulsa OK. Those curated
  maps win; behind them, **every live venue is placed from data** by the server
  (`resolveVenueCoords`, table `venue_coords`, `GET /api/venue-coords` → `registerVenueCoords`):
  the feed row's own `venue_lat/venue_lng`, else the room's PokerAtlas coordinates by exact
  `property` name (`data/venue-directory.json`, regenerated read-only from the watcher DB by
  `scripts/build-venue-directory.js`), else Nominatim for the room + town the source named.
  Never a bare room name or a series title. Non-US regions whose ISO code is also a US state
  code use the country name (`PANAMA`, `MALTA`), or they land in "Northeast US". The watcher
  side (per-row coordinates) is `docs/venue-coords-watcher.diff`; see `docs/venue-coords.md`.
- **The location filter is several places** (owner, 2026-11-26: "Philadelphia + 300 miles, Las Vegas + 20 miles,
  Hollywood, FL + 30 miles"; `utils/location-places.js`, `location-places.test.mjs` in `npm test`): each a point with its
  own radius or a region. The first stays in the classic fields (`userLocation`, `maxDistance`, `locationLabel`,
  `locationRegion`), so setup, the venue map's distance line, Home and Cash read it as before; the rest are
  `moreLocations`, saved in the same `savedLocation` / `users.saved_location` blob. An event passes near ANY of them
  (`matchesLocation`). The menu (`LocationDropdown`) adds a place looked up, Current Location or a region, and lists the
  places with their own radius and a remove button; only the first place answers the state. Cash keeps one point.
- **A Travel Day's flights, stays and cars** (owner, 2026-11-27: "Add the option to enter flight information, stay
  information (hotel name, check in time etc), rental car info etc"; `lib/travel-details.js`, `components/TravelDetails.jsx`,
  `utils/travel-details.js`; `npm run test:travel-details`, ports 4780-4789). Open, a Personal day is an event card
  (owner: "make it look more like a regular event card"; no emoji, ever): its times where an event's start is, the day
  in the name's face, the flights' route as its stage line, then each flight, stay and car as detail cells with Edit
  and the action row Flight / Stay / Car / Remove. They live in their own table, `travel_details`, never on the day's
  `tournaments` row, which goes out with the schedule (share links, friends, groups, the calendar feed): only the owner
  reads them (`GET`/`PUT /api/personal-event/:id/travel`), and they go with the day and with the account
  (`USER_TABLES`). A save whose flights give a departure and an arrival rewrites the day's note as the picker writes it
  ("Depart 8:00 AM → Arrive 11:00 AM"), which the closed band and the card's times read.
  **A Travel Day home after each away series, and My Schedule's blocks** (owner, 2026-11-29: "Also add a travel day
  after each series away from home"; "When there are a few days and a different city between events in my schedule,
  make sure there is a gap and put the first day/travel day/summary on the left side"; `utils/trip-runs.js`
  `homeTravelDays`, `tripBreaks`, `trip-runs.test.mjs`). An upcoming series (a trip's rule: one place within 40 miles,
  no gap over a week) more than 100 miles (`AWAY_MILES`) from the player's first location, with no Travel Day after it
  before the next series, gets a REAL Travel Day the day after its last event, added by My Schedule for an account
  (`autoTravel`), once per series per device (`localStorage.autoTravelDays`, so one removed stays removed), with a
  toast. A day of events more than 40 miles from the day of events before, two days or more later, starts a block
  (`data-trip-break`): 5r above it, and in My Schedule's two columns its row starts on the left; the Personal days just
  before it that are nearer to it (a Travel Day out, with its trip card) go with it.
- **Venue map**: an event card's venue strip (not online or Personal) opens `VenueMapSheet.jsx`, a
  map of the room. The provider is chosen per platform in `utils/venue-map/providers.js`: Google on
  Android, else MapKit JS, else OpenStreetMap. Each key's env is unset until the owner sets it up;
  see `docs/venue-map.md`.
- **Dashboard seams (3)** — the life-dashboard is a separate app at dashboard.futurega.me:
  - #1 notify: dashboard POSTs `/console/api/backers/notify` (ham-gated) here.
  - #2 departures: dashboard GETs `/api/schedule/:token/upcoming` (DASHBOARD_TOKEN-gated).
  - #3 roster: `syncBackerRoster()` pulls `GET dashboard.futurega.me/api/roster` hourly at
    :35 + at boot, with a **server-only `ROSTER_TOKEN`** as `Authorization: Bearer <token>`.
    Never in the URL, and never `DASHBOARD_TOKEN`: that is compiled into the iOS builds
    (`DashboardSecret.swift`) and used to guard this seam, so anyone who extracted it from an
    app could have pulled every backer's `/b/` token, phone and email (closed 2026-10-14).
    **Without `ROSTER_TOKEN` it sends nothing and logs once per boot**
    (`[roster] ROSTER_TOKEN is not set — … OFF`); a good first pull logs
    `[roster] pull from the dashboard ok`. Each pull is abandoned after 30 s
    (`ROSTER_FETCH_TIMEOUT_MS` overrides it, for tests). `ROSTER_TOKEN` is set on **exactly two
    Render services — this one (futurega.me) and the dashboard's — and deliberately NOT in the
    local `ecosystem.config.cjs`**, so this box no longer syncs. `ROSTER_TOKEN_PREVIOUS` exists
    on the dashboard only (inbound, for rotation); this side always sends the current value.
    Test: `npm run test:roster`. Spec and the dashboard half: `docs/bankroll-merge.md` §2.2
    point 10 and the dashboard's `CLAUDE.md` (seam 3).
    **Rollout order** (each step safe to stop after): generate the secret, never in chat or a
    repo; set `ROSTER_TOKEN` on both Render services (inert on the old code); deploy the
    dashboard FIRST (the leak closes the moment it is live; until the next step this side's
    pull logs `HTTP 404` and backer pages keep the roster they last synced); deploy this
    repo (its boot pull resumes the sync); then update this checkout and restart the pm2 app,
    which loads the new code and logs the sync as off, because no `ROSTER_TOKEN` is added to
    the ecosystem file.

    Generate the secret (**Mac or PC**, identical; prints 64 hex characters and nothing else):
    ```bash
    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
    ```
    Restart the local app after pulling (**PC (PowerShell)**, this box only):
    ```bash
    pm2 restart futuregame-scheduler
    pm2 logs futuregame-scheduler --lines 30 --nostream
    ```
    ⚠ **The local DB holds live credentials.** Until 2026-10-14 the local pm2 instance DID
    have a token and DID sync (an older version of this file said the opposite — "no token, so
    local roster sync is off by design" — and that was wrong, measurably): the local DB
    mirrors the live backer roster, including each backer's TOKEN, which is the whole of the
    authentication on their `/b/:token` page. So `poker-tournaments.db` on this box holds live
    credentials, and any copy of it does too. A scratch copy was committed to this PUBLIC repo
    on 2026-09-14 for exactly that reason. Nothing refreshes those rows now, but what was
    mirrored is still there: treat the local DB and every copy as production-sensitive.
    A rotation done in the dashboard propagates through this seam and re-keys the
    backer's data automatically — see `rotateBackerToken()`.
- **TestFlight watchdog (out)**: `scripts/testflight-watchdog.js`, scheduled in-process at
  :05/:25/:45. GitHub force-fails a build at exactly 600s when the Mac takes a queued job
  during a brief "dark wake" and then sleeps again, and nothing retries it — #91 sat
  unshipped for three days. The watchdog re-dispatches master HEAD (`repository_dispatch`,
  NEVER `gh run rerun`, which replays the run's original SHA and can make stale code the
  newest build), capped at 3 attempts per SHA, then opens a handoff issue for the Mac.
  Opt-in via `TESTFLIGHT_WATCHDOG=1` so only this box runs it; Render has no `gh` and no
  business dispatching builds. Mitigation only — the cure for the dark wake is on the Mac.
- **Nightly TestFlight build (out)** (owner, 2026-10-13): commits to master carry `[skip ci]`, so
  `scripts/testflight-nightly.js` ships master HEAD once a night instead — armed with the
  watchdog, ticking at :00/:30 from 04:00 to 09:30 Eastern, dispatching on the first tick where it
  makes sense: HEAD not already built or building, no other run live, no `.testflight-hold` at
  the repo root (fresh within 6 h), and futurega.me already serving HEAD when `RENDER_API_KEY` is
  set. Nothing new = no build; still blocked at 09:30 = the night is skipped, logged. One per
  night (`.testflight-nightly.json`). **A session merging several branches should `echo "why" >
  .testflight-hold` first and delete it when master is whole.** `TESTFLIGHT_NIGHTLY=0` turns it
  off; `node scripts/testflight-nightly.js --dry-run` says what it would do now;
  `npm run test:testflight-nightly`.
  **Only the nightly build takes a new version** (owner, 2026-11-19: "next should be 1.01 etc", "only bump the nightly
  push"): its dispatch sends `client_payload.bump_version`, the workflow passes it as `BUMP_VERSION`, and
  `scripts/next-app-version.js` sets every target's MARKETING_VERSION one past App Store Connect's highest (1.0, 1.01 …
  1.09, 1.10). Any other upload (by hand, a dispatch without the flag) stays on that highest version, never behind it:
  CI never commits the bumped value, so the committed MARKETING_VERSION is a floor, not the truth. The watchdog's retry
  of a sleep-killed nightly bumps too (the nightly's state names the SHA it sent).
- **Online feed (in)**: `online-poker-watcher` runs its own pm2 app (a persistent
  loop, emitting at :10 past the hour and at boot) into `./online-feed/` — sources
  ACR, GGPoker, WSOP.com (bracelets + monthly Circuit rings), Phenom, and ClubWPT
  Gold. ClubWPT is TOKEN-FED (a rotating account session token in the watcher's
  gitignored `.env`); an expired token carries the ClubWPT list forward rather
  than pruning it. Ingested by
  `ingestOnlineFeed()` at boot and hourly at :20, alongside the MTT feed. **Each feed owns
  its rows through `source_pdf`** (`'mtt-feed'` / `'online-feed'`) and every operation is
  scoped by that tag — `pruneFeedVenues(keep, label, tag)`, `ingestFeed(dir, tag, label,
  idPrefix)`, and the push's `source_pdf IN (...)`. This is not tidiness: prune deletes every
  feed row whose venue is absent from the list it is handed, so an unscoped prune from one
  feed empties the other (it would have taken 1,798 live rows). `feedStableId` takes a prefix
  per feed (`MTT-` / `ONL-`) because `stable_id` is UNIQUE and two feeds can carry a series
  whose sanitised name and event_number coincide.
- **The Cash tab, every player's** (owner, 2026-11-24: "Bring the cash tab online for non-admin users", each player
  with a location of their own, game alerts with it; `lib/cash-locations.js`, `npm run test:cash-players`, ports
  4800-4809). Every signed-in account has the tab (`showCash` on BottomNav and DesktopRail; not a guest). The admins'
  path through the `/api/cash` proxy is the one it was: they steer and read the watcher's own location. A player's pick
  is `cash_locations` here (exact, radius 5-150 mi; 30 writes per 10 minutes), and the watcher is sent only the SET of
  points, rounded to 0.1° with no id or label (`PUT /api/player-locations`, debounced, hourly, at boot; from ONE
  instance: on where RENDER is set, `CASH_PLAYER_SYNC=1|0` overrides, every boot logs `[cash-players] … ON|OFF`). A
  point stays in the set while its player opened the tab in the last 14 days or has an alert on. A player's
  current/history/venues/unusual/day go up with `near=` their rounded point (the watcher answers with the rooms within
  it), heatmap and games as they are; with no pick, an empty board that asks for one (`needsLocation`), and the first
  visit saves the Schedule's location as their pick. `GET /api/cash/location` says `pending` until the watcher has
  derived the point's rooms. Cash alerts (`/api/cash-alerts`) are open to players: each alert reads its own player's
  board (`boardFor`), admins' the owner's. `/?view=cash` (the alert's push) opens the tab. The watcher's half is in
  cash-game-watcher's CLAUDE.md ("Players' locations"); deploy it first, since an old replica ignores `near=`.
  **Cash sessions, every player's** (owner, 2026-12-01: "make all cash features available to all users"): logging,
  the live session (start, pause, rebuy, stack, end, the stop), the list, its share card, Home's cash card and Log menu,
  the + menu's cash choices, the live cash bar and the Live Activity are any signed-in account's, a guest's never
  (`/api/cash-sessions` gates on a registered account in `lib/cash-sessions.js`, no longer `requireAppAdmin`).
  **The whole Bankroll, every player's** (owner, 2026-12-04, all 40 picks of `docs/catalogues/bankroll-standard`, its
  README tracking each): the Overview, Reports, Locations, Goals, Rules, Import (CSV and the column read), several
  bankrolls, expenses, income and trips, the tax report and its preparer links, Analytics and the Lines view are any
  registered account's. Server: `requireBankroll` (= `requireRegistered`) in server.js is passed to each bankroll module
  in place of `requireAppAdmin`, and `isBankrollReq` lets a result be filed under the caller's own bankroll; the
  dashboard import and the money cutover keep their owner checks, and `/api/staking` was the admins' until pick 8 (below). App:
  `bankrollOn` (App.jsx) where `isAdmin` gated the bankroll; Backers (staking) is left out of a player's strip and
  rail (`withoutBackers`), and the backers' notices (`notifyToken`, `previewToken`) stay `isAdmin`.
  **Logging with no signal** (same picks, 19; `utils/write-queue.js`, `lib/client-ref.js`): a result, a live update, a
  past cash session and a live session's stack, rebuy, pause, resume and cash-out go through `send()`; with no signal
  (or a 5xx, 408, 429) the write is kept in localStorage in order, with its account's id, the screen shows its effect
  at once (`liveStack` / `liveRebuy` / `liveEnd` / `setPaused` in hooks/useLiveCashSession.js; a result as a `q-` row),
  the subtitle under the wordmark reads "N to sync", and it sends itself on `online`, on coming back to the screen and
  every 30 s; then App reads everything again and says "Synced N". Each write carries an `X-Client-Ref`; the server
  keeps the first answer against (user, ref) for 30 days (`client_refs`) and answers a resend with it, so nothing is
  made twice. The times go with the write (a stack's `at`, the cash-out's `endedAt`, pause/resume and a live update's
  `at`, which the routes now take), so a write sent late keeps its own moment. Starting a session still needs signal.
  Tests: `npm run test:write-queue` (ports 5020-5029), `write-queue.test.mjs` in `npm test`.
  **Exchange rates by date** (same picks, 20; `lib/fx-history.js`, `utils/fx.js`): a result, session or expense in
  another currency counts at its own day's rate. The ECB's daily rates (api.frankfurter.dev, no key) are kept in
  `fx_daily` from 2018, fetched in full once and topped up every 12 h where RENDER is set (`FX_HISTORY=1|0`; boot logs
  `[fx] rate history is ON|OFF`). Every rates object `fetchExchangeRates()` hands out carries a non-enumerable
  `on(day)`, and `convert(amount, from, to, rates, day)` (lib/analytics.js) and the app's `convertAmount` /
  `convertMoney` take the day: into USD at that day's rate, on to the display currency at today's. The ledger books an
  entry into its bankroll at the entry's day and shows the books at today's rate (what the balance is worth now).
  The app gets the player's own days from `GET /api/exchange-rates/history` (`loadRates`); a preparer's tax link carries
  them as `fx`. The CSV import keeps a row's own currency (the Personal event's `currency`) instead of converting at the
  import's day. Tests: `npm run test:fx-history`, `fx.test.mjs` in `npm test`.
  **Recently deleted** (same picks, 21; `lib/trash.js`, `components/RecentlyDeleted.jsx` in Bankroll > Import): a
  deleted result, a reset's results (one item), a cash session with its stack updates, an expense or income, a
  deposit, withdrawal or both sides of a transfer are copied into `trash` just before the DELETE (`trash.keep` in each
  route) and kept 30 days; Put back re-inserts every row with its own id (refused whole if an id is taken) and
  follows a result's or session's backer shares again; the app re-reads on `fg:records-changed`. Any new delete of a
  money record should call `trash.keep` first. `npm run test:trash` (ports 5030-5039).
  **A duplicate guard** (same picks, 26): adding a past cash session with the same day, room, stakes, buy-in and
  cash-out as one logged, or an expense or income with the same day, kind, category, amount and currency, is a 409
  `duplicate` (the row it matches, `record` naming the table) unless the body says `allowDuplicate`; the forms ask
  "already logged, add this one too?" (Add again / Cancel). A result was already one per event. `npm run
  test:duplicate-guard` (ports 5040-5049).
  **Edit history** (same picks, 22; `lib/edit-history.js`, `components/EditHistory.jsx`): the edit routes of a result,
  a cash session and an expense take `snapshot()` before their UPDATEs and `record()` after, which keeps only the
  changed fields (before and after) in `edit_history`; `GET /api/history/:kind/:id` (result | cash-session |
  transaction) reads them, and a result's open card and a session's page show "Edited N times". A new edit path for
  these records should do the same. `npm run test:edit-history` (ports 5050-5059).
  **Time zones** (same picks, 24): a cash session keeps the IANA zone it was played in (`cash_sessions.tz`, the
  device's when it was logged, so a live one's is the table's), and its times are typed and drawn on that wall clock
  (`clockIn`, `localTime(iso, tz)`, `sessionInstants(day, start, end, tz)` in utils/cash-sessions.js), with the
  zone's short name when it is not the viewer's; Reports read a session's hour of day there. A session past midnight
  was already on its starting day, and hours already came from real instants (clock changes). Note: fetch refuses
  port 5060 (SIP), so no test range starts there. `npm run test:session-zone` (ports 5070-5079).
  **Every screen agrees to the cent** (same picks, 23): `npm run test:money-agree` (ports 5080-5089) logs 40 results,
  20 cash sessions and 10 expenses in USD, EUR and GBP with each day's rates seeded, and holds the Overview's ledger,
  Reports, Analytics and the cash stats to the same figure per item, to the cent, and to the same totals. Its first
  run found Reports, a backer's share (`lib/staking/notify.js`) and the owner API taking a result's currency from its
  venue alone: a result's currency is `nativeCurrency(venue, t.currency)` everywhere, the event's own first.
  **The monthly copy** (same picks, 25; `lib/monthly-export.js`, `components/MonthlyCopy.jsx` in Bankroll > Import): a
  player who turns it on (off by default) gets their bankroll records (results with their events, cash sessions,
  expenses and income, bankrolls, moves, trips) as a zip of CSVs on the 1st of each month, 10:00 ET; never the whole
  account's file, whose backer page links are sign-ins. `sendMail` takes attachments. On where RENDER is set
  (`MONTHLY_EXPORT=1|0`; boot logs `[export] monthly copy is ON|OFF`); once a month a player. `npm run
  test:monthly-export` (ports 5090-5099).
  **Results that log themselves** (same picks, 10; `lib/result-prompts.js`): 09:00 ET every morning, a player push
  (kind `results`, on by default, its own row in Settings > Notifications; at most 4 a day, once per event by ref
  `log:<id>`) for each saved event of yesterday with no result, not Didn't play, not still bagged and not Personal:
  "How did it go?", opening `/?log=<id>`, which App turns into the result form for that event once My Schedule is in
  (`LOG_PARAM`, `logIdFrom` in `openAppUrl`). `npm run test:result-prompts` (ports 5100-5109).
  **The bust, measured** (same picks, 11; `lib/run-facts.js`, `utils/run-line.js`): every live update the app posts
  carries the room's clock level when its clock runs (`clockNow` in utils/live-clocks.js; `live_updates.level`), and
  blinds left out come from the clock. `GET /api/tracking` adds each result's run from the player's own updates:
  `entry_level`, `entry_bb`, `start_stack` (the first), `bust_level`, `bust_sb`, `bust_bb` (the last bust), `bust_stack`,
  `bust_stack_bb` (the update before it); the result card reads "In at level 6 · out at level 14 (2K/4K) with 22 BB".
  `npm run test:run-facts` (ports 5110-5119). Analytics reads the same run facts (12, 13): splits by Registered at,
  Starting stack (BB), Flight and Bullets (`DIMENSIONS` in lib/analytics.js), and `bustCurve` ("Where your
  tournaments end", by level or by big blinds left, beside the cashes; AnalyticsView `BustCurve`).
  **A series is one ledger** (same picks, 14): a Travel Day's flight, stay or car takes a Cost and Currency, and every
  save books them as expenses on the day (a flight or car Travel, a stay Lodging; `bankroll_transactions.origin =
  'travel-day'`, `tournament_id` the day; written again from the items each save, gone with the day: `syncExpenses`
  in lib/travel-details.js), so trips, Reports and the ledger count them. A Personal day's `date` is text ("December 8,
  2026"): read it with `normaliseDate`. The trip page ends "Worth it: up $X after $Y of travel and stay" (or "Not this
  time").
  **Cash sessions that fill themselves** (same picks, 15; `suggestStart` in utils/cash-rooms.js): Start live session
  offers, in one tap (Use it), the nearest room on the cash board with a game running (from the player's cash
  location), the player's usual stakes when they run there, else its busiest game, and the buy-in they last brought
  to those stakes. `suggest-start.test.mjs` in `npm test`.
  **A session's hands** (same picks, 16; `lib/linked-hands.js`, `components/LinkedHands.jsx`): `GET
  /api/hands/linked?session=` lists the hands a player saved during a cash session (to an hour after its end, or now
  while it runs), `?tournament=` the hands tagged with that event (`hand_data.event.tournamentId`); a session's page and
  a result's open card list them, and a tap fires `fg:open-hand`, which App turns into Hands on the replayer with that
  hand (`openHandId` on HandReplayerView). `npm run test:linked-hands` (ports 5120-5129).
  **Friends' sweat for cash games** (same picks, 17): a player who turns on Share (the live screen; `cash_share`, `GET/PUT
  /api/cash-sessions/share`, off by default) lets their connections follow their running cash session: `GET
  /api/share-buddies` adds `buddyCash` (`friendsCash` in lib/cash-sessions.js: room, game, stakes, since, rebuys, the
  last stack, the zone), and Social lists them under "At the cash tables" (`FriendsCash`). `npm run test:cash-share`
  (ports 5130-5139).
  **A calendar of each day's result** (same picks, 28; `components/BankrollCalendar.jsx`, `bankroll-calendar.css`,
  `utils/bankroll-calendar.js`): on the Overview, above Latest sessions, a month at a time (Sunday first, 7 columns of
  5g, weeks of 5r), each day's tournaments and cash sessions summed from the ledger (`amount_display`, every range, not
  the range picker's), green or red at four strengths by the day's share of the month's biggest swing, its figure in
  three figures at most (`cellMoney`). ‹ › walk from the first played month to today's; it opens on the latest played;
  a played day is a button that lists its results under the grid. **Year** (the head's Month | Year, kept as
  `localStorage.bankrollCalView`): twelve months of 1g x 1r squares, four to a row, every day on the YEAR's biggest swing
  (`yearGrid`); a month is one button with no text (its name is the heading over it), which opens it as Month. Guards:
  controls `bankroll-calendar-year`, clipping's Overview pass. `bankroll-calendar.test.mjs` in `npm test`.
  **The season card** (same picks, 37; `seasonCard` in utils/session-card.js, drawn by `drawSessionCard`): the Year
  view's **Share <year>** makes the year one 1080 x 1350 image in the session card's look: the year's games (as the
  calendar counts them, expenses aside), ROI and cash hourly, events, cash sessions, the best day, the running total.
  With Hide money on: the days played, events, cashes and cash hours, no swing. `session-card.test.mjs`.
  **The weekly review** (same picks, 34; `lib/weekly-review.js`): Monday 09:00 ET, every player with a tournament result
  or a cash session dated last week (Monday to Sunday) gets one push, kind `weekly` (on by default, its own row in
  Settings > Notifications; ref `week:<monday>`): "Last week: +$1,100", then events, cash sessions and hours, the best
  and the worst, and up to two of their all-bankroll goals to the end of the week ("December profit goal: $1,100 of
  $2,000."), every figure the ledger's in the Main bankroll's currency. A tap opens the Overview (`/?view=bankroll`).
  Nobody who played nothing hears anything. `npm run test:weekly-review` (ports 5140-5149).
  **Mental game notes** (same picks, 30; `lib/mental-notes.js`, `components/MentalNotes.jsx`): "How you played" on a cash
  session's page and a result's open card, three rows of three taps (Focus: Sharp, OK, Off; Tilt: Calm, Some, Tilted;
  Sleep: Rested, OK, Tired; 1 the good end), each saved at once, the level on tapped again to clear it (`mental_notes`,
  keyed `cs:<id>` / `te:<id>`, the player's own; it outlives a delete so Put back finds it). Reports' facts carry
  `focus`, `tilt`, `sleep`, and Focus, Tilt and Sleep are reports (`MIND_SCALES` in utils/bankroll-reports.js), so the
  hourly when tired is the Sleep report's Tired row. Custom scales are not built. `npm run test:mental-notes` (ports
  5150-5159).
  **Rakeback, comps and promos** (same picks, 29): Comps and Promos are income kinds beside Rakeback (lib/bankroll-
  transactions.js CATEGORIES; `PLAY_EXTRAS` in utils/transactions.js), and an income row can name its `room`
  (`bankroll_transactions.room`, on Reports' facts, so a room filter keeps that room's extras). The income form, for
  those three, asks the Room (offering the rooms of the month's cash) and a rate Per hour played, and Fill in puts the
  rate times the hours logged there that month in the amount. Reports shows **Per hour with rakeback** beside Cash per
  hour (`summaryStats(facts, { extras })`: the extras under the same filters but the type). `npm run test:play-extras`
  (ports 5160-5169); guards: controls `income-extras`, clipping's expenses pass.
  **Logging is free, forever, with no cap** (same picks, 39): when `PAYWALL_LIVE` goes on, Free still logs unlimited
  results and cash sessions, sees the basic figures and imports (`lib/billing/features.js`: `results_per_month`
  unlimited, `cash_logging`, `basic_stats`, `import` every plan's); the paid plans add analysis, staking and tax.
  MONETIZATION-PLAN.md's 5-a-month cap is marked superseded; the store description says "free, with no cap".
  **Switching as the pitch** (same picks, 40): the empty results list says "Moving from another app? Bring your history
  in" and its **Import from another app** opens Bankroll > Import on the CSV importer itself, its per-app guides on top
  (`utils/import-intent.js`: a flag the lazily loaded BankrollDashboard takes on mount, so the list does not pull it in);
  futurega.me/live's results line and the store description name the import too. No time claim until one is measured.
  **Is my win rate real?** (same picks, 27; `utils/win-rate.js`, `components/WinRateCheck.jsx`): at the foot of Reports,
  for the facts its filters leave, the range the true cash hourly and tournament ROI are likely in (95%, a percentile
  bootstrap over sessions or entries, seeded, as Analytics' ROI interval) with "takes in break-even" said plainly, then
  a downswing simulator from the player's own results: 2,000 futures of the next 50 / 100 / 250 / 500 sessions or
  events, the deepest fall in half, 1 in 10 and 1 in 20 of them, and the share ending below the start. Under 10 results
  it says too few to tell. `win-rate.test.mjs` in `npm test`; guard view `bankroll-win-rate`.
  **Ask your bankroll** (same picks, 33; `lib/bankroll-ask.js`, `components/AskBankroll.jsx`): Reports' Ask row takes a
  question ("hourly at Parx 2/5 on weekends this year", typed or dictated by the keyboard). `POST /api/bankrolls/ask`
  sends the model the question and the player's own filter lists (rooms, games, stakes, weekdays, years, the reports;
  never a result or balance), and it answers only through a strict `set_filters` tool, every value held to those lists;
  Reports applies the filters and report and states the figure from its own `summaryStats` (net, hourly, ROI, played,
  cashes), which stands until a filter is changed. 30 an hour a player; a 503 without `ANTHROPIC_API_KEY` (model
  `BANKROLL_ASK_MODEL`, else quick add's). `npm run test:bankroll-ask` (ports 5170-5179; the route on a stand-in model).
  **Bulk edit on the desktop** (same picks, 36; `components/BulkEdit.jsx`, `lib/bulk-records.js`): Bankroll > All's
  Lines has Select (desktop only); a click picks a line, shift-click a run, All / None / Done; the bar moves the picks to
  a bankroll (`POST /api/bankrolls/bulk-move`, one savepoint, each row's edit history, refused whole if any row is not
  the player's or the bankroll is archived), tags cash sessions (their own PUT) and deletes behind a confirm (each
  record's own DELETE, so Recently deleted and backers' shares follow as one at a time). Editing a line in place is not
  built. `npm run test:bulk-records` (ports 5180-5189); guard view `results-all-select`.
  **Benchmarks** (same picks, 35; `lib/benchmarks.js`, `components/Benchmarks.jsx`): "How you compare" at the foot of
  Reports, off until the player turns it on (`benchmark_optin`), and only opted-in players are counted. A level is a
  cash stake as typed ("NLH 2/5", counted after 10 hours there) or a buy-in band of one bullet in dollars (after 10
  entries); it shows only where 20 or more count, as their middle half, the median and the player's place, never anyone
  else's figure, name or room; smaller levels the player plays are listed as still filling. Every amount in dollars at
  its day's rate; worked out on request, cached 10 minutes. `GET`/`PUT /api/benchmarks` (not under /api/bankrolls,
  whose `:id` route would take it). `npm run test:benchmarks` (ports 5190-5199; 22 players seeded in the database).
  **Packages shared to your groups** (same picks, 18; `Packages.jsx`, `SocialView.jsx` `PackageAwareText`): a package's
  card in Staking has Share to a group (the player's groups), which posts its line and link ("Selling 30% of my WSOP
  2027 action at 1.2 markup, 1% $36. Ask for a piece: <link>") through the group's own messages route; in the group's
  feed a message carrying a `/p/<token>` link reads as its words with See the package, where a member asks for a piece;
  the player accepts there as before, which makes the backer and the series agreement. No money moves.
  **Staking for every player** (same picks, 8): `/api/staking` is behind `requireRegistered` (a guest refused), and a
  player has their own series, backers, agreements, settlement sheets, packages and series backers' page links (every
  route scopes by `user_id`; packages and the page link mounted with requireRegistered in lib/feature-mounts.js). The
  standing roster (`/api/staking/standing/*`, its payouts and page options, the Backers section of Bankroll) keeps its
  per-route requireAppAdmin and console-owner check: it is the dashboard's one person's (`console_records`), so the
  Sunday reminders, Discord DMs, Notify tap and Settled handshake stay the owner's. App: Staking in the rail's second
  group and the phone's username menu for `bankrollOn`; StakingView's `standing` prop (admins) shows the Standing tab.
  `npm run test:staking-players` (ports 5200-5209: two players, neither sees or changes the other's); test:gates and the
  settlement suite hold the new gate.
  **Home-screen widgets** (same picks, 32; `lib/widget.js`, `ios/App/FuturegameWidgets/BankrollWidget.swift`,
  `utils/widget-sync.js`): the Bankroll widget, small, medium and the lock screen's rectangle: this month's games
  (tournament results and cash sessions, as the calendar counts a day) over what was played, the roll (every bankroll in
  it, the fund never), and a running cash session (the room, game and stakes, its clock counting up by itself or standing
  while paused, the last stack and where it stands); Hide money shows every figure as "$•••", no sign, no green or red. A
  tap opens the Bankroll (`futurega.me://bankroll`), or Home while a session runs. The widget asks `GET /api/widget`
  itself (registered accounts; `?day=` the device's today; the ledger's figures in the Main bankroll's currency, as the
  weekly review's) as the account: the app hands it the token, Hide money and the theme's colours (`themePalette`, which
  now also sends brand, pos and neg) in ONE Keychain item both targets share (`WidgetsPlugin` / `WidgetShare` in
  AppDelegate.swift; both targets' entitlements list `$(AppIdentifierPrefix)app.futurega.me.beta.shared`, named to the
  code by Info.plist's `FGWidgetKeychainGroup`; automatic signing's profiles allow it as they are). App.jsx hands it over
  at sign-in, on a theme change and as the app goes to the background (`installWidgetSync`); a guest or sign-out clears
  it. The widget keeps its last answer for a widget with no signal and asks again every 15 minutes while a session runs,
  else 30. `scripts/widget-shots.sh` (on the Mac) draws its views with ImageRenderer as one sheet; the Mac's build check
  archived and signed it (run 47446891227). `npm run test:widget` (ports 5220-5229), `widget-sync.test.mjs` in `npm test`.
  **The Watch at the table** (same picks, 31; `lib/watch.js`, `ios/App/FuturegameWatch/`): any registered account pairs
  a Watch (Settings › Apple Watch, "Your Watch at the table"; the hand routes keep quick add's admins, `handsAdmin`, and
  the Watch hides its hands where they 403). The Watch's list leads with Cash: the running session's clock (counting up,
  standing still while paused), and its screen: what is in, the last stack, Stack and Cash out (an amount said or
  written), Rebuy (the first buy-in again), Pause or Resume. `GET /api/watch/cash` and `POST /api/watch/cash/stack |
  rebuy | pause | resume | end` go through the app's own /api/cash-sessions routes with a 2-minute token for that player
  (server.js passes `signToken` and `port`, as the MCP mount), so every check and side effect applies. Built and
  archived by the Mac's build check before master (run 47420266993). `npm run test:watch-cash` (ports 5210-5219).
  **The complication** (2026-12-05; `ios/App/FuturegameWatchWidgets/CashComplication.swift`, the watchOS widget target
  `FuturegameWatchWidgetsExtension`, embedded in the Watch app): circular, rectangular, inline and corner. The running
  session's clock counts up by itself (the time played while paused), with the game and stakes and, on the rectangle,
  the last stack and where it stands (`privacySensitive`: redacted on a locked Watch); else "No cash session", or "Pair
  this Watch". It asks `GET /api/watch/cash` itself with the Watch's token, which the Watch app keeps in a Keychain item
  both targets share (`$(AppIdentifierPrefix)app.futurega.me.beta.watchkitapp.shared`, named to the code by each
  Info.plist's `FGWidgetKeychainGroup`; a token paired before moves there at launch, `shareWithComplication`), every 15
  minutes while a session runs, else 30, and whenever the session or the pairing changes in the Watch app
  (`Complication.reload`). A session started on the phone shows at the next of those. `scripts/watch-shots.sh` (on the
  Mac) draws its faces as one sheet. The
  clipping guard's bankroll pass skips Backers for an account that has none (any non-admin since 1). The
  sticky head's offsets are built from what is above it (`--bk-ph` the band, `--bk-st` the strip on the phone;
  `--bk-band-g` / `--bk-head-pad` for Cash and All on desktop), so it sticks with no gap with or without the band.
  `npm run test:cash-sessions` holds the gate (a guest 403, a player's own sessions, none of anyone else's).
  **The board's rooms go nearest first** (owner, 2026-11-29: "order the rooms from least to greatest distance";
  `utils/cash-rooms.js` `orderRooms`, `cash-rooms.test.mjs` in `npm test`): from the location in the picker, by each
  room's `lat`/`lon` on `/api/current` (the watcher's 824027c); a room with none, or a board with no location, after
  them, busiest first as before. The second view is **History** (owner, same day: "change heatmaps to history"; the
  mode id stays `heatmap`, `localStorage.cashMode` too).
  **The board reloads every 20 s** (owner, 2026-12-08: "The cash tab has GOT TO UPDATE FASTER"; `LIVE_RELOAD_MS` in
  CashView.jsx): while the tab shows (`active`, App passes `currentView === 'cash'`) and the page is in view, and at once
  on coming back; the history behind "running for" every 5 minutes or when the rooms change; a failed reload keeps a
  board under 2 minutes old. The watcher asks the rooms on screen about once a minute (cash-game-watcher's "live board":
  the replica notes each `/api/current` read's rooms), so the board is a minute or so behind the room, not ~20.
  **Only rooms within the picker's radius** (owner, 2026-12-08, of a switch from New York at 1,000 miles to Las Vegas at
  25 showing St. Louis and Wisconsin rooms: "What the fuck is this"; `roomsInRange` in utils/cash-rooms.js): mid-switch
  the watcher still answers with the old set for a few seconds, so the board drops any room whose coordinates are past
  the radius (5% and a mile of give) and says "Getting the rooms near you…" until the new ones arrive.
- **Live tournament clocks (in, on demand)**: `lib/live-clocks.js` behind `POST /api/live-clocks`.
  The dashboard polls it every 15 s for selected events past their start (and PokerAtlas-clocked
  events up to 6 h before) and drives the Level/Clock stats and the late-reg bar from the room's
  real clock instead of `estimateBlindLevel()`. A Schedule card shows the clock as one row at its foot
  (owner, 2026-11-05; `ClockRow`, `.cal-live-row`, `clockFieldLabel`): level, blinds, time, entries, and players left
  once late reg is over (never before: rooms get it wrong), always 2r clear of the rest of the card; the Dashboard card keeps its stat boxes
  and adds the field under them. Three providers, none needing a login:
  PokerAtlas/TableCaptain over `wss://tourn-clock.pokeratlas.com` by the event's `clock_ref`
  (`pa:<tc_id>`, carried by the MTT feed since 2026-09-29); **WSOP+** (`lib/wsop-live-clocks.js`,
  2026-10-23) for any WSOP-run series — Circuit stops, Vegas, Paradise — found by the room's name
  in the app's series list and the event by its number, the clocks read from the app's anonymous
  SignalR hub (one short connection per series per 10 s; a match is final, never falling through
  to Bravo); and Bravo's `GetClocksByCasinoDetailID`, with the room found from the venue's
  coordinates in Bravo's roster and the event matched by event number. Recon and payloads:
  mtt-series-watcher `docs/pokeratlas-clock.md` and `docs/bravo-tournaments-blocker.md`, and
  `docs/wsop-live-clock.md` here. `npm run test:clocks`.
- **Backer surface stays here**: `/b/:token` public pages, Sunday weekly digest, backer
  web-push (`backer_push_subs`), `console_records` store='backers' (fed by seam #3).
  The page is the vite app since 2026-10-13 (`components/BackerPage.jsx`, rendered by App.jsx's
  `Root` before any login; arithmetic in `utils/backer-page.js`): the server serves the app shell
  to valid tokens only, `no-store` + `noindex` + `Referrer-Policy: no-referrer`, with the manifest
  link dropped (a Home Screen launch must return to the page). `/b/sw.js` and the
  `/api/backer/*` push routes are unchanged. **Theme** (owner, 2026-10-14): the top bar carries the
  app's own theme button (`ThemeButton`; dark, dusk, light, cloudy; `hooks/useThemeChoice.js`, shared with
  `App.jsx`, so one device has one preference, `localStorage['theme']`). With nothing stored the page
  follows the device's scheme and writes nothing; the first press is a choice. Contrast always follows the
  device. Cloudy darkens the page's green and red (`backer-page.css`). `index.html`'s head script applies a
  stored theme before first paint. `scripts/seed-backer-demo.js` seeds made-up backers
  into a SCRATCH DB and prints the `CHECK_BACKER_TOKENS` the guards use to visit the page.
  The page shows the player's **bb/hr** (BB/hr for limit games; owner, 2026-10-14) in the total card and
  on each session line, worked out in the browser from the feed's events with `utils/bb-hr.js` — the feed
  itself gained nothing, and the parity tests still compare it byte for byte. The owner's Backers tab
  shows the same figure from `played` on `GET /api/staking/standing/backers`. Definition, units and
  owner questions: `docs/bankrolls.md` "bb/hr".
  **Session cards are the Schedule's card** (owner, 2026-10-15): `SessionCard` renders CalendarEventRow's
  markup and classes (date and hours as the time, the share as the buy-in, the game as the title with the
  room as its stage line, bb/hr as the late-reg line) and opens like it, to the figures and the owner's
  **notes**: the feed carries `notes` from the result a share points at (`backer_events.ref_table/ref_id`),
  only when there are any (importer lines excluded), so a page without notes is byte for byte unchanged.
  `npm run test:backer-page` holds it; the guards' `backer-page-notes` views open cards from the seed.
  The line under the game is the session's own **subheading** (`subtitle` on `tracking_entries` and
  `cash_sessions`, added at every boot if missing; "Subheading" in the result and cash forms; the feed
  carries it only when set). bb/hr sits under the share; hours read "6h". The total card ends in a
  **settlement bar** counting down to Sunday noon Eastern (`settlementCountdown`). A device signed in to
  the app as an admin gets the app's "#" grid toggle on the page (shared `localStorage.gridOverlay`).
  **Live beacon** (owner, 2026-10-16): while the player is at a table, a "Playing now" card under the name
  (the game or event, the room, since when; never money). `GET /api/backer/:token/live` (`lib/backer-live.js`:
  a live cash session under 24h old, or a tournament whose latest live update is neither a bust nor a bag,
  under 20h old, with no result logged), polled each minute while the page is visible; the player is the
  backers row's owner, else the console owner; a token no roster knows is a 404. The feed is unchanged.
  Only for a backer with action in it (owner, 2026-11-15): a standing stake above 0 for its game and channel on its
  date, or a series piece of the event (`lib/backer-extras.js` `hasAction`); anyone else gets `live: null`.
  Test: `test/backer-live-action.test.js`.
  Test: `npm run test:backer-live` (in `test:backers`).
  **Settled** (owner, 2026-10-19; `lib/staking/backer-settle.js`, wording in `utils/backer-settle.js`): a
  Settled button under the page's settlement bar and on each Bankroll › Backers card. The first press opens
  a settlement for the balance that side was shown (`backer_page_settlements`, keyed by the link; NOT
  `backer_settlements`, which is the series settlements'); the other side's press completes it, the
  running total subtracts it everywhere (`backerCumulativeCents`) so the page reads $0, and one `settlement`
  adjustment goes into the player's Main (`'bks:<id>'`, whole dollars). A share landing between the presses
  voids the half-confirmed one; either side can undo before the other presses. `POST /api/backer/:token/settle`
  (the link, rate limited) and `POST /api/staking/standing/backers/:id/settle` (owner; the card's id, never a
  token), both `{ action: 'confirm'|'undo', amountCents }`. **Notices** (owner): the player ALWAYS hears of the
  backer's press, undo or completion (`sendPushToAdmin`: web push + the native app); the backer hears of the player's
  only through their page's push subscription (`sendBackerPush`, gated by `BACKER_DELIVERY`). Nobody hears of their
  own press or of a repeated tap (`notifySettle` in server.js). Test: `npm run test:backer-settle`.
  Settled clears only what EARLIER weeks owe (`dueCents`: the total less shares recorded since Sunday noon New
  York); the week in progress rolls on. The page shows "To be settled from last week" over "This week" while
  earlier weeks owe anything. **Partial payments** (owner, 2026-10-23/24, for Zelle limits: "both sides need
  to be able to enter partial payments"): a Partial payment button on the page and on the card whenever the
  RUNNING TOTAL is not $0 (this week included) and nothing is waiting, alone when earlier weeks owe nothing.
  It asks for dollars up to the running total and sends `settleCents` with `amountCents` = the running
  total; the other side's Confirm clears that amount (kind `'part'` in `backer_page_settlements`; Settled is
  kind `'due'`/NULL; one kind waits for the other). A completed payment's `week_cents` is what went past what
  earlier weeks owed into the week in progress; `dueCents` adds back this week's, and the feed's
  `settlement.weekPaidCents` lowers the page's "This week", so a mid-week payment never shows as a debt the
  other way. **Payment records** (owner, 2026-10-24): the feed carries `payments` (completed settlements,
  partial payments, standing payouts; only when there are any) and both lists lay them in by date: a
  `PaymentCard` in the session card's form on the page, a share row on the card (`cardRows`). Wording:
  `settleView`, `partCents`, `paymentView` in `utils/backer-settle.js`.
  **Settling-day Discord DM** (owner, 2026-10-20; `lib/discord-settle.js`): Sunday 09:00 ET, a DM to the player
  listing each backer not at $0 and who pays whom (names and amounts, never a link). A bot, not a webhook:
  `DISCORD_BOT_TOKEN` + `DISCORD_USER_ID` on Render only (the bot must share a server with the player); on where
  RENDER is set, `DISCORD_DM=1|0` overrides; every boot logs `[discord] settling-day DM is ON|OFF`. Once per
  Sunday (`discord_reminders`). `POST /api/admin/discord-settle/test` (owner) sends it now, marked as a test.
  **Sunday noon, both parties** (owner, 2026-10-25): at settlement time a gentle DM to each backer whose
  balance is not $0 and whose Discord user id is on file (`backer_discord`, keyed by the link and re-keyed on
  rotation; set from their Backers card's Discord button, `PUT /api/staking/standing/backers/:id/discord`,
  shown as its last four digits), in their own terms, then one to the player listing who pays whom and who
  was reached. Same bot and gate; the bot must share a server with each backer. Once per recipient per
  Sunday, scheduled at 12:00 ET beside the 09:00 DM (wired 2026-11-10: until then it never ran).
  `…/discord-settle/test?noon=1` sends what everyone would get to the player only.
  Test: `npm run test:discord-settle`.
  **The backers hear by email and push, not Discord** (owner, 2026-11-29: "I don't want anyone to have to join a new
  server"; Discord lets a bot DM only people who share a server with it, and an app can never message as the player):
  `lib/settle-reminders.js`, Sunday 09:00 ET, each backer not at $0 gets one email (where they take email, the weekly
  digest's rule) in the noon DM's words with their page's link, and a push where they turned it on; once per backer
  per Sunday (`settle_reminders`); scheduled from `lib/feature-mounts.js` under backer delivery's gate (boot logs
  `[backers] settling-day email and push are ON|OFF`). The player's DMs name each backer as a link to their Discord
  profile when the id is on file (one tap to message them from the player's own account), and the noon DM says who the
  morning reached. The player adds the bot to their own account (Installation: User Install, then Add to My Apps), so
  no server is needed. Admin's "Settling-day reminders" (`DiscordTest.jsx`): the two Discord tests and a preview of
  who gets what (`GET /api/admin/settle-reminders/preview`, owner). Test: `npm run test:settle-reminders` (ports 4760-4769).
  **MTT series action on the backer's page** (owner, 2026-11-29: "up next lists on mtt backer pages", "a mechanism to
  create an MTT package with a link to the backer's action", "the existing backer page"; `lib/backer-series.js`,
  `BackerExtras.jsx` `SeriesCards`): a backer with a series agreement (`backer_agreements`, a package piece or one set up
  in Staking) sees on their /b/ page one card a series: their action (% and markup), up next (the player's saved events
  in the series' dates from today, the ones they are out of left off), in play, results with their share, and where it
  stands, every figure the settlement sheet's (`computeSheet`; a settled series stays a month past its end). Its own
  route, `GET /api/backer/:token/series`, beside the feed, which is untouched; a backer whose only action is a series
  keeps the page (it would read "This link isn't active"). The player's link: Staking's agreement card, **Copy page
  link** (`POST /api/staking/backers/:id/page-link`, app admins, their own backer), which makes the backer's
  `public_token` the first time. Since 2026-11-30 (owner, of a sample WSOP page): the page's heading is the player's
  name (`PLAYER` in BackerPage.jsx) with "<backer>'s action" under it; each event carries its series number ("Event
  #10", `eventNo`) and no room that repeats the card's heading; an event in play carries the player's latest live update
  (`liveOf`: blinds, field, when; the chips only where the link's sweat is on); the foot says what the pieces cost so far
  and what came back (`standing.pieces`, `back`, the sheet's); and a series-only backer gets no "No sessions yet".
  Same day, from the sample for Keith McCormack and his backer M. Goulet: the heading is the player's `users.real_name`
  (the series route's `player`; the page keeps `PLAYER` without it), and a series is three panes under its name: **Live**,
  each event in play as the Playing now card a live cash game gets (`LiveBeacon`, passed to `SeriesCards` as `Live`,
  with the sweat block where the link's sweat is on; the page's own beacon leaves an event the pane shows), **Up next**
  and **Results** with the standing. A series-only backer never got the Playing now card: `hasAction` reads standing
  stakes only, so the series' Live pane is where such a backer sees the run.
  Then (owner, same day): the top bar is the wordmark over "action" and, on the right, the theme button and the backer
  as the app shows a signed-in user (`UserChip`: the avatar and name, the app's menu with "Backer · Signed in" and the
  notifications row); the heading is the player's name alone. The live card is spaced as a Schedule card (the number
  as its stage line) and carries the Schedule card's clock row (`LiveClock`, the room's clock from `POST
  /api/backer/:token/clocks`, which answers only that link's events in play, each asked of its provider once in 15 s;
  else the blinds and field of the last update) with the stack on the card's right edge where the sweat is on. The
  standing is a graphic at the top of Results (`StandingGraphic`: what is owed, then the pieces' cost and what came
  back as two bars on one scale). The sweat's "You see the chips because…" line is gone. The card's label line says where the run
  stands against the money from the player's last update (`liveOf` itm, bubble, finalTable, placesLeft; BackerExtras
  `moneyOf`): "Final table · 6 left", "In the money" in green, "On the bubble", "18 from the money"; never an amount.
  Once registration is over (the clock's `regEndsAt`, else the update's reg closed) the room's own count comes first:
  players left against `placesPaid`, which every clock now carries where the room publishes it (Bravo `NumPaid +
  NumUnpaid`, PokerAtlas `PlacesPaid`; WSOP+'s clock has none), and the clock row shows players left as the Schedule's
  does. The page reads a clock through `liveView` (the level's time aged since it was heard), as the app does.
  Test: `npm run test:backer-series` (ports 4790-4799).
  **Bankroll merge, Phase 2** (`docs/bankroll-merge.md`; code in `lib/backer-surface.js`):
  - **Delivery is gated.** Push, SMS and the Sunday email go out only where `BACKER_DELIVERY` is on
    (default: on when `RENDER` is set; `BACKER_DELIVERY=1|0` overrides; a typo is off). This box has
    neither, so it can never message a backer. Every boot logs `[backers] delivery is ON|OFF`.
  - **The page's source is a switch, off by default.** `BACKER_PAGE_SOURCE=sql` makes the feed read
    the `backers` table and standing agreements first, with `console_records` as the fallback for a
    token no `backers.public_token` owns. Unset, it is the dashboard-era path, byte for byte. Run
    `GET /api/staking/standing/parity` (owner only) before flipping it: `differ` lists the pages it
    would change, by backer id, never by token.
  - **"New link"** is `POST /api/staking/standing/backers/:id/rotate-link`. Until the roster seam
    retires, a leaked link is best replaced in the dashboard: a later dashboard edit of that backer
    would send the old token back and the roster sync would rotate it back.
  - **The Notify tap** (built ahead of Phase 7; `lib/staking/notify.js`, `components/BackerNotify.jsx`).
    The owner sends a saved result's backer shares from a tournament result's edit form or a cash
    session's page, through `POST /api/staking/standing/notify` (owner only; the client sends
    `{ refTable, refId }`, never a figure).
    - **A manual tap (Q1):** nothing posts on save. A second tap on an unchanged result sends nothing.
    - **Where the shares come from:** the stakes of the roster in `console_records`, plus, under
      `BACKER_PAGE_SOURCE=sql`, the `backers` rows that own a link.
    - **What is recorded:** `backer_events` rows with `source='ledger'` and id
      `<token>:fg-te-<id>` / `fg-cs-<id>`, born delivered, so the sweep never resends them. Delivery
      goes through the gated senders.
    - **Every result write path calls `followShares`:** a notified result's shares follow an edit
      and are voided on delete, silently (Q2), with a revision row each time.
    - **The dashboard overlap:** a share the dashboard already sent that backer on that date, or a
      series agreement on the event for a backer of the same name (Q7), needs a second confirm.
      The dashboard's own Notify does NOT check this app's shares, so notify a night from one app
      only.
    - Spec: `docs/bankroll-merge.md` "Notify tap".
    - Tests: `npm run test:notify-tap` (ports 4600-4609, also in `test:backers`). The guard views
      `results-notify*` and `cash-notify*` are staged by `scripts/notify-states.mjs`, which never
      lets a tap through.
  - Tests: `npm run test:backers` (surface, rotation, parity, the Backers view, the Notify tap),
    booting on ports 4540-4549 and 4600-4609.
  **Bankroll merge, Phase 3: series settlement** (`docs/bankroll-merge.md` §10; code in
  `lib/staking/settlement.js` and `settlement-routes.js`; the panel's logic in
  `vite-app/src/utils/staking-settlement.js`):
  - **The server computes every figure.** Backers pay for their piece up front (owner, Q11), so
    `owed = share of cashes − (piece price − prepaid)`; + = the player pays the backer. Settle stores
    one row per agreement with a snapshot, and a settled series is read back, never recomputed.
  - **Paid writes one `settlement` row** into the series' bankroll (`staking_series.bankroll_id`,
    NULL = Main), `settlement_ref 'bs:<id>'`; unpaid deletes it.
  - **The disputed type meanings are switches**: `STAKING_SETTLEMENT_RULES` (JSON; crossbook as a bet
    or a swap, swap and profit-share bases, budget and package refunds, makeup prepaid). Unset = the
    defaults; every boot logs `[staking] settlement rules: …`. The owner's questions are §17.1.
  - Tests: `npm run test:staking-settlement`, booting on ports 4570-4579. The guards' staking
    settlement views need `scripts/seed-staking-demo.js <scratch.db>` first.
  **Bankroll merge, Phase 5: the dashboard import** (`docs/bankroll-merge.md` "Phase 5: as built";
  code in `lib/money-import/`): owner-only JSON routes under `/api/bankrolls/import/dashboard` (fetch,
  plan, decisions, commit, undo, discard); Phase 6 builds the review screen on them.
  - **The pull is server to server.** `GET DASHBOARD_BASE_URL/api/money-export` with
    `Authorization: Bearer <LEDGER_TOKEN>`, never in a URL or a log. `LEDGER_TOKEN` is set on exactly
    the two Render services and **not** in `ecosystem.config.cjs`; unset or under 32 characters, the
    pull is OFF and every boot logs `[money-import] the dashboard pull is OFF: …`. A pull is checked
    (count, per-store counts, sha256 hash) before it is staged, and nothing is written on fetch.
  - **A commit needs the `planHash` the owner reviewed** and refuses (409 `stale`) if the database
    moved since; one savepoint. **Undo replays the run's journal** and refuses an edited row, listing
    it. A delta re-pulls from the last cursor less 14 days.
  - Tests: `npm run test:money-import` (a stub dashboard in the test process), ports 4610-4619.
  **A card for one session, to share** (owner, 2026-11-29, after the Left Pocket comparison; `utils/session-card.js`,
  `session-card.test.mjs` in `npm test`, `drawSessionCard` in `utils/export.js`): Share card on a cash session's detail
  and Share on an opened tournament result draw a 1080 x 1350 card in the share images' look (the room's band, the game or
  event, the net with its rate or finish, three boxes, the swing). With Hide money on it carries no money and nothing it
  can be worked out from: the time played or the finish, the game, the stakes, no swing. Guard view `results-open`.
  **A results file's columns read by Claude** (owner, 2026-11-29, after the Left Pocket comparison; `lib/csv-columns.js`,
  `npm run test:csv-columns`): Bankroll > Import > Import CSV recognises Poker Bankroll Tracker and Pokerbase's Custom
  Sheet on sight (`utils/bankroll-csv.js` PRESETS); any other file's header and first 8 rows (cells cut to 60 characters)
  go to `POST /api/bankrolls/import/columns`, which answers what the rows are and a column for each field in the screen's
  own terms (FIELDS, FIELDS_FOR, loaded from that file), and the pickers take it, ticked, for checking before Preview.
  Thinking at low effort on `CSV_COLUMNS_MODEL`, else quick add's parse model, else claude-opus-5-5, through quick add's
  `callTool`; the tool is strict (nothing nullable: the grammar takes 16 at most), 20 reads an hour a player, a 503
  without `ANTHROPIC_API_KEY`, where the header-name guess stands.
  **Bankroll merge, Phase 6: the import review** (`docs/bankroll-merge.md` "Phase 6: as built"; code in
  `vite-app/src/components/BankrollImportDashboard.jsx` + `utils/bankroll-import-dashboard.js`):
  Bankroll › Import (a section chip since the dashboard sheet retired, 2026-10-16), "From the dashboard app", owner only (it hides itself on the routes'
  403). Fetch, the review (pairs, backers, slate, balances, a delta's changes and deletions, the
  opening, the reconciliation, errors, flags), answers saved as given, Import behind a confirm step that
  names every table, Undo behind the typed row count. **A 409 `stale` reloads the plan and highlights
  what moved; the same hash is never resent.** Seed a scratch DB with
  `scripts/seed-money-import-demo.js` (server stopped; refuses `poker-tournaments.db`); for the guards'
  walk (`check:controls` / `check:clipping` `bankroll-import-dashboard`, which imports, undoes and
  fetches again) serve `scripts/money-import-stub-dashboard.js` and boot the scratch server with its
  `LEDGER_TOKEN` + `DASHBOARD_BASE_URL` + `CONSOLE_OWNER_USER_ID`. Tests: `npm run test:money-import`
  (engine + helpers) and `npm run test:money-import-review` (WebKit, ports 4620-4639; needs the built
  app). Trap: innerText reads `an-sec` headings in capitals, so Playwright matches must ignore case.
  **Bankroll merge, Phase 7: standing shares live** (`docs/bankroll-merge.md` "Phase 7: as built"; code in
  `lib/staking/live.js` + the routes in `standing-routes.js`): the money state and its switch
  (`GET`/`PUT /api/bankrolls/money/cutover`, owner only; **unset posting is ON**, only an explicit `off`
  refuses the Notify tap; `cutover: 'live'` stands the roster sync down and ends the feed's roster
  fallback), the Q7 answer stored (`standing_result_answers`, the tap's `answers` body), exclusions,
  a dashboard share's recalc and remove, the drift report and apply, the agreements' routes (list,
  create with a minted link, update, stakes from-today / correct with preview, delivery, events) and
  the unsaved-result preview. Every write path follows a notified share silently, the Personal-row
  admin edit and the import's undo included. Tests: `npm run test:standing-live` (ports 4680-4689).
  **Bankroll merge, Phase 8: the standing UI** (`docs/bankroll-merge.md` "Phase 8: as built"): the Staking
  tab's **Standing** view (`components/StandingView.jsx`, `standing.css`, `utils/standing-ui.js`): the
  agreements with Stakes (from today / correct with preview), Shares (exclude, recalc, remove), Delivery,
  New link, End, + Add (an existing or a new backer, minted a link shown once); the owner's money state
  and drift box. The Notify block's series flag asks Both / Series only (stored). "Posts to backers" under
  the result and cash forms (`PostsToBackers.jsx`, the owner only). Seed: `scripts/seed-standing-demo.js`;
  guards `staking-standing*` (controls) and `staking-standing` (clipping).
  **Bankroll merge, Phase 9: the owner API and deep links** (`docs/bankroll-merge.md` "Phase 9: as built";
  `lib/owner-api/`): `GET /api/owner/money` and `POST /api/owner/sessions/log` behind `LEDGER_TOKEN`
  (`lib/shared-token.js`, constant time; 404 / 503 / 60 a minute; OFF until the token is set, the boot
  line says). The session log is the dashboard's `normalizeSession` verbatim, written through the import's
  mapping with the id as its `bankroll_import_keys` fingerprint (told twice = one row). Deep links
  `#bankroll/<tab>`, `#results/…`, `#staking/standing`, `#tax` (`utils/deep-links.js`, admins only).
  Tests: `npm run test:owner-api` (ports 4690-4699).
  **Bankroll merge, Phase 10: money homes** (`docs/bankroll-merge.md` "Phase 10: as built";
  `lib/money-homes.js`): the WSOP fund is a bankroll's Role (Manage bankrolls: target and day; one fund
  per player, outside the roll), shown with its pace in the Overview's Bankroll section; "Where the money
  is", a seventh Overview section of counted places against the ledger; the tax report's set-aside line
  (`money_settings.taxSetAsidePct`, default 30). `GET /api/bankrolls/money/homes`, `PUT …/locations`,
  `PUT …/settings`. Tests: `npm run test:money-homes` (ports 4710-4719).
  **Bankroll merge, Phase 14: standing payouts** (`docs/bankroll-merge.md` "Phase 14: as built";
  `lib/staking/payouts.js`): a payout to or from a standing backer, with its settlement adjustment
  (`'sp:<id>'`); a backer's running total is shares + opening − payouts everywhere
  (`backerCumulativeCents`), and the feed carries `paidCents` only when there are any. The Standing card's
  Payouts. Tests: `npm run test:standing-payouts` (ports 4730-4739).

- **App Store purchases** (launch plan, action 10; `lib/billing/apple.js`): Apple's signed transactions and
  Server Notifications v2 are verified offline against Apple Root CA - G3 (`lib/billing/AppleRootCA-G3.cer`)
  and written to `subscriptions` (source `apple`, one row per original transaction), so a plan bought in
  the app holds on the web. A purchase is tied to the account by `users.app_account_token`.
  `GET /api/subscription/apple/account-token`, `POST /api/subscription/apple/verify`, `POST
  /api/subscription/apple/webhook`. Product ids: `docs/app-store-listing.md`. Test: `npm run
  test:apple-billing` (a TEST ONLY chain in `test/fixtures/apple-test-chain`).
- **The MCP endpoint** (owner, 2026-10-23; `lib/mcp/index.js`, `docs/mcp.md`): claude.ai's custom connector
  speaks MCP over Streamable HTTP to `POST /mcp/<MCP_TOKEN>` (stateless, JSON responses; `MCP_TOKEN_PREVIOUS`
  for rotation; unset or wrong = 404; 60/min/IP; never logged). It acts as the console owner: each tool
  mints a 2-minute JWT and calls the app's own API on 127.0.0.1, so every route's checks apply. Tools:
  `find_events`, `my_schedule`, `add_to_schedule`, `remove_from_schedule`, `live_clock`, `bankroll_summary`,
  `recent_results`, `backers` (links and tokens stripped). Money is never written here. `MCP_TOKEN` goes on
  the futurega.me Render service only; this box stays OFF. `npm run test:mcp`.
- **The session bridge** (owner, 2026-11-02; `lib/session-bridge.js`, `docs/session-bridge.md`): talk to a Claude
  Code session on this PC from claude.ai chat. The connector's `session_send` / `session_read` / `session_approve` /
  `session_status` queue through table `session_bridge` on futurega.me; `scripts/session-bridge-channel.mjs`, a
  Claude Code **channel** (research preview, CLI only, loaded with the development-channels flag, confirmed once at
  start), polls `/api/session-bridge/*` with `BRIDGE_TOKEN` (Render + the gitignored `.session-bridge.env`; unset = 404)
  and pushes messages into the session; replies and tool approvals come back the same way. The owner starts the
  bridged session in tmux himself (doc step 4). `npm run test:session-bridge`.
- **Parser eval from Admin** (`lib/admin-eval.js`): `POST/GET /api/admin/quick-add-eval` (app admins) runs
  `test/quick-add/eval.js` in the background with the server's own ANTHROPIC_API_KEY, one run at a time;
  the Admin screen's "Hand parser, live eval" section starts it and shows the report. Each run picks its model,
  thinking effort, corpus and size (POST body), and finished runs are kept (`quick_add_eval_runs`, `GET …/runs`)
  and compared side by side, cost per hand included. Until 2026-11-21 it had never scored anything: the eval's
  browser stubs made the Anthropic SDK refuse to build a client, so every run fell back to a dry run (fixed:
  `withoutBrowserStubs`). **A deploy kills a run in progress**, so runs are kept as they go: each hand's parse is
  saved as it finishes (`quick_add_eval_cases`, `eval.js --emit-cases`), a run a restart cut off reads
  "interrupted", and Resume (`{ resume: id }`, `eval.js --resume`) parses only the hands it is missing.
  Pushing to master while someone runs a full eval still costs them the run's last 15 s and a resume.
- **Quick add on the newer models, measured first** (2026-11-21; `docs/quick-add-model-runs.md`, the runs to make
  and their cost): `prompt.js` `requestShape` sends today's forced-tool request by default, and a thinking request
  (adaptive thinking, `output_config.effort`, `tool_choice` auto with one call, a refusal fallback) for Opus 5.5 /
  Sonnet 5.5, which 400 on a forced tool, or once `QUICK_ADD_EFFORT` is set; `QUICK_ADD_PARSE_MODEL`,
  `QUICK_ADD_ANSWER_MODEL`, `QUICK_ADD_ANSWER_EFFORT`, `QUICK_ADD_FALLBACKS=0`, and the boot log says which.
  **futurega.me parses on Opus 5.5 at low effort since 2026-11-22** (owner; Render env `QUICK_ADD_PARSE_MODEL=claude-opus-5-5`,
  `QUICK_ADD_EFFORT=low`; measured 91.8% fact recall, 1 invented card, $0.022 a hand, against Sonnet 5's 79.6%, 23, $0.011).
  **A stated winner the cards contradict is asked about** (owner, 2026-11-26: "build the winner check"; gap
  `result-cards`, blocking, `rules-late.js` `winnersByCards`): the parse's winner used to be kept as given, and a
  test PLO hand paid the opponent's set over the hero's straight. The cards' answer is the export's settlement
  (`prepareHand`: side pots, hi-lo halves), else, with a stack not given and nobody all in, the showdown's
  evaluation; the question names each hand ("You: a straight, Eight to Queen; Opp 1: three of a kind, Nines").
  `record_hand` cannot be `strict: true` (79 optional and 57 nullable fields against the grammar's 24 / 16).
  **The parse log** (`lib/quick-add/learn.js`, `quick_add_parses`, `QUICK_ADD_LOG=0` off): every parse with its
  text, model, cost and hand; the hand carries `quickAddParseId`, and the replayer's save routes pair the saved hand
  with it (`onHandSaved`) and diff them. Admin › Quick add log lists them and exports the saved ones as draft corpus
  cases (raw text: paraphrase before committing). Tests: `test:quick-add` (`learn.test.js`, `eval-options.test.js`).
- **Quick add, typed and said** (owner, 2026-11-19: "make the shorthand and voice add more robust"; `npm run
  test:quick-add`, `test/quick-add/robust.test.js`): a hand said through Speak is sent as `source: 'speech'` (it was
  always 'text', so the speech reading never ran), and text that reads as dictation (the keyboard's mic, the Watch) is
  parsed as speech too (`looksSpoken`). Listening outlasts a pause, a result the recogniser re-sends is written once,
  and words still being recognised at the end are kept (`utils/quick-add/dictation.js`). The normaliser re-picks the
  cards a short suit run names ("ATT42cc") when the first-as-written one is shown elsewhere, rules out a two-way size
  ("b40") the stacks or the big blind make impossible, gives "everyone 20k" to every dealt seat (`allStacks`), and
  `parseStakes` reads stakes with words around them ("1/2k bba", "NL200"). **Typed cards win** (2026-11-19, the owner's "QQJ4shsh" and
  "AQ5hch" came back Qd Qs Jh 4h and Ac Qh 5s: the model turned the letters into counts): `normalizeDraft(draft, { text })`
  reads every card token of a typed description in code (`cardsAsTyped`) and a holding or a street's board with those
  ranks takes its suits; "AAK5ssxx" is As Ax Ks 5x (`parseCards`). An x is a suit those cards do not name, and no
  two x's of one token share a suit (owner, 2026-12-04: "J44hxx" means "the suits of the 44 are not hearts … it needs to
  not change the texture of the board"): a suit the model gave that the letters rule out is dropped. **Every card
  whose suit was not given gets one that makes no flush or flush draw** where the deck allows (owner, same day: "That's
  true for any card with an unknown suit"; `pickSuits`, `fewest`): a board card the suit least on the board at its
  street, then at each later street, then least in any one hand ("J44hxx" with a turn 9c is Jh 4s 4d); a hole card a
  suit its holding does not have, then least on the board from the flop on; a later run's card likewise on its own
  board; a stud card the suit least among its player's cards (`studSuits`, stud was left unfilled before); and a card an
  answer gives by rank alone the same way (`normalizeHand(…, { fillSuits: true })` in `answerGap`). **A hand run twice or three times is stored**
  (`runs`, `runsFrom` = the street after the last action, a later run's cards as `board2`/`board3`); a run's card nobody
  named ("brick brick") is dealt face down on the felt (`runRows` in `poker-engine.js`); a later run's row holds only its
  own cards, under run 1's, and each run's winner tag sits beside its cards, never on a card or a seat (`placeRunTags`);
  the game pill does not say "Run twice". **A cash game's third stake is its straddle** (owner, 2026-11-20: "2/2/5 here
  clearly means a 5 straddle"; `stakesStraddle`): `blinds.straddleAmount` when it is not twice the big blind, in links as
  `!u@5`, priced by `getStraddles` / `betting.js straddles()` (each straddle after it doubles), the export and the
  PokerStars import alike. **The hero's name is typed over in the summary** (owner, 2026-12-03: "Need to be able to easily
  change the hero name in a typed/spoken hand"; `NameField` in QuickAddView.jsx, `quick-add-name.css`): its last row, Your
  name, is an input (tap, it is selected, type, Enter; Escape puts it back; 20 characters; a name another seat has is
  refused). The name is kept on the device (`localStorage.quickAddHeroName`, cleared when it is the account's own) and is
  the next parse's `heroName` hint, so a hand that never names the hero gives them it. The same name is a field above
  Describe the hand (owner, 2026-12-08: "in the type a hand section we need to add a field for hero's name";
  `#qa-describe-name`, styles in `quick-add-name.css`): filled with the kept name, else the account's, sent as the hint,
  and the read hand's hero takes it over whatever the parse called them (`nameHero` in `utils/quick-add/seats.js`, not when
  another seat has that name or the hand has no hero; `quick-add-hero-name.test.mjs` in `npm test`). **A seat that only folded is
  never left without a stack** (owner, 2026-12-03: "make them the same as the effective stack"; `stackRules` in
  `utils/quick-add/rules-setup.js`): once every stack in the pot is known, the folders take the effective stack (the
  hero's against the deepest opponent in the pot, the smaller; with no hero, the second deepest), an `auto` gap applied
  without asking and said in the chat ("Filled in: Alex and Ben at the effective stack (10,000)"); "Leave them blank" is
  gone. **Where the hand was played** (owner, same day: "Add 'where was this hand played' if it isn't in the write up,
  and use the same auto populate"): the parse reads a named room, series or site into `hand.quickAdd.place`
  (`record_hand`'s `place`), which quick add finds among the player's events and the rooms (`placeEvent` in
  `utils/room-search.js`, a cash hand's among the rooms only) and writes as the hand's `event`, as the replayer setup's
  Room or event row does; with none named, "Where was this hand played?" is asked once the replay has what it needs
  (`PlaceQuestion`: the row's own offers as chips, a search box whose Use takes the first, Skip writing `event: null`),
  and the summary's Played at row asks again (Keep, No room).
- **Hands said on the Apple Watch** (owner, 2026-11-19: "Apple Watch: dictation through quick add"; `lib/watch.js`,
  `npm run test:watch`): the Watch app (`ios/App/FuturegameWatch/`, a synced folder like the widget's; embedded in the
  iOS app only) pairs by a six-digit code typed into Settings › Apple Watch (`AppleWatchSection`), never a password:
  `POST /api/watch/pair` → the code, `POST /api/watch/pair/claim` (quick add's admins) → the Watch's next poll of
  `GET /api/watch/pair/:id` gets its `fgw_` token once. That token opens `/api/watch/*` only, is stored hashed
  (`watch_tokens`), and Unpair (either side) ends it. A hand said there (`TextFieldLink`, the system's dictation) goes
  to `POST /api/watch/hands`, is kept in `quick_add_inbox` at once and read by quick add as speech (25 s budget); the
  Watch is told the game, the cards and how many questions are left (the client's `findGaps`, loaded by the server).
  Hands › From your Watch (`FromYourWatch`) opens each in Quick Add (`seed`), and saving or Discard marks it done.
  The Mac checks a native change before master: `.github/workflows/ios-build-check.yml` runs
  `ios-testflight.sh --archive-only` (signed, not uploaded) on any branch.
- **Friends' breaks against yours** (owner, 2026-11-19: "show connected friends' breaks/dinner breaks and how they
  align"; `utils/break-align.js`, `npm test`): Home's Friends section (an Edit home option, off by default) asks the
  room clock of each event a friend is playing (their live update today) and says their next break against yours on
  the name line ("break 6:40 PM, with yours", "dinner 7:45 PM, 45 min with yours", "on break, 9 min left"), then
  draws a timeline of the next 3 to 6 hours: you on top, a dinner break (45 minutes or more; no room names one)
  outlined, the time shared with you filled. WSOP+ gives every break ahead with its length (`breaks`, `breakMins` in
  `lib/wsop-live-clocks.js`); PokerAtlas and Bravo give only when the next one starts, drawn as a mark, its length
  never guessed. The admin demo states (D) show it with made-up friends.
  Social shows the same timeline at the top of Connections and a "Next break" row on a playing friend's card
  (owner, 2026-11-19: "Add the breaks timeline to Social too"); both use `components/FriendsBreaks.jsx`
  (`useFriendsBreaks`, `BreaksTimeline`), Social asking your own event's clock from your latest live update.
- **Growth measurement** (launch plan, action 5; `lib/growth.js`): `growth_events` (`signup` with its
  source: the browser's first touch from futurega.me/live `?ct=`, the web app's `?src=`, the platform and
  the sign-up form's "How did you hear about us?"; `activated` = the first event saved to My Schedule,
  once) and `user_days` (an account active that UTC day, written by `authenticateToken`). The weekly
  cohort report (sign-ups, activated within 7 days, D7, D30, by source) is `GET /api/admin/growth`
  (app admins). No SDK, no ATT prompt. Test: `npm run test:growth`.
  **The Monday scorecard** (launch plan v2 §7 and §12; `scorecard` / `setSpend` in `lib/growth.js`, Admin's
  `GrowthScorecard.jsx`): last week's new accounts and organic share, each cohort figure from the newest week old
  enough to have it, against the day-90 KPIs (statuses from launch day), and the cost per activated paid account
  from the weekly ad spend entered per channel (`growth_spend`, `PUT /api/admin/growth/spend`).
  **Install attribution and the ratings prompt on the iPhone** (handoff #279, 2026-11-30; `utils/attribution.js`,
  `attribution.test.mjs` in `npm test`): the app's `Attribution` plugin gives AdServices' token, posted once a device to
  `/api/growth/apple-ads` after sign-in within the token's day, and sets the install's SKAdNetwork conversion value at
  each milestone of its first 48 hours (`noteInstallMoment`: open, account, setup, save, social, result; fine bits +1 +2
  +4 +8 +16 +32, coarse low / medium / high), sent only when it rises. `InAppReview` answers `utils/review-prompt.js`.
  Info.plist names futurega.me for SKAdNetwork's and AdAttributionKit's postback copies. AdAttributionKit's own
  conversion call waits: the framework exists from iOS 17.4 and the app supports iOS 15. The plugins are on master
  since 30 Nov (`launch-native` merged after the Mac's build check passed); a build before that has none, and the web
  half does nothing there.
- **The Features catalogue, built** (owner picks 2026-11-11: every one of `docs/catalogues/features` but 3, 6, 7,
  24, 28 and 50). Server modules are registered in ONE place, `lib/feature-mounts.js` (`init` at load, `migrateAll`
  in initDatabase AND again at boot, after every late table exists, `mountAll` beside the MCP endpoint);
  `USER_TABLES` there is what an account deletion also clears. What a later change has to keep:
  - **Pushes to any player** (39, `lib/player-push.js`): `sendPushToUser` is `features.push.send(userId, kind, …)`,
    switched per kind in Settings › Notifications (`notification_prefs`; `group:<id>` = off mutes one group),
    de-duplicated and capped per day (`player_push_log`). Gated like the backer side: on where RENDER is set,
    `PLAYER_DELIVERY=1|0` overrides; every boot logs `[push] player delivery is ON|OFF`. A scratch server never
    pushes. `features.notify()` = a bell line (`lib/notices.js`, the bell's `notices`) plus that push.
  - **Blocks** (38, `lib/safety.js`): every check is EITHER way (`blockSet`, `isBlocked`). A block ends the
    connection; search, requests, swap offers, a group's feed and schedule, hand shares and replies leave the other
    out; a refused request answers as sent (they are not told). Reports go to Admin's inbox (`AdminInbox.jsx`) with
    Remove; group messages carry their `id` now (also on SSE).
  - **Sessions** (42, `lib/account-security.js`): login and register issue `issueSession` (a `user_sessions` row,
    `sid` in the JWT); `sessionRefusal` refuses a revoked sid. Password change and Sign out others bump
    `token_version` and return the device a fresh token (`onToken` / `replaceToken`). Email changes wait for the
    link sent to the new address (`email_changes`).
  - **Links**: `/i/<token>` invites (37/36; sign-up connects, signed in sends a request; the QR is the same link),
    `/cal/<token>.ics` (1), `/t/<token>` the preparer's read-only tax year (19), `/p/<token>` a package (20; `PackagePage.jsx`, rendered alone
    by Root like the backer page and in its design since 2026-11-30: the offer in figures, the events, a labelled request priced
    as it is typed; `utils/package-page.js`, guard views `package-page*`). Each is
    its own revocable token table, noindex, no-store, never the share token or a JWT.
  - **Feed runs** (4, 8): `features.beforeFeedRun(db)` before, `afterFeedRun(db, snap, { carried, venues })` after,
    in BOTH the local ingest and production's feed-sync. A saved event's date/time/buy-in change or its second
    missed run (`event_feed_miss`) is an `event_changes` row, a bell line and a push; a new series at a followed
    room (`room_follows`) likewise. A same-day start moved under 15 minutes is a bell line only (Triton re-times
    flights by minutes on the day of play), and one event's changes in one run are ONE push per player
    (`noticesFor`: "Moved from <date>, <time> to <date>, <time>"); the bell keeps a line per change, since the
    card's Got it marks changes one at a time. Since the watcher keeps a moved event's key (2026-11-06), a move
    arrives here as a date/time change, not a 'gone'. `npm run test:event-changes`.
  - **Listed twice** (`lib/feed-duplicates.js`, owner 2026-11-15): after every production feed-sync, EVERY
    listed row from today on (feed, hand import or bridge; not Personal, not feed rows hidden as hand-import
    copies) is checked, and rows at one room (property, else series title), day, start and buy-in whose names
    agree once labels are set aside (`lib/feed-dedupe.js` `nameSig`: "TORSE (2 Day)" = "TORSE"; flight letter
    and restart day still separate) are counted (the reply's `duplicates`, logged here as "N listed twice") and
    a group not seen before pages the admin once (`feed_dup_alerts`). It exists for what the watcher's own
    check (`emit/duplicates.ts`) cannot see: a row production KEEPS because someone saved it. Feed rows only
    under identical names missed the owner's saved bridge "TORSE (2 Day)" beside the feed's "TORSE" (Dec 13).
  - **A saved bridge row moves to the feed's copy** (`supersedeBridges`, 2026-11-15): when the feed takes over
    a hand-added bridge series, each saved bridge row's references go to its ONE feed twin (`pickTwin`: same
    slot AND agreeing names), then the row is deleted with the rest; no single twin → kept, as before. Every
    twin choice that moves a save (this, `remapStaleReferences`, the hand-import dedupe) breaks a shared slot
    by name — Wynn runs TORSE and the Ladies Championship both at 11 AM for $1,100 on Dec 13.
  - **The backer page** (12, 21, 22, 23): `backer_page_options` per link (re-keyed on rotation via
    `TOKEN_COLUMNS`): coming-up (`feed.comingUp`, only when on, so the feed is otherwise byte for byte unchanged)
    and the sweat (`live.sweat`, chips only, only in the backer's action). `liveSession(..., { withRun })` keeps the
    run id off the default shape. The statement is built in the browser (`BackerExtras.jsx`).
  - **Hands** (26, 27, 29-32, 46): tags, annotations and the event live in the hand JSON (no schema change); a
    question link (`shared_hands.question_shorthand`, `stop_street`) gives the hand only to the stop until the
    viewer answers (`hand_answers`, one per account or device); `/api/replayer/import` reads PokerStars text with
    `lib/hh-import`; an outbox save carries `hand.clientId` and the server matches a retry to its hand.
    A note on a moment (29) is a quote bubble over the hero's hand on the felt (`MomentBubble`, placed by the replay;
    owner, 2026-11-28: "put it in a quote bubble above hero's hand"): the replay stops on it, and its play button
    carries on ("the hand should pause, and the note should have a continue symbol for the user to tap"); the moment
    play starts from never stops it again, and a drill or an export is never stopped. The game's label fades under it.
    It goes where it covers least ("Move this bubble to minimize collision with other elements, and take out the
    quotation marks"): up to 24g, 21g, 18g or 15g wide, anywhere along the row that keeps its tail on the hero's cards,
    scored by the area of the felt's pieces it would cover (the collision guard's; the game's label at a tenth).
    It answers its action ("Pause briefly between the last action before a note and the display of the note, so that
    it looks like a response"): unseen until the step's motion is over (`motion.extentMs()`) and 560ms more, then in
    from its tail (`data-shown`).
  - **Hide money** (44, `utils/hide-money.js`) masks text inside `[data-money-zone]` (Bankroll, Cash, Staking,
    Home's result, period and bankroll blocks, the trip card, the pay ladder). New money screens need the attribute.
  - **Native** (41, 43, 47, 10): `AppLockPlugin`, `AppleSignInPlugin`, `DeepLinksPlugin`, `LiveActivityPlugin`
    compiled in `AppDelegate.swift` and registered in `MainViewController`; entitlements gained Sign in with Apple
    and `applinks:futurega.me` (`/.well-known/apple-app-site-association` is served); Info.plist gained the Face ID
    reason and `NSSupportsLiveActivities`. The Live Activity's UI is the `FuturegameWidgetsExtension` target
    (`ios/App/FuturegameWidgets/`, a folder Xcode syncs: a file put there joins the target; added 2026-11-15, checked in
    the Simulator). It is embedded for iOS only (`platformFilter = ios`; the Mac app has no Live Activities), and its
    `CURRENT_PROJECT_VERSION` must equal the app's, because `ios-testflight.sh` bumps the build by replacing the app's
    value. It is drawn in the app's design scheme (owner, 2026-11-15): Home's playing card (the venue band, the event in
    the display face, three stat boxes) in the chosen theme's colours, which `utils/live-activity.js` resolves to hex and
    sends at the start with the band's colour and name (`strip`, `stripLabel`, `palette` on `PlayingAttributes`, in BOTH
    structs). The app's faces are bundled in the extension (`UIAppFonts`): a widget does not inherit its host's fonts.
    **A running cash session is on it too** (owner, 2026-11-18: "Live activity should reflect cash games too"), before a
    tournament run, as Home's cash card leads the carousel: `cashPlay` (`utils/live-activity.js`, `npm test`) sends
    `kind: "cash"` and the card's figures as text in the session's currency (`inPlay`, `stackText`, `stackLabel`,
    `result`, the "Since" line as `note`) with `startedAt`, from which the lock screen's Session clock counts up by itself
    (`Text(date, style: .timer)`). Every one is optional, in BOTH structs, so an older activity still decodes.
    **Its buttons, and pausing a cash session** (owner, 2026-11-29: "catching up on the things we're only partly doing like
    the Dynamic Island", after the Left Pocket comparison): on iOS 17 the expanded island and the lock screen carry a
    cash session's Pause or Resume, Rebuy (its first buy-in) and Stack, and a run's Stack and Re-enter (while another
    entry is open). Pause, Rebuy and Re-enter are `LiveActivityIntent`s (`IslandPauseIntent`, `IslandRebuyIntent`,
    `IslandReenterIntent`) declared in BOTH targets field for field: iOS runs the App target's copy in the app's process
    (`IslandActions`: futurega.me's own API, then the activity redrawn from the answer), the widget's perform does nothing.
    The token is handed over at the start (`setAuth`, `utils/live-activity.js`) into the Keychain
    (`IslandAuth`, readable after first unlock, never in the activity's data) and cleared at sign-out (`clearAuth`).
    Stack is a link, `futurega.me://dashboard?act=stack&s=` (or `&t=`), which App.jsx's link handler turns into Home's
    cash stack entry (`openCashStack`) or the run's update (`openLiveUpdate`). A cash session pauses on the server
    (`POST /api/cash-sessions/:id/pause|resume`, `paused_at` and `paused_secs`, added at boot by `ensurePauseColumns`
    from `lib/feature-mounts.js`); every hours figure leaves pauses out (the session's shape, the ledger, Bankroll's
    reports, a backer's notice, the owner API, `liveElapsed` for every clock), and Home's card and the live screen have
    Pause / Resume. The Mac compiles the native half (`ios-build-check`); the activity's new fields are optional.
    **The intent buttons are out of the island for now** (owner, 2026-12-04, on the phone: holding the island "opens the
    app anyway"): with any `Button(intent:)` the expanded island drew blank (the simulator's pictures of 30 Nov showed it
    first) and a long press opened the app. The island's `ActionRow` is `linksOnly`: Stack, and Open (Home) for a run not
    started; the lock screen keeps every button (they drew on the owner's phone). To be debugged on a branch with
    `island-shots`. **The lock screen's card fits 160 points** (iOS clips a taller one top and bottom; the owner's photo
    the same night lost the top of the band at about 180): with the button row it is `tight` (a band of 18, the cash
    card's "Since" beside its name, a tournament's name on one line and its late reg and note on one line, 6-8 gaps,
    28-point buttons); the budget is in the comment over `LockScreenCard`.
    **An ended activity goes at once** (owner, 2026-12-04: "Live activity isn't closing when a live cash session is
    ended"): the plugin's `end` is `.immediate` (`.default` kept it on the lock screen up to four hours, its clock still
    counting); `syncLiveActivity` ends one after a relaunch too (`running` is unknown until this launch starts or ends
    one) and runs its calls in order; a lock-screen Pause or Rebuy on a session ended elsewhere (a 409 with no session)
    ends its card (`IslandActions.endCash`).
    **Its pictures** (owner, 2026-11-30): the build check photographs the activity as iOS draws it, in the simulator
    (`scripts/island-shots.sh`, artifact `island-shots`, not a gate): the Debug app starts a made-up one at launch
    (`FG_ISLAND_DEMO=cash|paused|tournament|closed`, `IslandDemo`, no account), the script backgrounds it for the compact
    island, and the app's alert from the background shows the expanded island (a phone with one) or the lock screen's
    card as a banner (one without; the simulator has no lock a script can press).
    **A run waiting** (owner, 2026-11-30: "start the live activity when the event starts, with a button to indicate
    when the user starts playing, along with the current clock and starting stack/bb conversion"): with no run or cash
    session going, Home starts the activity for the next saved event from an hour before its start until its late
    registration closes (`waiting`, `startsAt` in BOTH structs): its start counting down ("Starts in"), then the room's
    clock or Home's estimate, the starting stack over its big blinds, and one button, I'm playing (`IslandStartIntent`:
    a live update at the starting stack with play started now, as Start Event posts; the activity then shows the run).
    Only while the app is open: starting one with the app closed would need push-to-start (APNs, iOS 17.2), not built.
    The build check photographs it (`FG_ISLAND_DEMO=waiting`).
    Android links need `ANDROID_CERT_SHA256`.
    **The safe area comes from the app** (owner, 2026-11-27, a hand link opened in the app: "why is it so high"): on the
    page a link reloads to, env(safe-area-inset-*) came back 0 (the replay under the clock, its buttons on the home bar).
    `SafeAreaPlugin` (AppDelegate.swift) gives the window's insets and tells of every change; `utils/native-insets.js`
    writes them over `--sa-t` / `--sa-b` / `--sa-l` / `--sa-r` (a side the window says is 0 stays env()'s), so every
    inset in the CSS goes through those four, never env() itself.
    **The in-app link check** (`scripts/app-link-check.sh`, on the Mac): builds the app (Debug, simulator), opens a
    hand link in it cold and warm (`FG_OPEN_URL` / `FG_OPEN_URL_LATER`, Debug only) and fails on any piece of the
    replay under the clock, on the home bar or off the screen, judged by the page's own report against the window's
    insets (`?probe=layout`, `utils/layout-probe.js`, read by `scripts/check-app-link-log.py`). The Windows guards set
    the inset, so they cannot see a page iOS gave none. **Every TestFlight upload runs it first** on one phone
    (`ios-testflight.yml`, and `ios-build-check.yml`; a failure stops the job before signing; `client_payload.skip_link_check:
    true` skips it for one dispatch, for futurega.me down); `app-link-check.yml` runs three phones on demand:
    `gh api repos/ethanibennett/futuregame-scheduler/dispatches -f event_type=app-link-check -F "client_payload[ref]=$(git rev-parse HEAD)"`
    (a full SHA: "master" right after a push checked out the commit before it).
    Its first runs found a hand link reading "This hand link doesn't open" while futurega.me redeployed (a deploy
    refuses requests for well over 15 s: Render cannot run two copies of a service with a disk). `utils/hand-link-fetch.js`
    asks again for about two minutes on no answer, a 12 s silence, 429 or 5xx, the page saying "Opening the hand:
    futurega.me is restarting" from the second refusal; only the server saying there is no such hand (404, 410, 400,
    JSON without one) is "doesn't open", and two minutes unanswered is "futurega.me didn't answer" with Try again.
  - Tests: `npm run test:features-social` (ports 4750-4759), and `game-rules`, `odds`, `plans-in-common` in
    `test:utils`. Catalogue figures (ICM, the PLO 8/b odds) are held by `odds.test.mjs`.

## Hazards
- ⚠️ **Junction hazard**: checking out any pre-carve branch (e.g. `wip/windows-mtt-feed`)
  materializes tracked `solver/` files THROUGH the junction and clobbers
  `D:\projects\futuregame-solver`'s working tree on switch-back. Use `git worktree` for
  old branches. Recovery: `git -C D:\projects\futuregame-solver checkout -- .`, then
  `New-Item -ItemType Junction -Path D:\projects\scheduler\solver -Target D:\projects\futuregame-solver\solver`.
- `poker-tournaments.db` is untracked runtime state owned by the pm2 app. Never commit it.
- ⚠️ **Scratch servers leak.** Every server test and guard run boots its own `server.js -r
  ./test/stub-solver-preload.js`; an agent cut off mid-run, a shell job killed at its time limit, or a
  test that dies before its teardown leaves that copy running, each holding a whole DB in memory. On
  2026-10-14, 53 of them had piled up (RAM at 86%), which made later guards crash and re-run. **After any
  test or guard work, kill them** (the pm2 app is never started with the stub, so it is untouched):

  **PC (PowerShell):**
  ```bash
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'stub-solver-preload' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  ```
  With several sessions on this box, one of those servers may be ANOTHER session's, still in use: check its parent
  process before killing it. `test/helpers/scratch-server.js` `freePort` probes 0.0.0.0 and [::] as well as 127.0.0.1
  (since 2026-11-22; [::] since 2026-11-26): Windows let a probe of 127.0.0.1 bind a port another session's server held on
  0.0.0.0 or [::] (the tables service listens there), and the test's requests then reached that other server.
- The MTT-feed mirror reconciles deletions: the push carries `feedVenues` (the series we
  still hold) and the receiver prunes feed rows outside it. Pruning **never** touches a row
  referenced by `user_schedules`, `tracking_entries`, `live_updates`, `schedule_conditions`,
  `backer_event_*` or `swap_suggestions` — a series leaving the window usually means it
  ENDED, and those are exactly the events someone has results for. Prune is skipped
  entirely unless the push actually upserted rows, so a malformed payload can't empty
  production. **An event stays in the Schedule for 14 days after its date, then falls out**
  (owner, 2026-10-23; `lib/feed-prune.js` `retainsPastFeedRow`, used by both prunes): the
  watcher emits an event for only ~30 h after its start, so until then every event vanished
  the morning after it ran, clocks still going. Today's and future rows the feed dropped are
  still pruned at once. `npm run test:feed-prune`.
- Console/dashboard code was stripped (PR #44, 2026-08-10) — don't re-add console routes
  here; that's the wsop-console repo's job.

## The suite (each repo's CLAUDE.md is its handoff — open a session in that directory)
| Project | Windows home | Repo |
|---|---|---|
| scheduler (this) | `D:\projects\scheduler` | futuregame-scheduler |
| solver | `D:\projects\futuregame-solver` (grind runs in the WSL twin) | futuregame-solver |
| cash watcher | `D:\projects\cash-game-watcher` | cash-game-watcher |
| mtt watcher | `D:\projects\mtt-series-watcher` | mtt-series-watcher |
| dashboard | `D:\projects\wsop-console` (prod on Render + WSL standby) | wsop-console |
| online watcher | `D:\projects\online-poker-watcher` | not yet on GitHub (pm2: `online-poker-watcher`) |

The Mac is the Xcode build node (iOS/Watch/screensaver) — see `docs/mac-build.md`.
Ship the app with `./scripts/ios-testflight.sh` there. (The old `deploy.sh`, which also pushed
master and synced the prod DB, is deleted: a push to master deploys Render.)

### Working from the Mac without the Mac mattering
The Mac SSHes into this box over Tailscale (`ethans-macbook-pro` 100.108.175.125
→ `ethanibennett-windows11` 100.69.155.34) and is **only a terminal** — every
pm2 service, the DB and all web deploys run here regardless of whether it is
awake. The one thing that used to die with the connection was the interactive
Claude Code process, because it was a child of the SSH session.

**Every session must start inside tmux.** A session started outside it dies
with the SSH connection, which is why a Remote Control session list is mostly
`offline` — Remote Control can reach a session, it cannot keep one alive. The
tmux server daemonizes (measured: PPID 1), so a sleeping Mac only detaches the
view. Verified on this box: a session survived 37 hours of sleeps and lid
closes.

The Mac's `~/.ssh/config` does it, one block for every project, because
`RemoteCommand` expands `%n` to the alias you typed and that becomes the tmux
session name:
```
Host sched solver cash mtt dash
    HostName ethanibennett-windows11.taileddf2e.ts.net
    User ethan
    IdentityFile ~/.ssh/id_ed25519_win
    IdentitiesOnly yes
    RequestTTY force
    RemoteCommand C:/msys64/usr/bin/bash.exe -l /d/projects/scheduler/scripts/ssh-tmux.sh %n
    ServerAliveInterval 30
    ServerAliveCountMax 6
    TCPKeepAlive yes
```
`ssh sched` creates or reattaches; `-A` covers both. `scripts/ssh-tmux.sh` wraps the
attach in `script` because Windows' sshd runs the command through PowerShell (its
DefaultShell), which hands MSYS2 a console instead of a pty, so a bare `tmux attach`
fails "open terminal failed: not a terminal" (2026-10-07; the alias had drifted to a
WSL Ubuntu tmux with no Claude in it). Forward slashes in the path on purpose: the
quoting layers between the Mac and PowerShell eat backslashes. Keep a plain `Host win`
with neither `RequestTTY` nor `RemoteCommand`, because `RemoteCommand` breaks
`scp` (or pass `-o RemoteCommand=none`).

Day to day none of that is typed: the sessions stay up, so the Mac app, the
phone and claude.ai reach them directly. SSH is only the bootstrap. A drop
still loses whatever step was mid-flight — tmux keeps the process and
scrollback, it does not replay an interrupted tool call.

**Reboots** are the one thing tmux cannot survive, so `scripts/tmux-resurrect.sh`
rebuilds the five sessions at logon via Task Scheduler
`futuregame-tmux-resurrect` — the tmux half of what `futuregame-pm2-resurrect`
does for pm2. It cd's each session to its project and starts `claude`
(`START_CLAUDE=0` to get bare shells instead). The cd is sent as a KEYSTROKE
rather than passed as `tmux new-session -c`, because MSYS2's login shell sources
/etc/profile which cd's to $HOME a moment after the session starts and
overwrites it — the symptom is Claude opening on `C:\Users\ethan` and stopping
at a trust prompt.

MSYS2 exists **solely** to host tmux; the session still drives Windows-native
node, git, gh and pm2 (`/etc/profile.d/zz-windows-toolchain.sh` puts them on
MSYS2's deliberately-minimal PATH). tmux could not be dropped into Git Bash
instead: Git Bash ships msys-2.0.dll 3.3.6, MSYS2's tmux is built against 3.6.9,
and that runtime is not version-portable — replacing Git Bash's copy breaks Git
Bash. Pair it with `caffeinate -i ssh …` on the Mac, since not dropping beats
recovering.

### Cross-machine handoff
Claude Code sessions are per-machine and cannot message each other, so machines
coordinate through GitHub issues: `./scripts/handoff.sh`.
```bash
./scripts/handoff.sh inbox                        # open items for THIS machine
./scripts/handoff.sh send mac "Ship a build"      # ask the other side to do something
./scripts/handoff.sh read 42 / reply 42 "…" / done 42
```
Open issue = the other machine still owes you something; `done` closes it. **Check
`inbox` at the start of a session on either box.** Messages carry INTENT, not code —
code moves through commits, and the machine split stands: Windows owns the server,
DB and web deploys; the Mac only builds the app.
Pre-reorg session history: this repo's git log, plus the solver-era session log preserved
at `futuregame-solver/docs/legacy-scheduler-era-CLAUDE.md`.

## Quick start (dev)
```bash
npm install
cd vite-app && npm install && npm run build && cd ..
JWT_SECRET="dev-secret" PORT=3199 DB_PATH=./dev.db node server.js
```
`npm test` runs the server-free util tests (`test:utils`); `test:quick-add` the quick-add suites,
`gaps.test.mjs` among them (it holds quick add's copies of the replayer's game rules); `npm run smoke [origin]` is a
read-only check of a deploy (futurega.me by default). Each feature's own `test:*` is named beside it above.

## Conventions
- Event naming: WSOP style — NLH/PLO/HORSE abbreviations, no acronym periods, title case,
  "- Day 1"/"- Flight A" suffixes; include format only when distinctive ("7-Max", "Freezeout").
  Six-card PLO hi-lo is **"PLO6 8/b"**, never "Big Easy" (owner, 2026-10-14); keep "Big Easy" only as an
  input alias for old saved hands. "Big Easy Casino" is a venue and keeps its name.
- "Opponent" not "villain". Card notation `AhKs`, suits h/d/c/s, x = face-down.
- Dropdowns/panels use portals to document.body to escape stacking contexts.
- **Pills and buttons** (owner rule, 2026-10-10): the CONTAINER sits on the grid (whole g × whole
  r, edges on grid lines); the LABEL inside is centred vertically and horizontally, ignoring the
  grid — no baseline seating, text-box-trim or metric nudges inside a control. Every other piece of
  text still seats its baseline on an r-line. The tools (top of the Pills-and-buttons block in
  `styles.css`): `.ctl` flex-centres a control; a label in the display face takes `.ctl-cap` (the
  one trim allowed inside a control — Baskerville's line box is not centred on its capitals, so it
  CENTRES, never seats); a content-sized pill (a username, a count) takes class `snap-g`
  (`snap-g-centred` when centred in its parent), which `utils/grid-snap.js` rounds up to whole g.
  Guard: `npm run check:controls` (WebKit, phone + desktop; `CHECK_BASE_URL` / `CHECK_TOKEN_FILE`
  to aim it at a scratch server) measures every control's box against the grid and its label's
  ink centre against the box's (0.75px); run it before deploying any control change.
  **Font metrics must match across platforms** (2026-10-11): Univers shipped with hhea
  ascent/descent 724/276 but OS/2 win ~969/250. Apple (Safari, iOS, the Mac app) builds line
  boxes from hhea, WebKit on Windows (where the guards run) from win — so every centred label
  passed the guard and sat ~14% of its font size high on the owner's devices. The font files
  now carry hhea == typo == win with no line gap; `npm run check:fonts`
  (scripts/check-font-metrics.py, fontTools) fails if any shipped font diverges. Any new or
  replaced font must pass it, and bump the `?v=` on its `@font-face` URL.
- **Clipped text guard**: `npm run check:clipping` (WebKit, phone + desktop) fails on any glyph cut
  off by a clipping ancestor — the descender bug that kept recurring. Text that truncates must
  get its painted room from padding cancelled by an equal negative margin (or a clip-path that
  reaches below the box), never from `overflow-x: clip; overflow-y: visible`, which WebKit
  clips on both axes. Run it before deploying any change to card or list text.
- **Replayer motion is springs**: the flop deal and spread, the turn/river landing, wagers
  pushed out and swept in, and the pot shipped to the winner run on ONE spring family (the
  launch ads' Remotion numbers): `vite-app/src/utils/spring.js` (pure, `npm run test:springs`)
  and `replayer-motion.js` (the registry and the moments). They play as Web Animations on
  transform/opacity, computed once per moment. `localStorage.replayerSprings` unset is Set B
  "snappy" (the default, owner 2026-10-13); '1' Set A, '2' Set B, '0' the old code paths. On screen every
  moment and the autoplay tempo run at `REPLAYER_PACE` (spring.js, 0.65 since 2026-11-19, owner: "still too violent";
  0.8 from 2026-11-13, "very chaotic"; set B's fades are 120-140ms since 2026-11-21 (60-70 before), its stiffness 420, its landing squash and chip stretch halved, and the
  turn's crossfade rings live in the plaques, `.replayer-turn-ring.is-in-plaque`);
  exports keep their own rate. Exports
  seek them frame by frame (the bet push-outs export settled). Work a moment builds after its press
  belongs to that moment's generation (`MotionRegistry.defer`); `scripts/check-replayer-ship-once.mjs`
  guards the Back/Forward double ship.
  Before/after video: `scripts/capture-replayer-motion.mjs` + `compare-replayer-motion.mjs`.
  See `docs/replayer-springs.md`.
  **The Replayer animations catalogue, built** (owner picks 2026-11-11, `docs/catalogues/replayer-animations`; every pick
  but 34, 37 and 39, with 41, 44 and 45 in part): the cards' moments are `utils/replayer-card-moments.js`, which cards
  play is `utils/replayer-reading.js` (`npm test`), the rest is HandReplayerView's moments effect, blocks (5)-(8).
  What a later change has to keep:
  - **A card's pose is a state** (`data-pose` on the card: up, up-half, down, down-half, dead; the CSS `translate`
    property, so it composes with a fan's own transform): the tabled leader, a counterfeit, the winning five, a hi-lo
    pot's halves, a badugi's dead card, the rank two lows part on. The registry keys a motion per element AND kind
    (`run(el, { key, property: 'individual' })`), so a card can turn over (transform) while it lifts (translate).
    **No card slides at the showdown to say which cards play** (owner, 2026-11-15 and 2026-11-20: "stop sliding any
    cards at showdown to indicate which ones play"): `SHOWDOWN_SLIDES` is off, which holds back the tabled leader, the
    hero's made hand lifting in a decided run-out, the winning five, a hi-lo pot's halves, a badugi's dead card and
    stud's five that play rising; dimming is not a slide and stays. A stud opponent's shown hand keeps the slots it was
    dealt to, the `h7 h2 h1 door` form included.
  - **The pot's FIGURE counts every chip put in** (owner, 2026-11-15: "the pot should not be zero at this point";
    `potCommitted`), the wagers still in front of the seats included: a raise to 80,000 over 20,000/40,000 blinds reads
    140,000. The PILE above it draws only what is in the middle (`potBase` / `shownPot`: under springs the posted blinds
    stand on the felt as wagers until the first sweep), so a sweep moves chips without changing the figure. Don't name
    a component-level value `potFigure`: the moments effect has a local of that name (the pot's element), and shadowing
    it put the replay in a temporal dead zone. `displayPot` (pot odds, a pot-sized bet, the equity) is unchanged. At a
    result the figure is the contested pot and counts down and goes (`is-emptied`); the ship goes in waves from
    `potAwards.parts` (non-enumerable: every reader sees seat -> amount).
  - **Nothing on the felt may touch what it does not belong to** (owner, 2026-11-15: "We really need to figure out how
    to prevent these collisions"): `npm run check:replayer-collisions` (ports 4890-4899) walks corpus hands, every seat
    renamed long, step by step at 375/402/430 portrait and 1440/1728 desktop, and fails on any two pieces that overlap
    (a seat's plaque, cards, action label, wager, readout, draw run, button; the pot, its row of main and side pots and
    a split's shares, pill by pill; the board, the game pill), except a seat's cards under its own plaque and its action
    label (or a readout with no cloth) on its cards' bodies, never on a face-up card's rank (the guard's `index`: the
    top third of its left 30%, turned with the card); the watermark's ink is held against the game pill and the pot only.
    Every piece is also held against what can be seen ("edge": the screen's sides, and the table slot's foot, which
    clips just above the street track). `--insets "59,34" --admin` lays the page out as the app on an iPhone (safe areas,
    and the admin row under the transport, which takes table height): run it at 402x874 and 440x956 too (owner,
    2026-11-17, "Bottom part of hero is cut off", a draw game's run and hand name under the bottom plaque past the clip).
    `--flat` lays the cards flat (Splay off), where a stud row is at its widest: every card, backs included, shows 0.4
    of itself (owner, 2026-11-28: "With splay turned off, opponents cards are overlapping too much"; the backs had
    tucked to 0.15). Run it after any change to the felt, and alone: two at once can land on one scratch server (a --build run measured
    the other's build). `--json <file>` writes every collision (kind, hand, step, pieces). It runs under Reduce Motion,
    where the replay keeps fades and colours but no transition of a place (`.replayer-replay *` `transition-property`):
    a 1 ms or 140 ms transition on margins or left/top let every layout effect below read a piece back where it had
    been and move it again, a readout further off the felt each render (2026-11-16).
    **The placement order** (HandReplayerView's layout effects, after the board's and before the moments effect, which
    reads the wagers where they rest), the middle of the felt first, then what belongs to a seat, all round the game
    pill, which **stays where it is for the whole hand** (owner, 2026-12-03: "This variant pill should stay static
    throughout a hand replay"; `placePill`, `pillFitRef`): one place a hand at each size of table, its own (a hand that
    ends on two or three boards takes the lower one from the first step, the table's `data-boards`) unless a plaque,
    a seat's cards, the board, the pot's figure or the wordmark and logo stand there, then the nearest clear spot up or
    down; never moved for a step after that. Every pass below keeps off it (`PILL_LINES` in its list), and the rows
    under the board hang under the pill where they would meet it (board, pill, rows, as stud's always have); where
    there is no room there either (a split's shares at an eight- to ten-seat showdown on a landscape table), the rows
    keep their place and the pill fades out where it stands for that step (`data-under-rows`, as under a note).
    `check:replayer-collisions` fails a hand whose pill is not where its first step had it, and counts those fades.
    The phone-on-its-side foot measures the bottom seat's stand-in readout at every step, a real one beside it, so the
    table does not grow at a showdown whose readout is shorter (it did, moving everything). Until then the pill was
    placed last, moved each step off whatever had landed on it and faded out (`data-away`) where nothing was clear: on
    1,140 of 5,644 steps of the guard's walk, side pots' rows and wagers most of them:
    0. on the phone, the table's foot (`placeTableFoot`): the bottom seat's fullest stack (plaque, draw run, hand name,
       the dealer button; invisible stand-ins where the step has none, so it is one answer for the whole hand) must end
       0.5r above the slot's clip, and the table gives up exactly what that needs (inline height, `100cqh -
       var(--subrow) * N`). A phone on its side too (2026-12-02; not a desktop window, whose landscape height is sized to
       its ink): `min(96cqh, 96cqw / 1.75) - var(--subrow) * N`, its top kept where centring put it (`align-self:
       flex-start` and that margin), N solved from how far the stack's foot moves per r, measured (a 2-7 TD table gives
       up 13% of its height at 874x402, a ten-seat hold'em one 3%). There the table's head comes down too, its foot
       kept, where the replay's own buttons over its corners (Notes, Note here, Tags; the table-settings button) meet a
       seat (owner, 2026-12-02, an iPhone SE on its side: "Shrink the table", over moving them to the bottom bar, which
       has room for two at most at 667 wide): a seat counts where its plaque or cards are under a button, reaching up to
       its cards' top less an action label's height and r/4. Worked out once a hand at each slot size and count of
       buttons (`headFitRef`), so it never changes mid-hand: at 667x375 a ten-seat table gives up 24% with all three
       buttons, at 874x402 20% (Tags reaches the top-left seat); none with two buttons at 812 wide and up;
    1. a seat's cards on the screen by the fanned cards' own extent, not the row's box, the WHOLE SEAT moving in so the
       cards stay centred on its plaque (owner, 2026-11-28: "Why aren't this player's cards centered on the box"; a margin
       on `.replayer-seat`: sliding the row alone left a five-card fan up to 0.96g off its plaque), measured where every card
       comes to REST (`atRest`: each animation on the row jumped to its end for the measurement and put back; owner,
       2026-11-23, "Chino's whole hand jumps sideways when he gets his 7th street card": measured mid-slide, the shift
       was put right a second later in one 3px step), a change at the same table size gliding with the fan's slide
       (`glideRow`), and, with each card where its pose leaves it (a played card rises 1r), off the
       replay's buttons above the felt (`placeCardRows`); the dealer button on its plaque's other lower corner when the
       one facing the middle touches what is not its seat's (`data-flip`);
    2. the pot 0.5r clear of the board, and the rows under the board 0.75r under it and 0.5r apart; a row that would
       reach a side seat's plaque, cards or labels wraps, centred, to the band between them (never round a readout);
    3. an action label on one of its own ranks sinks to clear it while that keeps it off the player's name, else goes
       ABOVE its cards (its foot r/4 over the fan's top, raised g/2 at a time past anything there, `data-spot="above"`);
       one whose foot reaches the name (440 wide, past the 430 where the screen's g stops growing) is lifted off it, or
       above the cards if the lift would cover a rank. Beside the plaque only where there is no felt above the cards
       (owner, 2026-11-27: "Why is bring in off to the side, I thought we went over this like a thousand fucking times");
    4. keepHandNamesOn: a readout that lands on anything (other seats' pieces, the felt, a readout placed before it or
       where a later one stands) tries above its own cards, centred on the plaque (owner, 2026-11-27, of a stud "Pair of
       3s acts first" beside the hero: "And here too"), then beside its plaque (the side facing the middle, then the outer side), then under
       it on a grid shifted either way and down to 2g, nearest first; then all of those at the action label's size
       (`data-spot="small"`); then, a single line, on its own cards (`data-spot="cards"`). Measured at rest (layout box,
       fractional size), and kept for the step at that size of table (the desktop pane draws the table at 0 x 0 for
       its first commits, when nothing is placed);
    5. the wagers, from their usual spot, moved off their seat until there is cloth, along the line to the pot and up
       to 12r to either side, then round the spot every 15 degrees out to 16r, else the spot that covers least
       (left/top percentages, the form the push-out and the ghosts read).
    Each is decided in the commit, while cards deal and tuck and a folded plaque eases to 0.88; **the settle pass**
    (the effect after them) polls each frame, from two frames on, until no finite motion that moves anything runs on
    the page (fades, colours and a readout's own reveal do not count, so a readout takes its place before it shows;
    six seconds at most; and again when the table changes size), then places the button, the labels and the wagers
    again (the pill only if the table changed size), and any readout that now touches something; a wager it moves is moved in `prevWagersRef` too, the
    record the next sweep starts from. A label is the plaque's child,
    so its margins are divided by the plaque's scale. **g on the felt is the table's** (`.replayer-table > *`:
    `--gu: calc(100cqmin / 35)`), measured by `subrowPx`/`guPx` (a probe on the table): never
    `parseFloat(getPropertyValue('--gu'))`, which reads the unresolved text, NaN, and whose old fallback (the pane's
    width / 37) wrote every desktop margin at 57% of what was measured. Card faces carry `aspect-ratio: 180 / 252`
    (`.card-row img`): a face just turned up was laid out 3px wide until its image decoded, and a readout placed then
    went onto it.
  - **One press runs a decided board out** (14, `runOutTo`): all in, nothing left to act on, one board, springs on;
    Back still steps a street at a time. A hand opened on its first step plays its opening (antes, blinds, the dealer
    button); Play from the first step deals the hand first. Exports skip action moments and open on their title card.
  - **A beat between the betting and the next street** (owner, 2026-12-04: "There should be a small beat of time between
    the last betting action and the next street of a hand"): a street's press sweeps the bets in, and the board is
    dealt only once the last swept wager has landed in the pot plus `dealAfterSweep` (220ms at 1x, both spring sets;
    `dealAfterSweepAt` in utils/replayer-motion.js, beside `sweepLandsAt`, which the ship uses too). A run-out waits
    the same before its first street; autoplay adds it to the wait before the new street's first action. Nothing to
    sweep (checked round): the board goes out at once. Measured on NLH#4 at 1x: the flop showed 239ms after the press
    with the bets landing at 730ms; now the bets land at 725ms and the flop shows at 987ms.
  - Sampled figures (a stack counting down) are `MotionRegistry.sample`; under an export `seek()` places them.
- **No card moves up or down on its own** (owner, 2026-11-21: "cards in the replayer are STILL sliding up and down.
  STOP IT"): `CARD_LIFTS` and `RING_CLOSES` in HandReplayerView are off beside `SHOWDOWN_SLIDES` (no made-hand lift,
  door lift, turn-over rise, pat rap, thrown-card rise, run-twice row slide; no all-in ring closing, OUT only dims).
  **Every chip that comes out comes from under its seat** (owner, 2026-11-22: "When the chips come out for antes or bets,
  let's have them originate from behind the cards and seat box"): a new wager, a blind and a chip added to a wager start
  on the middle of their player's plaque, under the seats' level, and go back over the felt's pieces once clear of the
  plaque and the cards (`emergeTimes`; `seatCoverOf` names what covers and what must also be left: the action label, the
  button, a readout). A wager is lifted by a tick (`data-under`, `.replayer-bet-chip[data-under]` at `--z-strip`); an
  ante's or an added chip is a copy on `.replayer-fold-layer` handed to its sweep-layer copy two frames before it goes.
  Each fades in only while hidden (to `peek`), since the plaque is 0.93 opaque. Each chip's own turn (`pipShift`) is the
  random rotation the owner asked for (2026-11-13; "If they're already random no need to change anything", 2026-11-22).
  Showdown Equity is `computeOdds` on its worker,
  shown in the seat's readout while an all-in's cards are to come, never at the result.
  **The words on a seat fade, never slide** (owner, 2026-11-21: "Still some jittery shit on hero's seat box, and the fold
  action buttons should fade away, not violently disappear"): an action label fades in on its plaque; one the commit no
  longer draws (a street's, a seat's at the result) leaves as a plain copy drawn as it was, its plaque's 0.88, grey and
  0.85/0.4 included, fading where it stood (`labelsAway`, utils/replayer-card-moments.js; a clone with the label's class
  was an obstacle to every placement pass); a stale answer dims from where it rests; readouts, draw badges, ALL-IN to AT
  RISK and a run-out name's change crossfade in place. A label is keyed by its action's index, not the step (keyed by the
  step every label was re-made at every press). A readout's outgoing copy carries `data-ghost`, and every query for
  `.replayer-seat-hand-name` in a placement pass takes `:not([data-ghost])`: placeNames took the copy for a readout and
  moved the new name beside the plaque a moment after it showed.
  **Every animation smooth** (owner, 2026-11-21, of futurega.me/h/dSXeHmQt: "Every single animation should be ultra
  smooth"): nothing on the felt appears or goes in one frame, and no fade is shorter than ~120ms. Set B is k 420 (was
  640; the same damping ratios), its `appear` 120, `arrivalFade` and `labelFade` 140; the sweep rides the arm, not the
  hand (a swept wager crossed at 30px a frame); a new wager fades in as it leaves its plaque (`pushOut`); a stack's
  ALL-IN, AT RISK and OUT crossfade showing what was on screen; the winner's "+gain" fades beside the plaque; the pot is
  held at full from the result's press (`motion.potHoldKey`), since `.is-emptied` hid it for the frames before the ship
  was built. ⚠ The registry knows a motion by its key OBJECT: two `{ el, kind }` literals never replace each other, so
  to stop or replace one keep the key you ran it with. Also faded, not cut: a stale label replaced by its seat's next
  answer (crossfade), a draw game's thrown cards at the draw (`cardsAway`), and whatever leaves with no moment of its
  own (`LEAVERS`: a readout, the stud note, the pots' row, a split's shares, the pile) as a `data-ghost` copy in place;
  a pot pill new to the row fades in; a wager placeWagers moves glides there (`wagerSpotsRef`); a card turns over on an
  even ease over 2.2 beats (`turnMs`), and a dealt card rides the arm. The audit: `npm run check:replayer-smooth`
  (ports 4920-4929; `--shorthand` for a shared hand, `--ids` for corpus hands, `--strict` to fail): every piece's box
  and drawn opacity at 60fps, the press's animations held and sought together. It cannot hold a motion built after the
  press (the ship, a board that waits for a chip), so check those in real time; a fold's rotated copies still read as
  "appears ghost". A bettor's stack counts down from the figure it showed (owner, 2026-11-22: "Hero's seat box is STILL
  flickering"): `resyncDigits` puts React's figures back BEFORE a moment's writes and leaves a stack still counting alone
  (`motion.countingStacks`); after them, every bet showed the new figure for a frame, then the old, then counted. A
  run-out's name the result recolours (the gold "Wheel" taking a loser's red) crossfades from a copy in the colour it was
  shown in (`runNames` records it). A turn nobody takes (a street's last action, the result) fades its ring out on the
  plaque that had it, as a handover does (51b; it went off in a frame). The audit walks each hand twice: held, as above,
  plus `recolours` (a colour, ground or border, or a swap into another colour, in one frame); then in real time, every
  painted frame of every press, for `flashes text`, `flashes colour` and `flickers` (a value that changes and comes back
  within 12 frames), which only that pass can see: a stack's count is code writing digits, not an animation it can hold.
  A folded hand gathers and goes on `.replayer-fold-layer`, under every seat (z on the strip's level), so the cards slide
  together behind the plaque, never over it (owner, 2026-11-22; foldToStack, and a stud fold's down cards). The opening's
  ante chip is in its denomination's colour (`getChipBreakdown(ante)[0]`): with none it drew the text colour, a plain
  white disc. The winner's gold eases in over 200ms (it was most of the way in two frames).
  **A copy of a card is the card** (owner, 2026-11-29, of futurega.me/h/McanXfbU: "This hand has some flickering in the fg
  on the cards. NO FLICKERING, NO JITTERING, EVER"): the back's "fg" is its first background layer (`--back-fg`, Libre
  Baskerville 700 traced to outlines, 37.2% of the card's content box on the felt), never a `::before` of text: as text a
  fold's copies drew it a fifth smaller (they lie outside the seat's rules), a turn carried none of it, and faux-bold text
  was rasterised again as each motion began and ended. Every card copy is `box-sizing: border-box` at the card's laid-out
  size to the fraction of a pixel (`getComputedStyle`, never `offsetWidth` or the fan-tilted rect: a back is content-box with
  a border, and its copies were up to 2.5px larger) and starts with the box-shadow and filter its seat gave it (`ownLook`,
  `withBrightness`: an overlapped row's lit seam, a face's drop shadow), which the fold styles dim from. A chip coming out
  from under its seat is handed from its copy under the seats to the one over them only once it is whole as well as clear
  (`handAt`): two see-through copies stacked for the overlap's two frames drew it denser, then lighter. Measured with every
  animation paused at the frame the copies take over: the fold's crop matches the card's to anti-aliasing (17 to 74 of
  22,600 px, the largest 47 of 765). `check:replayer-smooth` reads the fold layer's copies, and judges copies stacked in one
  place by their combined opacity (the chip's two copies at its hand-over read as one).
  **A hand shown turns as one** (owner, 2026-11-30, of a pair of queens at an all in: "One of the QQ … is a little
  slow/flickery to arrive, can't have that"): a seat's cards turn face up together (HandReplayerView's 19 / 15, no
  `S.cardLag` between them; seats still follow one another), and every face the hand shows is decoded as the replay opens,
  the rest of the deck at idle (`warmFaces` in utils/card-faces.js), so no face reaches its half turn unpainted. The
  Saved Hands list's rows likewise (the owner's "top hand" was its first row: one queen's image ready a frame after the
  other): a row's cards wait unseen until all their faces are decoded, then fade in together (`FacesTogether`).
  **A face holds no text** (owner, 2026-12-01, "Not at all fixed", the same list on the iPhone: the Q of hearts with no
  rank, the Q of clubs in a fallback serif). Each rank was `<text>` in a font the SVG carried, and WebKit paints an SVG
  image before a font inside it is ready (decoding the image does not wait for it) and never paints it again. Every
  rank in `public/cards` is its glyph's outline now (Univers Condensed Bold at 78 units, where the text was; measured
  against the face as designed, 9 pixels of 2.4 million differ by more than a quarter), the slate faces' rank, X and ?
  likewise, and a face is half the size. `make-card-faces.mjs` warns on a face with text; `card-deck.test.mjs` fails one.
  Windows WebKit drew the old ranks in time, so the guards never saw it: judge a face change on the phone.
  **The opening builds the pot** (owner, 2026-11-22: "Build the pot starting with the ante and then the small and big
  blinds"): the figure and the pile start empty, take each ante as it lands, then each blind as its chips come to rest
  (`potTo` in the opening; the last step is `potCommitted`). `motion.potBuilding` keeps `resyncDigits` off the figure
  meanwhile (a commit with no moment put the whole pot back, so it read 5,000 from the first frame); the pile steps by
  `setPile(value, { fade })`, a stack leaving it fading out as a copy (`fadePileOut`'s `duration`) and a new or grown
  stack fading in over two beats.
  **A jump crossfades** (owner, 2026-11-22, of a recording stepping back from the hero's bet: "Jittery. Terrible."):
  Back, Start, End and a street's label (`crossfadeJump`, after `motion.finishAll()`) lay a still copy of the table as it
  stood (`.replayer-jump-veil`, animations and transitions off) over it, on the first flat ground behind it so it is
  opaque, at `--z-dealer` (over the table's pieces, under the settings button and `.replayer-under`, both 10). It holds
  until the new step is drawn and fades from the frame after that commit (started earlier, the 200ms commit ate most of
  it). Measured: the held copy is the screen it copied (PSNR 40.7 dB; slivers past the table's sides). The old rewind
  dip (everything on the felt to 0.45 and back) is off on the spring path. The copy takes no transform of its own: the
  desktop table is lifted by a translateY, and the copy (same class) placed at the lifted box was lifted again, 16.8px
  in the Hands pane, so every Back on desktop drew the table a step up (owner, 2026-11-22: "causes the table to jump").
  **The turn's blue glow** (owner, 2026-11-22: "THE PROBLEM IS THE BLUE GLOW", "abruptly pauses, dims, then pulses when
  the betting action happens"): every change of turn on a step forward is one path (HandReplayerView, `turnMoves`).
  Each drawn ring (`.replayer-turn-ring.is-in-plaque`) is replaced by one going on from the strength it shows NOW, so a
  seat that acts while its glow is still arriving leaves from there, not from full; a street's first to act gets the
  drawn ring too (it was a CSS transition). The arriving ring is not transient: the hand-over (`take`, retired by a newer
  change via `motion.turnGen`) removes it in the same task as the plaque takes its own ring (the registry's removal at
  finish and the tick's timer left frames with no ring, or two). The hero's own active edge is full aqua like the drawn
  ring (`.is-hero.active-turn:not(.ring-wait)`; it stayed at 0.5 and dimmed at the hand-over), and the CSS arrival pulse
  is off on the spring path. Measured every frame in WebKit (arrive, act, act mid-arrival, step back, street start): no
  glow on the table changes but continuously. Swiss draws no ring (its ink line marks the turn).
  A delayed flight that must not show before it leaves is unseen in its OWN style (inline opacity 0), not only by the
  animation's backwards fill: on the phone the opening's ante chip waited out the deal at full in front of the big
  blind (owner, 2026-11-22). A copy of a stack's words that hangs on the plaque takes the stack's type (`stackType`):
  in the plaque's own face the bust's AT RISK changed weight. The hero's net figure at the result is gone (owner,
  2026-11-22: "Get rid of the Baskerville net gain/loss").
  A side seat's wager sits 1g further out than the 0.6 of the way to the pot, left on the left, right on the right
  (portrait; owner, 2026-11-22), and placeWagers keeps a wager only r/4 off its own seat's dealer button (a whole r
  pushed the dealer seat's wager back in). check:replayer-collisions 0 in 7,055 steps after it. A seat is a side seat
  (a level wager) only when it is level with the middle of the table: within a quarter of the table's height of it in
  portrait (the long straight sides), an eighth in landscape (the middle of the round ends). Every seat where the rail
  turns walks toward the pot like the top and bottom seats (owner, 2026-11-22 and 2026-11-26: a corner's level wager sat
  beside its plaque by the rail; the 22 Nov rule, 1.25 times more across than up, had moved only the 8-max corners). Dead cards (stud, draw) are never on the felt (owner, 2026-11-22): every layout
  draws them in the strip at the table slot's foot (`.replayer-dead-strip`), landscape since that day.
  Also 2026-11-22 (owner): a stud hand stays centred on its plaque ("Hands are starting way off center": laid out for the
  final count it started 2 to 3 slots left) and slides to its new centre when a card comes (CardRow's fan slide); the
  slide is held at its first frame until frames flow again (two under 50ms apart, 250ms at most), since a stud street's
  commit and the frames after it run 200-600ms and a slide started in the commit was over by the first frame painted
  (it read as a jump); the hero's cards are 1.2 times the table's (`--seat-card-h`; not on a 9 or 10-seat phone) so its action label
  sits on them instead of beside the plaque, a fanned stud hand 1.6 on the phone (its tilted outer cards bring their indexes
  down to the label), but not with the splay off, where 1.2 keeps every bet on the cards (owner, 2026-11-22); in stud the rows (a split's shares, side pots) hang under the game pill, the
  pot above the watermark; the 6-max landscape side seats are 3 cells in (`SIDE_X`), on the felt's edge; a stud fold's
  down cards gather and shrink to nothing behind the plaque (`foldToStack`, target the plaque, `spin: 0`) while its up
  cards fly to the dead strip, the ghost dimming to the strip's opacity and handing over in one frame (`ghostsTo`
  `to.opacity`, `appearAt`); a split's share pills are solid gold with dark ink. A saved hand's built title is
  `[game] | [Walk/Limped/SRP/3BP…] | [MTT/Cash] | [blinds]` (`utils/hand-title.js`; 1K/2K in a tournament, a stud hand
  ante/bring-in/small/big), in Univers, renamed in place from the replay's header (`TitleEditor`); a share link carries the
  names entered (`n` part) and the title (`t` part), base64url JSON, read by marker.
- **Special showdowns** (owner, 2026-11-22: "special hand animations to play at showdown", "only when hero wins";
  `utils/showdown-specials.js` decides and simulates, `utils/showdown-moments.js` plays, `showdown-specials.css`; the
  catalogue of 40 ideas to pick from, each drawn from the real hand: `docs/catalogues/showdown-specials/`, https://claude.ai/artifact/MkvGpnepvimme8F7KKDCQn).
  Built: **the flush flood** ("a watermark-opacity flood of the suit symbol on the felt inside the rail, with simulated
  physics allowing them to bounce off of each other"). When the hero is paid with a high hand that is a flush (not a
  straight flush) and beats every hand shown (`showdownSpecial`; hi-lo: the high half), the suit pours onto the cloth a
  beat after the result's press, bounces off itself and the rail, piles, holds and fades (about 4 s). It is drawn INSIDE
  the felt label (`.replayer-flood`: clipped to the felt's corners, under its weave and vignette and every piece) in the
  watermark's ink at 0.2 (0.32 in an export). The physics is worked out in advance (`simulateFlood`: seeded by the hand,
  120 Hz, a symbol never moves 18px in a frame, a body at rest sleeps so a pile never shivers) and played as ONE registry
  entry, the flood's fade, whose extras are the symbols' keyframes: Back, a jump and an export seek it. It is built in
  the frame after the press (`motion.defer`), after the smooth audit's held pass has taken its animations, so that pass
  never holds it; `check-replayer-smooth` reads it (kind `flood`) in its real-time pass, and both replayer guards take
  `--ports lo-hi`. `warmSuitFlood` runs a small simulation at idle when the replay opens: a cold first run took 100 to
  150ms where a warm one takes 20. Tests: `showdown-specials.test.mjs` in `npm test`.
- **Fold Motion** (owner, 2026-11-27: "Let's make a few more folding motions other than the helicopter into the muck and the
  shrink behind the box"; `foldAway` / `FOLD_STYLES` / `foldStyleOf` in `utils/replayer-card-moments.js`,
  `fold-styles.test.mjs` in `npm test`): Replayer settings › Animation › Fold Motion (`replayerFoldStyle`, a viewer
  preference). Kept (owner, 2026-11-28: "okay keep 1, 2, 3, 4, 5, 8, and 11"): Spin in, Behind the seat, Spread, Lift and
  drop, Thrown and Stud flip under; Pushed, Lobbed, Coin spin and Each their own are gone, and Flicked (owner, 2026-11-28:
  "Disable the flick fold"); a stored one reads as Random. **Random is the default** ("default to a random one in all games but stud, add an option to turn them off
  (which just makes everyone use #2)"): each fold one of the five that play in any game (`RANDOM_FOLDS`), fixed by the fold
  (`foldSeed`: hand, street, action, seat), so Back and an export play it the same; in stud, Stud flip under. **Off** is
  Behind the seat for everyone (in stud, the 2026-11-22 stud fold: the down cards behind the seat, the up cards to the
  strip); a chosen motion plays as chosen, in stud on the down cards. Each motion is a pose per card over the moment's clock
  (`flyPoses`). Spin in goes under the pot's graphic ("1 should go under the pot as well"). Spread never turns and is one
  flow ("shouldn't pause before the spread ... finish with the farthest card under the pot"): the stack sets off while the
  gather closes and opens into a row on the way, along its way out of the seat toward the pot ("spread in the direction
  that they leave the seat box toward the pot", "expand only toward the middle, not backward"), the top card on the pot.
  Lift and drop lands just past the betting line after one half turn in the air. Thrown lands under the pot too, on the arm's spring, each card turning 35 to 65 degrees ("Make 8 less
  violent"). A landing hand is dimmed to 0.7, not 0.42. **Stud flip under** (11, `studFlipUnder`; "any upcards slide
  together in a stack, flip over, and slide under the downcards before shrinking behind the seat"): the up cards turn over
  AS they slide together (owner, 2026-11-29: "can the upcards flip as they are joining together into a stack"; the turn
  starts half a beat in, the gather slowed to close as it ends); the down cards wait, still, until the turned stack slides in, then close on its spring round the fan's own arc to where a card stands
  upright, the top of the arc, and the turned stack slides there round the same arc ("along the natural radius, so that
  when they are combined into one stack they are exactly vertical"; `stackGeometry`'s `aim`), across from the plaque's
  centre ("join the downcards in the center of the seat box"). The turned cards show the down cards' own back ("upcards
  flipped should show the same back as the downcards"): a copy of a face-down card of the hand at each up card's place,
  shown from the half turn as the face goes (only the back's paint, `backFrameOf`, where the hand has no face-down card).
  The Dead cards strip's copies turn face up on the same turn, from `flipAt`, at the fold's rate ("flip open in the dead
  card section at the same time they flip down in the hand"), shown as backs faded in over the two beats before. With no
  up cards (a flop game) it is Behind the seat. The recordings: https://claude.ai/artifact/Fc6jrNtpiRx39h8dgViJZx
- **The action pills are solid** (owner, 2026-11-22: "a solid color with contrasting text"): `--act-pill` / `--act-pill-ink`
  per action, from `--act-*-solid` and `--act-ink-light` / `--act-ink-dark` (styles.css, beside `--act-*`): fold, call
  (blue-600) and raise (red-600) in white, check and bet in near-black, all-in as before; each pair measured at 4.8:1 or
  more but all-in's 4.0. Swiss keeps its own.
- **The Minimal theme** (owner, 2026-11-28: "a new minimalist replayer theme, all greyscale except for the cards";
  `components/replayer-minimal.css`, `REPLAYER_THEMES`, link code `m`): Replayer settings > Theme > Minimal. The replay root
  carries `data-rtheme="minimal"`, the table `.theme-minimal`. A flat grey cloth in a near-black rail, no weave, lamp, bevel
  or glow; each action a step of lightness (fold darkest, raise lightest, all in black ringed white), the winner white, the
  loser dimmed, --brand white (near black on a light page). Everything that holds no card is drawn through `grayscale(1)`,
  so a colour the file never names comes out grey; never anything that holds a card (the table, a seat, a card row, the
  board, the dead strip, the fold layer). Checked by walking NLH, O8, Stud Hi and 2-7 TD hands step by step at 402 (dark
  and light) and 1440 and reading every painted colour off the cards (backgrounds, borders, shadows, text, SVG, ::before and
  ::after): none with any chroma.
- **The white deck** (owner, 2026-11-29: "a standard white background four color deck option"; `utils/card-faces.js`,
  `card-deck.test.mjs` in `npm test`): Replayer settings > Cards > Deck, Filled (the deck as it was) or Standard: the same 52
  faces on a white card with a hairline edge, the rank and both pips in the suit's ink (`WHITE_INK`: spades black, hearts
  red, diamonds blue, clubs green, each 5:1 or more on white). Made from the coloured faces in code (`whiteFace`), so
  `public/cards` stays the one source. A viewer preference (`replayerCardDeck`), not carried by a link; `cardFaceSrc` reads
  it, so the replayer, saved rows, trainers, camera overlay and exports all draw it. HandReplayerView sets it in the render
  (`setCardDeck`), so a change shows in the same frame. High-Contrast Deck is hidden and not applied on Standard. The labels are never "Colored" beside "White" (owner,
  2026-11-30: together they read as segregation-era signage); the ids `color` / `white` stay as stored. **Classic**
  (owner, 2026-12-02: "Add the option of a white background deck with regular red/black suits"; id `classic`,
  `CLASSIC_INK`): the same white card in two inks, spades and clubs black, hearts and diamonds red (WHITE_INK's own);
  `isWhiteDeck` covers both white decks (no High-Contrast Deck on either).
  The 10 fits a fan (owner, 2026-11-30: "10 is too close to the card edge", then 2026-12-01: "10 is too far to the right
  now, need to splay way too much to even show it all"): its 1 and 0 4 units apart (the font's 11.4), the pair 0.92 as
  wide, its ink from x 10 to 62 of the 180-unit face (it was 2.4 to 66, then 18.3 to 82), so it ends where the A does
  (61.5) and a fan shows it whole, in `public/cards` and the rank-only face. The felt's rank area that labels keep off
  (`rankBoxesOf`, and `check:replayer-collisions`) is 30% wide for every rank.
  In both decks every suit's pips have the same ink area, scaled in `public/cards` itself (owner, 2026-11-29: "make the
  diamond and spade closer in height to the heart and club", then "Try to get the suits as close to the same overall area as
  possible"): every large pip 6,920 square units of the card's 180 x 252 (about its own foot; the diamond drawn 0.88 as wide
  as tall, so it stays near the spade's height), every corner pip 471. A path's `transform` matrix; the areas and the
  rule are in `card-deck.test.mjs`. Heights now: heart 101, club 108, spade 121, diamond 126.
- **The chips are casino clay** (owner, 2026-11-13: pick 1 of `docs/catalogues/replayer-chips`, gallery
  https://claude.ai/artifact/UrZPCY5D5q7TBcnwG49ZBY): `.chip-disc` / `.replayer-pot-chip-disc` in `styles.css`, six white
  edge inserts placed per chip by `utils/chip-inserts.js` (`chipInsertVars` / `applyChipInserts` from the chip's
  `pipShift`), at the same angles on the side and the face's rim, so each wraps over the edge as one piece. Any new
  place that draws a chip must set them, or it draws a plain disc.
  Denominations (`CHIP_DENOMS`) run 1 (white, blue inserts: `insertFor` in `utils/chip-inserts.js`), 5, 25, 100, 500,
  1,000, 5,000, 25,000, 100,000, 500,000, 1,000,000, and **the pot's pile adds up to the pot** (`potStacksFor`: every
  denomination as often as it goes, five stacks at most; owner, 2026-11-16: "Pot still not showing the right amount of
  chips", when 71 drew as two 25s). A wager's own column stays five chips.
- **The room's logo on the felt** (owner, 2026-12-02: "we should grab them for the replayer felt"; the trademark risk
  weighed and taken: "I'm okay with the risk for now, we don't need to put it in the App Store screenshots"; then
  "Don't replace the wordmark, put the logo next to it", "You can adjust the size based on the number of players too"):
  a hand that names its room prints that room's logo as well as the futurega.me wordmark, both in the wordmark's ink
  (a CSS mask over currentColor, so every theme; `components/felt-logo.css`), the logo 0.28 strong. Since "put the
  venue below the board and the futuregame wordmark above it. In games without flops we can push them closer together
  vertically", "make the wordmark a little smaller and closer to the pot", "put the wordmark back in the center
  under the board" and "the futuregame logo is too big", on a phone (portrait) the wordmark is 0.7 of its size
  (4.41cqw): with a board, in its own place in the centre behind the board (47%; `.with-logo`, kept there in an
  export, where a lone wordmark moves under the board), the logo under the board and the game pill at 67%; with no
  board (stud, draw) the logo takes the board's slot at 47% and the wordmark sits close over the pot (`.is-above`: its
  foot 1r over the pot's tallest chips, 3.4r above the figure, `--wm-top` from the pot's own 40.625%, and lifted with
  the pot by its margin). **On a landscape table** (the desktop window, the Hands pane, a phone on its side; owner,
  2026-12-02: "desktop let's put them both side by side in the center with the board in between") the two sit level
  with the board's middle (47%, 53.25% under several boards), the wordmark (`.is-beside`) ending 2r left of the board's
  five cards and the logo starting 2r right of them (`--board-half`, the board's own size formula), or 2r apart in the
  middle with no board. The bands were measured clear over every step of 2- to 10-seat hands; a hand with no room keeps
  the wordmark alone at 47%. HandReplayerView `fitMark` (before placePill) sizes the logo once a hand at each size of
  table: in portrait as large as min(2em, 5.8cqh) tall allows, no wider than the wordmark, then no wider than the felt
  clear at its height between the seats wholly to either side, r/2 off them; in landscape no taller than a board card,
  no wider than the felt to its right, and the wordmark shrinks (to 0.6 at most) where the felt to its left is narrower.
  **Special events print their own** (owner: "Also get the WSOP logo and the Wynn WPT world championship logo for
  special events"): `EVENT_MARKS` in lib/venue-logos.js by the series' title (WSOP, WSOPC, WSOP Circuit, Paradise,
  International, Super Circuit: the WSOP logo; "WPT World Championship": its Wynn lockup), from
  `data/event-marks/*.png`, made by `scripts/build-felt-marks.js` (Commons' WSOP logo; the white ink of the lockup on
  Wynn's 2026 banner). **Light ink** (owner: "We want a pretty minimal overall visual impact so for the badge logos
  let's search for alternatives that use less ink (the Wynn logo is basically perfect for this)"): a mark over 25% ink
  in its box (a badge, a disc, block lettering; Wynn's is 12%; 56 of the 126 feed rooms with a mark on 2 Dec) is drawn
  as line art (`lineArt`: solid shapes keep a band 2.2% of the logo's height along their edges), and no mark keeps more
  than 22% (`INK_MAX`, a heavier one prints fainter). A room that publishes a lighter version of its own gets that
  instead, from `data/room-marks/<PokerAtlas id>.png` (Seminole Hard Rock Hollywood and Tampa: their one-colour footer
  logos); the WSOP and WPT sites offer no lighter artwork to a script. The disk cache's names carry `MARK_VERSION` and
  the client's URL `v=`, so a change to the rules remakes every mark. The room comes from the hand's event (Tags and event > Played in, which now stores the row's
  `property` too), the setup's **Room or event row** (owner, 2026-12-02: "Room/event row in the setup screen";
  `components/RoomEventField.jsx`, `utils/room-search.js`, under Format; focused empty it offers the player's My
  Schedule events dated today or before, typing their events then every PokerAtlas room from `GET /api/venue-rooms`
  ([name, town, events in the schedule]; rooms with events first, most first, so "hard" leads with Seminole Hard Rock
  Hollywood); a new hand starts on bestGuess's event when it is Playing now or Today, and Clear sets `event: null`, so it
  is not guessed again) or a link's `r` part, the series from the event's `venue` or the link's `s` part (base64url,
  `hand-shorthand.js`); `utils/venue-logo.js` asks `GET /api/venue-logo?name=&tid=&series=` (public), and the mark's
  place stays empty until it answers, the wordmark fading in alone on a 404. Server: `lib/venue-logos.js`. PokerAtlas's venue records carry each room's logo (`image.url`, a PNG or JPEG
  on a plain field), kept per room as the 6th column of `data/venue-directory.json` (`build-venue-directory.js`; 1,161
  of 1,183 rooms); the route resolves the name (or the event row's property, or its WSOP stop) there, fetches that key
  from PokerAtlas's bucket once, makes the mark (the ink's distance from the field as alpha, a hairline cut where two
  inks meet so a badge's lettering reads, refused as a photograph or a solid block) and keeps it beside the database
  (`venue-logos/`, `VENUE_LOGO_DIR`; `.none` retried after a week). The App Store shots' hand names no room.
  `npm run test:venue-logos`; `check:replayer-collisions --room "<name>"` tags every hand with the room and fails where
  the logo does not print; the guard holds the mark (alone or a pair) against the pot, the pill and the seats' plaques
  and cards.
- **A board card with a rank and no suit** ("Kx", which quick add writes when no suit was said) is drawn face up as its
  rank on slate with a "?" for the suit (`rankOnlyFaceSrc`, utils/card-faces.js), on the felt and in the share image;
  it was a back. With no winner stored, the replay reads the hand on every suit the card could be
  (`utils/board-suit-fills.js` `boardSuitFills`, the replayer's `boardFills`): a reading every suit gives is the reading
  ("Trip Js"), readings that differ are joined ("Pair of Ks or Flush, A-high"), and an outcome that differs leaves the
  showdown undecided (seat class `undecided`: no gold or red, nothing paid, and the result line names the card, "The J's
  suit decides this pot: Edit to add it"). Before, the card was left out of the readings (JJ on a J river read "Pair of
  Js") and an evaluator that could not read it marked a winner.
- **The admin keys (# grid, i readout, D demo states) on the replay over the whole window** stand in its top row, left of
  the table-settings button (`.app-shell:has(.replayer-fullbleed) .grid-dev-toggle`, by `data-key`): at the foot they
  covered the hero's result and the street track. D stands down there, and all of them do when three chips (Notes,
  Note here, Tags, 1g apart) fill the row to 27g.
- **Two Easter eggs** (owner, 2026-11-16): **Century Gothic** is the third Display font (`gothic` in `SERIF_ORDER`, Settings'
  three font tiles, "for Parx players"). It is Monotype's and is NOT shipped (public repo): `'FG Century Gothic'` is an
  `@font-face` over `local('Century Gothic')` with the hhea ascent/descent as overrides so its lines match on every
  system; without it installed (any phone) the same face loads **FG Gothic** (`public/fonts/fg-gothic-*.woff2`), TeX
  Gyre Adventor renamed, subset and set to Century Gothic's proportions (GUST Font License, `FG-GOTHIC-LICENSE.txt`).
  The owner bought a web licence for the real face (2026-11-16) and will upload it: it must stay out of this public
  repo (fetched at build like the solver), then replace FG Gothic in the `src` list. **The BTG card back**: Replayer settings > Cards >
  Card Back (`utils/card-back.js`, stored as `replayerCardBack`, applied at boot as `<html data-card-back="btg">`, so
  every face-down card wears it: the replayer, saved-hand rows, the trainers' `.card-back`). The logo is traced to
  shapes in a data URI (`--back-btg-mark` in styles.css) and is a background, so the turn-over copies it (with its size,
  position and repeat). A viewer preference: a shared link does not carry it. **Only for accounts made with the
  registration code BTG** (owner, 2026-11-21): Create Account (and Sign in with Apple when it makes the account) takes
  an optional code (`lib/registration-codes.js`, `users.registration_code`; an unknown one is refused, never dropped),
  and register and every sign-in return `cardBacks`, kept with the session (`cardBacks` in storage, cleared at sign-out).
  Without it the Card Back row is hidden and a stored BTG choice paints the standard back. Add a code there.
  `npm run test:registration-codes` (ports 4770-4779).
- **The top bar's wordmark loops, forever** (owner, 2026-11-20; `.wm-loop` in styles.css, `utils/wordmark-dot.js`,
  `npm test`): "futuregame", then "me" slides right and a dot grows in, holds as "futurega.me", the dot shrinks
  away and "me" slides back, every 4.8 s; still "futurega.me" under Reduce Motion. Transforms only, on spans in App.jsx's
  h1 (`wm-u`, `wm-g`, `wm-dot`, `wm-me`). "game" is in the brand blue and the dot in the word's own ink, white in dark
  and dusk, the dark text colour in light and cloudy (owner, 2026-11-27; the dot was blue); Swiss keeps its plain word
  and red dot. `useWordmarkFit` reads the room and the dot's place from the face's ink on a canvas (the
  same clear space to the a as to the m, in every face) and fits the whole mark, room open, to 8g. In Baskerville the
  u's are 0.97 tall, from the baseline, so their serifs meet the f's and t's crossbars, and while there is no dot the
  a's tail bends down onto the m's serif (a clip-path on `.wm-a`, swept away as "me" leaves). Swiss's `body *` sets
  thin and untracked, so the spans take `inherit` back. The app's top bar and the sign-in
  card loop (owner, 2026-11-21: "The wordmark animation should be on the sign-in page too"; the card keeps its own size,
  `useWordmarkFit(ref, { fitG: null })`, and is centred on "futurega.me"); /live, the backer page and the shared
  schedule keep the plain word.
- **The Swiss theme** (owner, 2026-10-16; app admins only): `swiss-light` and `swiss-dark`, in the theme button's
  cycle only for an admin (`utils/theme.js` themeOrder/nextTheme), and shown only to one: `hooks/useThemeChoice.js` gives anyone else
  the standard theme when Swiss is stored on the device (signed out, a non-admin, a backer page), keeping the stored choice. Every style is `vite-app/src/theme-swiss.css`,
  scoped to those two values; the markup hooks it needs render nothing elsewhere (`components/SwissParts.jsx`:
  sentence-case strips, the raised currency mark, the Board density; `utils/swiss-typography.js`: real minus, dashes
  and apostrophes on screen; `utils/swiss-share.js`: the share images). The 47 picks it implements are the catalogue
  https://claude.ai/artifact/PaDqr8bjZWLX2ByoFuDKiE (not taken: 12, 33, 42). Its controls are flush left by design,
  so `check:controls` with `CHECK_THEME=swiss-light` reports their labels off centre; `check:clipping` must pass.
- **Design tokens**: type, spacing, radius, elevation, brand, motion and focus
  tokens live at the top of `vite-app/src/styles.css` — see `docs/design-tokens.md`
  for the scales (all in g and r) and which themes redefine which tokens. Never write a
  bare literal for anything a token covers. A literal is an exact swap only for a token
  no theme redefines: Swiss redefines the weights, the radii (`--radius-circle` is 0)
  and the font roles. The checklist at the doc's foot tracks what is left (status
  colours, off-scale z-indexes, `!important`).
- **The Laws of UX audit, built** (owner, 2026-11-10: every pick but 4, 6 and 31; gallery numbers map to
  `docs/ux-audit/*/proposals.md` through `docs/ux-audit/README.md`). What a later change has to keep:
  - **Home is the first tab and is called Home** (BottomNav, DesktopRail; the view id stays `dashboard`). The guards'
    `nav('Dashboard')` / `openTab('Dashboard')` map to Home. My schedule is the Schedule tab's third view
    (`ScheduleSwitch.jsx`), not an avatar-menu row.
  - **Every money field reads through `utils/money.js` `parseMoney`** ("$1,200", "1.2k", "12,50"; refused, never half
    read): `MoneyField.jsx` is the drop-in for an amount input, `parseAmount` and `partCents` call it. A count or a
    percentage stays a number field.
  - **The replayer's raise box takes the TOTAL ("raise to")**; `addAction` still stores what was added, so saved hands
    are unchanged, and the entry oracle types totals. Every entry step's buttons are portalled into the one fixed
    footer (`footBar`, `.gto-sticky-footer .gto-foot-row.is-step`), so a script finds Next / Continue there, not
    inside `.replayer-entry-view`. Double board is set in the hand's setup; Play a hand is in Study only.
  - Saved rows show the hero's net from the export's own settlement (`utils/hand-net.js`), a blank title is built from
    the hand (`utils/hand-title.js`), Delete is a swipe or the Delete key with a 5 s Undo.
  - The Settled handshake and partial payments are asked in the card on both sides (`SettleInline.jsx`), never
    `window.prompt` / `window.confirm`; the backer page says who pays whom in words, the figure unsigned.
  - On the desktop every `.share-menu-panel` is a centred 46g dialog (`:root.dk-on`, `--dk-sheet-x` set by App).
  - `/live` gets its own small stylesheet, `src/live.generated.css`, made from `styles.css` by
    `vite-app/scripts/make-live-css.mjs` on every vite start (gitignored, like `live.html`).
  - **Every desktop tab ends on the shell's right edge** (107, 2026-11-11), so the header's right group never moves:
    Hands and Cash are list 37g | a second pane (`.dk-pane-split` + `.dk-pane-side`, App's `dkSideHands` /
    `dkSideCash` hosts the views portal into), the home's NUMBERS pane is 9N+1, and every other tab is one pane to
    the edge whose content keeps its old width (`--dk-grow` is padding on its right; anything hung from the pane's
    right edge adds it). `docs/desktop-layout.md` §7.
  - **Hands on desktop is the saved list beside the replay** (68): `HandReplayerView`'s `sidePane` gets the replay
    (`replayer-in-pane`: the landscape table in flow, its transport and actions stacked under the street track) or
    a "No hand open" prompt; ↑/↓ open the next hand. Entry, quick add and the drill take the main pane alone
    (`onSplitChange`). The replay over the whole window remains for a shared link signed out and the drill.
  - **The Schedule list is windowed by day** (97): only days within 1.5 screens carry their rows; the rest are
    placeholders at their last measured height (`TournamentsView` `liveDates`, `groupHeights`), keeping
    `data-date-group` / `data-today-scroll`, so find a day by those, never a row by `data-tid` off screen. A jump
    (`scrollDateGroupToTop`) makes its day live first; a day changing above the view is held still by an anchor.
    **Every landing on a day goes through `utils/land-on.js` `landOn`** (owner, 2026-11-28: "clicking today's date pill
    scrolls here. How we still have any scroll errors is completely beyond me"), the Schedule's and My Schedule's: the
    scroll animated a frame at a time toward the day where it is NOW, placed exactly, then held through any change of size
    in the list for 15 s, until a wheel, touch, press or key anywhere. A smooth `scrollTo` went to where the day was at the
    press; a day above that took its rows or its room clock row, meanwhile or after, left today a row low with yesterday
    pinned over it (and the window's anchor writing `scrollTop` stops a smooth scroll in WebKit).
    Rows no longer use content-visibility. Re-showing the tab went from ~0.9 s / 1.3 s to ~0.2 s / 0.33 s (phone /
    desktop) on the 474-row scratch feed. A tab's scroll comes back in a layout effect after the tab commits
    (`restoreTabScroll`), since a tab press is a transition.
- **The App Store screenshots** (`scripts/app-store-shots.mjs`, 2026-11-30): the listing's nine screens staged on a scratch
  server from sample data (the repo's public feeds ingested, made-up accounts, plans, results, friends and a hand, all through
  the app's routes; the page's clock at one moment, Fri 4 Dec 2026 1:20 PM in Las Vegas, `--place philly` for Philadelphia;
  the feed drops an event about 30 hours after its start, so a moment and the events it picks (`ev`, by date and name) are
  re-chosen from the feed when it has moved past them: the 4 Dec capture, for the submission, was the second),
  shot in WebKit as an iPhone 6.9-inch and an iPad 13-inch, then set under the captions (`CAPTIONS`) with a drawn status bar
  and "Sample data", into the gitignored `app-store-shots/`. Re-run on capture day with a fresh build; results come from feed
  rows written with their own source tag, since the feed keeps a past event only 14 days. Its first run found the plan badge's
  feed id and emoji, Compare flights never showing on feed events, the Social pill cut to "AT THE T", a past day's clash
  in the banner, hide money's lost space and an open card scrolled 1px sideways (all fixed the same day).
- **The launch:** `docs/launch-plan.md` (v2, 2026-11-17: the countdown to Tue 5 Jan 2027, launch week, the 90-day gates,
  channels, creative status, the Mac's native list, the owner's dated decisions; it supersedes the 13 Oct artifact) and
  `docs/launch-features.md` (what each ad and screenshot may claim, with status). The store page is `docs/app-store-listing.md`.
- Update this file when architecture or suite topology changes — it is the handoff.
- **Session state** lives in `docs/session-handoff.md` — what shipped recently,
  what is waiting on Ethan, published artifact URLs, and the traps that have
  already cost time (derived columns, feed-owned rows, deliberate naming rules).
  Read it at the start of a session; update it at the end of a substantial one.
