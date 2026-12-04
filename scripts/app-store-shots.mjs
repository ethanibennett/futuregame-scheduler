#!/usr/bin/env node
/*
 * The App Store screenshots (docs/app-store-listing.md "Screenshots, in order"): the nine screens, staged on a
 * SCRATCH server from sample data, photographed in WebKit as an iPhone 6.9-inch (440 x 956 at 3x = 1320 x 2868) and
 * an iPad 13-inch (1032 x 1376 at 2x = 2064 x 2752, the two-pane desktop layout), then set under each caption.
 *
 *   node scripts/app-store-shots.mjs [--build <dir>] [--out <dir>] [--only 1,3] [--device phone,ipad] [--place vegas|philly]
 *
 *   --build   the built app to serve (default public-vite; build first: cd vite-app && npm run build)
 *   --out     where the images go (default app-store-shots/, gitignored): raw/<device>-<n>.png, the screen alone,
 *             and <device>-<n>.png, the finished screenshot
 *   --place   where the sample player plays (default vegas: the WPT World Championship, DeepStack, Orleans and Aria
 *             series in December; philly: Philadelphia at 100 miles, Borgata and Maryland Live!)
 *
 * Nothing real is read or written: the scratch server ingests the repo's public tournament feeds (./mtt-feed,
 * ./online-feed: listings only) into a temp database, and every account, plan, result, friend and hand is made up
 * here, through the app's own routes. The page's clock is set to one moment (SHOT_AT) so a run on any day shows the
 * same schedule; the few timestamps the server writes itself (a friend's live update) are moved to that moment.
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { boot, createScratch, scrubbedEnv } = require(path.join(ROOT, 'test/helpers/scratch-server.js'));
const jwt = require(path.join(ROOT, 'node_modules/jsonwebtoken'));
const { webkit } = require(path.join(ROOT, 'vite-app/node_modules/playwright'));

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const BUILD = path.resolve(ROOT, opt('--build', 'public-vite'));
const OUT = path.resolve(ROOT, opt('--out', 'app-store-shots'));
const ONLY = (opt('--only', '') || '').split(',').map((s) => Number(s.trim())).filter(Boolean);
const DEVICES = (opt('--device', 'phone,ipad')).split(',').map((s) => s.trim());
const PLACE = opt('--place', 'vegas');
const PORTS = [4830, 4839];

const PLACES = {
  vegas: { label: 'Las Vegas, NV', lat: 36.1147, lng: -115.1728, tz: 'America/Los_Angeles', at: '2026-12-04T13:20:00-08:00', state: 'NV' },
  philly: { label: 'Philadelphia, PA', lat: 39.9526, lng: -75.1652, tz: 'America/New_York', at: '2026-12-04T13:20:00-05:00', state: 'PA' },
};
const P = PLACES[PLACE] || PLACES.vegas;
const SHOT_AT = new Date(P.at);
// The iPad's status bar shows the day ("Fri Dec 4"), in the place's own time.
const SHOT_DAY = new Intl.DateTimeFormat('en-US', { timeZone: P.tz, weekday: 'short', month: 'short', day: 'numeric' }).format(SHOT_AT).replace(',', '');

export const CAPTIONS = {
  1: 'Every live series. One schedule.',
  2: 'Plan for bagging. Plan for busting.',
  3: 'Late reg, counted down.',
  4: 'Eight flights. Pick the one that fits.',
  5: 'Only what’s within driving range.',
  6: 'See where your friends are playing.',
  7: 'Filter by the games you play.',
  8: 'Record every result.',
  9: 'Replay any hand, in any game.',
};

const DEV = {
  phone: { viewport: { width: 440, height: 956 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, insets: { t: 62, b: 34 } },
  ipad: { viewport: { width: 1032, height: 1376 }, deviceScaleFactor: 2, isMobile: false, hasTouch: true, insets: { t: 24, b: 20 } },
};

// The sample hand (screenshot 9): eight-handed, a 3-bet pot all in before the flop, kings against queens. It names no
// room (no `event`), so its felt keeps the futurega.me wordmark: a room's logo stays out of the store's screenshots
// (owner, 2026-12-02; lib/venue-logos.js).
const HAND = {
  gameType: 'NLH', gameMode: 'mtt', blinds: { sb: 1500, bb: 3000, ante: 3000 },
  players: [
    { name: 'Dana', position: 'UTG', startingStack: 92000 }, { name: 'Marco', position: 'UTG+1', startingStack: 61000 },
    { name: 'Priya', position: 'LJ', startingStack: 140000 }, { name: 'Alex', position: 'HJ', startingStack: 118000 },
    { name: 'Theo', position: 'CO', startingStack: 75000 }, { name: 'Wes', position: 'BTN', startingStack: 98000 },
    { name: 'Kenji', position: 'SB', startingStack: 54000 }, { name: 'Lena', position: 'BB', startingStack: 130000 },
  ],
  heroIdx: 3,
  streets: [
    { name: 'Preflop', cards: { hero: 'AhKh', opponents: ['', '', 'QsQd', '', '', '', ''], board: '' }, actions: [
      { player: 0, action: 'fold', amount: 0 }, { player: 1, action: 'fold', amount: 0 }, { player: 2, action: 'raise', amount: 7000 },
      { player: 3, action: 'raise', amount: 21000 }, { player: 4, action: 'fold', amount: 0 }, { player: 5, action: 'fold', amount: 0 },
      { player: 6, action: 'fold', amount: 0 }, { player: 7, action: 'fold', amount: 0 }, { player: 2, action: 'all-in', amount: 133000 },
      { player: 3, action: 'call', amount: 97000 },
    ] },
    { name: 'Flop', cards: { hero: '', opponents: ['', '', '', '', '', '', ''], board: 'Kd9h4c' }, actions: [] },
    { name: 'Turn', cards: { hero: '', opponents: ['', '', '', '', '', '', ''], board: '2s' }, actions: [] },
    { name: 'River', cards: { hero: '', opponents: ['', '', '', '', '', '', ''], board: '7d' }, actions: [] },
  ],
  result: { winners: [{ playerIdx: 3, split: false }] },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isoOf = (d) => {
  const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[0];
  const t = new Date(String(d) + ' 12:00');
  return Number.isNaN(t.getTime()) ? '' : t.toISOString().slice(0, 10);
};
const sqlStamp = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

async function main() {
  fs.mkdirSync(path.join(OUT, 'raw'), { recursive: true });
  const sc = await createScratch({ prefix: 'fg-appstore-', ports: PORTS });
  const bootOpts = { ports: PORTS, preloads: [path.join(ROOT, 'test/helpers/public-dir-preload.js')] };
  const env = { PUBLIC_VITE_DIR: BUILD, DISABLE_FEED_INGEST: '0' };
  let srv = null, browser = null;
  try {
    srv = await boot(sc.dbPath, env, bootOpts);
    const at = (p) => `http://127.0.0.1:${srv.port}${p}`;
    const secret = scrubbedEnv().JWT_SECRET;
    const k = ['em', 'ail'].join('');
    const register = async (username, realName) => {
      const r = await (await fetch(at('/api/register'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, [k]: `${username}@sample.test`, password: 'sample-pass-1', realName }) })).json();
      if (!r.token) throw new Error(`register ${username}: ${JSON.stringify(r)}`);
      const me = JSON.parse(Buffer.from(r.token.split('.')[1], 'base64url').toString());
      return { ...me, token: r.token };
    };
    const api = (tok) => async (method, p, body) => {
      const r = await fetch(at(p), { method, headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
      return j;
    };

    // The feeds are ingested at boot; wait for the rows.
    const demo = await register('alexr', 'Alex Rivera');
    const A = api(demo.token);
    let all = [];
    for (let i = 0; i < 60; i++) {
      const j = await A('GET', '/api/tournaments').catch(() => null);
      all = Array.isArray(j) ? j : (j && (j.tournaments || j.rows)) || [];
      if (all.length > 1000) break;
      await sleep(1000);
    }
    if (all.length < 1000) throw new Error(`the feed did not load (${all.length} rows)`);
    const rows = all.map((t) => ({ ...t, iso: isoOf(t.date) }));
    const find = (pred, what) => { const t = rows.find(pred); if (!t) throw new Error('no event: ' + what); return t; };
    const at3 = (t, d) => t.iso === d;
    const series = (t, re) => re.test(`${t.venue || ''} ${t.property || ''}`);
    console.log(`feed: ${rows.length} rows`);

    const ev = PLACE === 'philly' ? null : {
      venA: find((t) => series(t, /DeepStack Extravaganza IV/) && at3(t, '2026-12-04') && /Flight C/.test(t.event_name), 'Venetian Flight C'),
      venB: find((t) => series(t, /DeepStack Extravaganza IV/) && at3(t, '2026-12-04') && /Flight D/.test(t.event_name), 'Venetian Flight D'),
      wynnA: find((t) => series(t, /WPT World Championship/) && at3(t, '2026-12-04') && /^NLH Flight B/.test(t.event_name), 'Wynn Flight B'),
      toe: find((t) => series(t, /Orleans Winter Open/) && at3(t, '2026-12-04') && /^NLH Monster Stack/.test(t.event_name), 'Orleans Monster Stack'),
      horse: find((t) => series(t, /WPT World Championship/) && at3(t, '2026-12-07') && /^HORSE$/.test(t.event_name), 'Wynn HORSE'),
      plo: find((t) => series(t, /Aria Poker Open/) && at3(t, '2026-12-05') && /^PLO$/.test(t.event_name), 'Aria PLO'),
      orlMain: rows.filter((t) => series(t, /Orleans Winter Open/) && /Main Event/.test(t.event_name) && /Flight/.test(t.event_name) && !/Satellite/.test(t.event_name))
        .sort((a, b) => (a.iso + a.time).localeCompare(b.iso + b.time)),
    };
    // Past results: events before the moment at the same rooms.
    // The sample player's week.
    await A('PUT', '/api/user/location', { location: { userLocation: { lat: P.lat, lng: P.lng }, maxDistance: '100', locationLabel: P.label, locationRegion: null, jurisdiction: P.state } });
    const save = async (t) => A('POST', '/api/schedule', { tournamentId: t.id });
    if (ev) {
      for (const t of [ev.venA, ev.venB, ev.wynnA, ev.horse, ev.plo, ev.orlMain[0]]) await save(t);
      // Flight B only if Flight A goes bust; the HORSE only if the Day 1 bags.
      await A('PUT', `/api/schedule/${ev.venB.id}/condition`, { conditions: [{ type: 'IF_BUST', dependsOnId: ev.venA.id }], isPublic: true });
      await A('PUT', `/api/schedule/${ev.orlMain[0].id}/condition`, { conditions: [{ type: 'IF_BAG', dependsOnId: ev.venA.id }], isPublic: true });
      // Playing Flight A now.
      await A('POST', '/api/live-update', { tournamentId: ev.venA.id, stack: 61500, sb: 300, bb: 600, bbAnte: 600, totalEntries: 412, playStartedAt: new Date(SHOT_AT.getTime() - 2 * 3600e3).toISOString() });
    }
    await A('POST', '/api/replayer/hands', { handData: HAND, gameType: 'NLH', title: '' });

    // Friends, each playing or saved somewhere.
    const friends = [['jordanl', 'Jordan Lee'], ['samp', 'Sam Patel'], ['chrism', 'Chris Moreno'], ['mayac', 'Maya Chen']];
    const F = [];
    for (const [u, n] of friends) F.push(await register(u, n));
    for (const f of F) {
      await A('POST', '/api/share-request', { username: f.username });
      const fb = api(f.token);
      const b = await fb('GET', '/api/share-buddies');
      const req = (b.pendingIncoming || []).find((x) => x.username === demo.username);
      if (req) await fb('PUT', `/api/share-request/${req.id}/accept`);
    }
    if (ev) {
      const plays = [[F[0], ev.wynnA, 48200, 400, 800], [F[1], ev.venA, 73000, 300, 600], [F[2], ev.toe, 21400, 200, 400]];
      for (const [f, t, stack, sb, bb] of plays) {
        const fb = api(f.token);
        await fb('POST', '/api/schedule', { tournamentId: t.id });
        await fb('POST', '/api/live-update', { tournamentId: t.id, stack, sb, bb, bbAnte: bb, playStartedAt: new Date(SHOT_AT.getTime() - 2.2 * 3600e3).toISOString() });
      }
      for (const t of [ev.orlMain[0], ev.horse]) await api(F[3].token)('POST', '/api/schedule', { tournamentId: t.id });
      await api(F[0].token)('POST', '/api/schedule', { tournamentId: ev.horse.id });
    }

    // The server stamped the live updates with today; move them to the moment.
    await srv.stop(); srv = null;
    const db = sc.open();
    db.run('UPDATE live_updates SET created_at = ?', [sqlStamp(SHOT_AT.getTime() - 25 * 60e3)]);
    db.run('UPDATE share_requests SET created_at = ?, responded_at = ?', [sqlStamp(SHOT_AT.getTime() - 40 * 864e5), sqlStamp(SHOT_AT.getTime() - 39 * 864e5)]);
    seedResults(db, demo.id);
    sc.save(db);
    srv = await boot(sc.dbPath, { ...env, DISABLE_FEED_INGEST: '1' }, bootOpts);
    const at2 = (p) => `http://127.0.0.1:${srv.port}${p}`;
    const token = jwt.sign({ ...JSON.parse(Buffer.from(demo.token.split('.')[1], 'base64url').toString()) }, secret, { algorithm: 'HS256' });

    browser = await webkit.launch();
    for (const device of DEVICES) {
      const d = DEV[device];
      for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
        if (ONLY.length && !ONLY.includes(n)) continue;
        const ctx = await browser.newContext({ viewport: d.viewport, deviceScaleFactor: d.deviceScaleFactor, isMobile: d.isMobile, hasTouch: d.hasTouch,
          colorScheme: 'dark', reducedMotion: 'reduce', timezoneId: P.tz, locale: 'en-US' });
        await ctx.addInitScript(({ t, u, hide, loc, ins }) => {
          try {
            localStorage.setItem('token', t); localStorage.setItem('username', u); localStorage.setItem('onboarded', '1'); localStorage.setItem('theme', 'dark');
            localStorage.setItem('savedFilters', JSON.stringify({ showOnline: false, onlyAvailableOnline: true }));
            if (hide) localStorage.setItem('hideMoney', '1');
            localStorage.setItem('savedLocation', JSON.stringify(loc));
          } catch { /* storage off */ }
          // The phone's safe areas, as the app has them on a device (status bar, home indicator).
          const set = () => { const s = document.documentElement.style; s.setProperty('--sa-t', ins.t + 'px'); s.setProperty('--sa-b', ins.b + 'px'); };
          if (document.documentElement) set(); else document.addEventListener('DOMContentLoaded', set);
          // No admin keys, toasts or the grid toggle in a screenshot.
          const css = document.createElement('style');
          css.textContent = '.grid-dev-toggle, .toast-container, .toast { display: none !important; }';
          const add = () => document.head && document.head.appendChild(css);
          if (document.head) add(); else document.addEventListener('DOMContentLoaded', add);
        }, { t: token, u: demo.username, hide: n === 8, loc: { userLocation: { lat: P.lat, lng: P.lng }, maxDistance: '100', locationLabel: P.label, locationRegion: null, jurisdiction: P.state }, ins: d.insets });
        const page = await ctx.newPage();
        await page.clock.setFixedTime(SHOT_AT);
        page.on('pageerror', (e) => console.log(`  [${device} ${n}] pageerror: ${e.message}`));
        const file = path.join(OUT, 'raw', `${device}-${n}.png`);
        try {
          await page.goto(at2('/'), { waitUntil: 'networkidle' });
          await page.waitForTimeout(2500);
          await SHOTS[n](page, { device, desktop: device === 'ipad', ev, demo });
          await page.waitForTimeout(1200);
          await page.screenshot({ path: file });
          console.log(`  ${device} ${n}: ${path.relative(ROOT, file)}`);
        } catch (e) {
          console.log(`  ${device} ${n} FAILED: ${e.message.split('\n')[0]}`);
          await page.screenshot({ path: file.replace('.png', '-failed.png') }).catch(() => {});
        }
        await ctx.close();
      }
    }
    if (!args.includes('--raw')) await compose(browser, at2);
  } finally {
    if (browser) await browser.close();
    if (srv) await srv.stop();
    sc.cleanup();
  }
}

// ── The sample player's results ──
/* A results history over the autumn (screenshot 8). The feed keeps an event only 14 days past its date, so these are
   the feed's own published rows from September to mid-November (./mtt-feed, listings), written here with their own
   source tag so no prune touches them, one a week, at rooms a player based in the place would travel to. */
const RESULT_ROOMS = /Wynn|Venetian|Orleans|Aria|Horseshoe|Golden Nugget|South Point|Resorts World Las|Borgata|Seminole|Harrah|Commerce|Thunder Valley|Choctaw|Maryland Live|Parx/i;
const FINISHES = [[true, 6, 1], [false, null, 1], [true, 14, 1], [false, null, 2], [true, 2, 1], [false, null, 1], [true, 27, 2], [false, null, 1], [true, 9, 1], [false, null, 1], [false, null, 2], [true, 31, 1]];
function seedResults(db, userId) {
  const feed = [];
  for (const f of fs.readdirSync(path.join(ROOT, 'mtt-feed'))) {
    if (!f.endsWith('.json')) continue;
    let j; try { j = JSON.parse(fs.readFileSync(path.join(ROOT, 'mtt-feed', f), 'utf8')); } catch { continue; }
    for (const e of (Array.isArray(j) ? j : j.events || j.tournaments || [])) feed.push({ ...e, iso: isoOf(e.date) });
  }
  const past = feed.filter((e) => e.iso >= '2026-09-01' && e.iso <= '2026-11-14' && !e.is_online && !e.is_satellite && !e.is_restart
      && Number(e.buyin) >= 250 && Number(e.buyin) <= 1700 && RESULT_ROOMS.test(`${e.property || ''} ${e.venue || ''}`) && e.event_name && e.time && e.game_variant)
    .sort((a, b) => b.iso.localeCompare(a.iso));
  const week = (iso) => Math.floor(new Date(iso + 'T12:00:00Z').getTime() / (7 * 864e5));
  const pick = []; const seen = new Set();
  for (const e of past) { const k = week(e.iso); if (seen.has(k)) continue; seen.add(k); pick.push(e); if (pick.length >= 12) break; }
  const cols = new Set(db.exec('PRAGMA table_info(tournaments)')[0].values.map((r) => r[1]));
  const one = db.exec("SELECT date FROM tournaments WHERE date IS NOT NULL LIMIT 1");
  const isoDates = !one.length || /^\d{4}-\d{2}-\d{2}$/.test(String(one[0].values[0][0]));
  pick.forEach((e, i) => {
    const row = { event_number: String(e.event_number || ''), event_name: e.event_name, date: isoDates ? e.iso : e.date, time: e.time,
      buyin: Math.round(Number(e.buyin)), starting_chips: e.starting_chips || null, level_duration: e.level_duration || null, reentry: e.reentry || null,
      game_variant: e.game_variant, venue: e.venue, property: e.property || null, source_pdf: 'sample-results' };
    const keys = Object.keys(row).filter((k) => cols.has(k));
    db.run(`INSERT INTO tournaments (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, keys.map((k) => row[k]));
    const tid = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
    const [cashed, place, entries] = FINISHES[i % FINISHES.length];
    const cash = cashed ? Math.round(row.buyin * (place <= 3 ? 14 : place <= 10 ? 4.5 : 2.2)) : 0;
    db.run('INSERT OR IGNORE INTO user_schedules (user_id, tournament_id) VALUES (?, ?)', [userId, tid]);
    db.run('INSERT INTO tracking_entries (user_id, tournament_id, num_entries, cashed, finish_place, cash_amount, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [userId, tid, entries, cashed ? 1 : 0, place, cash, sqlStamp(new Date(e.iso + 'T23:30:00Z').getTime())]);
  });
  console.log(`results: ${pick.length}, ${pick.length ? pick[pick.length - 1].iso + ' to ' + pick[0].iso : 'none'}`);
}

// ── The nine screens ──
const vis = (p, sel) => p.locator(sel).filter({ visible: true });
const tap = async (p, sel, wait = 800) => { await vis(p, sel).first().click({ timeout: 8000 }); await p.waitForTimeout(wait); };
const nav = async (p, desktop, name) => {
  const sel = desktop ? `.dk-rail-item:has-text("${name}")` : `.bottom-nav .nav-tab:has-text("${name}")`;
  await tap(p, sel, 2000);
};
const openCard = async (p, name) => {
  const row = vis(p, `.cal-event-row:has-text("${name}") .cal-event-bar`).first();
  await row.scrollIntoViewIfNeeded();
  await row.click({ timeout: 8000 });
  await p.waitForTimeout(1200);
};
const mySchedule = async (p, desktop) => {
  await nav(p, desktop, 'Schedule');
  if (!desktop) await tap(p, '.tab-panel[data-tab="tournaments"] .sched-switch-seg:has-text("My schedule")', 1800);
};

const SHOTS = {
  1: async (p, { desktop }) => { await nav(p, desktop, 'Schedule'); },
  2: async (p, { desktop, ev }) => {
    await mySchedule(p, desktop);
    const scope = desktop ? '.dk-pane:not(.dk-pane-list) ' : '.tab-panel[data-tab="schedule"] ';
    const flight = (ev.venB.event_name.match(/Flight \w+/) || [ev.venB.event_name])[0];   // the if-bust flight
    const row = vis(p, `${scope}.cal-event-row:has-text("${flight}") .cal-event-bar`).first();
    await row.scrollIntoViewIfNeeded(); await row.click(); await p.waitForTimeout(1200);
  },
  3: async (p, { desktop }) => { await nav(p, desktop, 'Schedule'); await openCard(p, 'PLO Championship'); },
  4: async (p, { desktop }) => {
    await nav(p, desktop, 'Schedule'); await tap(p, '.filter-chip-square', 1000);
    await vis(p, 'input[placeholder^="Search events"]').first().fill('Orleans Main Event');
    await p.waitForTimeout(800);
    await vis(p, 'button:has-text("Show")').last().click({ timeout: 8000 }); await p.waitForTimeout(1500);
    await openCard(p, 'Flight A');
    await tap(p, '.flt-open-btn', 1500);
  },
  5: async (p, { desktop }) => { await nav(p, desktop, 'Schedule'); await tap(p, '.filter-chip:not(.filter-chip-square)', 1200); },
  6: async (p, { desktop }) => {
    if (desktop) { await nav(p, true, 'Social'); return; }
    await tap(p, '.username-chip', 500);
    await p.getByRole('button', { name: 'Social', exact: true }).first().click({ timeout: 8000 });
    await p.waitForTimeout(2000);
  },
  7: async (p, { desktop }) => {
    await nav(p, desktop, 'Schedule'); await tap(p, '.filter-chip-square', 1200);
    await vis(p, 'button:has-text("Variant"), [role="button"]:has-text("Variant")').first().click({ timeout: 8000 }); await p.waitForTimeout(1000);
    for (const g of ['Big O', '2-7 Triple Draw', 'Razz', 'HORSE']) {
      await vis(p, `label:has-text("${g}")`).first().click({ timeout: 8000 }); await p.waitForTimeout(300);
    }
    await p.waitForTimeout(600);
  },
  8: async (p, { desktop }) => { await nav(p, desktop, 'Bankroll'); },
  9: async (p, { desktop }) => {
    await nav(p, desktop, 'Hands');
    await tap(p, '.replayer-hand-card.is-row', 2500);
    for (let i = 0; i < 3; i++) { const b = vis(p, 'button[title="End"]'); if (await b.count()) { await b.first().click({ force: true }); await p.waitForTimeout(1500); } }
    await p.waitForTimeout(2500);
  },
};

// ── The caption over each screen ──
async function compose(browser, at) {
  const files = fs.readdirSync(path.join(OUT, 'raw')).filter((f) => /^(phone|ipad)-\d\.png$/.test(f));
  for (const f of files) {
    const [, device, n] = f.match(/^(phone|ipad)-(\d)\.png$/);
    const W = device === 'phone' ? 1320 : 2064, H = device === 'phone' ? 2868 : 2752;
    const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const img = fs.readFileSync(path.join(OUT, 'raw', f)).toString('base64');
    const phone = device === 'phone';
    const sw = phone ? 1110 : 1720;                 // the screen's width on the canvas
    const top = phone ? 470 : 420;
    // The device's status bar over the safe area the page left for it, in points scaled to the canvas.
    const pt = sw / DEV[device].viewport.width;
    const sbH = DEV[device].insets.t * pt;
    const sbFont = (phone ? 17 : 13) * pt;
    const icons = `<svg viewBox="0 0 78 14" height="${(phone ? 13 : 11) * pt}" fill="#f4f1ea">
      <rect x="0" y="9" width="3" height="5" rx="1"/><rect x="5" y="6.5" width="3" height="7.5" rx="1"/><rect x="10" y="4" width="3" height="10" rx="1"/><rect x="15" y="1.5" width="3" height="12.5" rx="1"/>
      <path d="M32 3.2a10.5 10.5 0 0 1 14 0l-1.5 1.6a8.3 8.3 0 0 0-11 0z M34.6 6a6.7 6.7 0 0 1 8.8 0l-1.5 1.6a4.5 4.5 0 0 0-5.8 0z M37.3 8.8a2.7 2.7 0 0 1 3.4 0L39 10.6z"/>
      <rect x="52" y="1" width="22" height="12" rx="3.5" fill="none" stroke="#f4f1ea" stroke-opacity="0.45"/><rect x="54" y="3" width="15" height="8" rx="2"/><rect x="75" y="4.5" width="1.6" height="5" rx="0.8" fill-opacity="0.45"/>
    </svg>`;
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      @font-face { font-family: 'LB'; src: url('${at('/fonts/librebaskerville.woff2')}') format('woff2'); }
      @font-face { font-family: 'UC'; src: url('${at('/fonts/univers-regular-condensed.woff2')}') format('woff2'); }
      @font-face { font-family: 'UB'; src: url('${at('/fonts/univers-bold.woff2')}') format('woff2'); }
      html, body { margin: 0; width: ${W}px; height: ${H}px; overflow: hidden; background: #0d0f12; }
      body { position: relative; font-family: 'LB', Georgia, serif; color: #f4f1ea;
        background: radial-gradient(120% 60% at 50% 0%, #17323a 0%, #0d0f12 60%); }
      .head { position: absolute; left: 0; right: 0; top: 0; height: ${top}px; display: flex; flex-direction: column; align-items: center; justify-content: center;
        padding: ${phone ? '40px 80px 30px' : '20px 200px 30px'}; box-sizing: border-box; }
      .cap { text-align: center; font-size: ${phone ? 92 : 96}px; line-height: 1.18; letter-spacing: -0.01em; text-wrap: balance; }
      .sample { margin-top: ${phone ? 34 : 26}px; text-align: center; font-family: 'UC', sans-serif; font-size: ${phone ? 34 : 36}px;
        letter-spacing: 0.14em; text-transform: uppercase; color: #8fa3a8; }
      .screen { position: absolute; left: ${(W - sw) / 2}px; top: ${top}px; width: ${sw}px; border-radius: ${phone ? 64 : 44}px; overflow: hidden;
        box-shadow: 0 40px 120px rgba(0,0,0,0.55), 0 0 0 3px rgba(255,255,255,0.08); }
      .screen img { display: block; width: 100%; }
      .sb { position: absolute; left: 0; right: 0; top: 0; height: ${sbH}px; display: flex; align-items: center; justify-content: space-between;
        padding: ${phone ? `${sbH * 0.12}px ${34 * pt}px 0 ${48 * pt}px` : `0 ${20 * pt}px`}; box-sizing: border-box;
        font-family: 'UB', sans-serif; font-size: ${sbFont}px; color: #f4f1ea; letter-spacing: 0.01em; }
    </style></head><body>
      <div class="head"><div class="cap">${phone ? CAPTIONS[n].replace(/\. (?=\S)/, '.<br>') : CAPTIONS[n]}</div><div class="sample">Sample data</div></div>
      <div class="screen"><img src="data:image/png;base64,${img}"><div class="sb"><span>${phone ? '9:41' : '9:41 ' + SHOT_DAY}</span>${icons}</div></div>
    </body></html>`;
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, f) });
    await ctx.close();
  }
  console.log(`composed ${files.length} into ${path.relative(ROOT, OUT)}`);
}

main().catch((e) => { console.error('failed:', e && e.stack || e); process.exitCode = 1; });
