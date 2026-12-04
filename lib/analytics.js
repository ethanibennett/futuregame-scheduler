'use strict';
/*
 * Results analytics (BETA, app admins only) — everything past the Results tab's
 * totals / profit / ROI / P&L curve, computed from one user's own tracking_entries.
 *
 * Pure functions, no DB and no I/O: server.js selects the rows and the exchange
 * rates and hands them in (GET /api/analytics). test/analytics.test.js covers the
 * math directly and the route end to end.
 *
 * ── Units ────────────────────────────────────────────────────────────────────
 * A tracking row is ONE EVENT the user played: `num_entries` bullets of `buyin`
 * each, and at most one cash (`cash_amount`, counted only when `cashed` — the same
 * rule as the Results tab's summary, so the totals here equal the totals there).
 *   - "events"  = rows.
 *   - "entries" = bullets (sum of num_entries). Every sample size shown is entries,
 *                 with events beside it; ITM % is cashes per ENTRY, as a re-entry
 *                 that cashes once is one cash in three bullets, not one in one.
 *   - ROI       = (total cashes - total buy-ins) / total buy-ins: cost-weighted, so
 *                 it equals the Results tab's ROI, not the mean of per-event ROIs.
 * Money is converted from each event's native currency (VENUE_CURRENCY below,
 * mirroring vite-app/src/utils/utils.js) into the requested display currency
 * through USD, the same way convertAmount() does on the client. Buy-in BANDS are
 * always cut on the USD value, so a band means the same stake in every currency.
 *
 * ── A window (the home's signal-or-noise line) ────────────────────────────────
 * opts.window = { from, to, venue? } adds `window`: the events dated in that span (one series'
 * when venue is set) set against the whole history by the same bootstrap over events as the ROI
 * interval — how often a stretch of as many events does no better, or as well (windowStats).
 *
 * ── Bankroll filter (not wired yet) ─────────────────────────────────────────
 * A parallel branch adds `tracking_entries.bankroll_id`. computeAnalytics() takes
 * an optional `bankroll` option: when it is set AND the rows carry a `bankroll_id`
 * field, only that bankroll's rows are analysed. Until the column exists the rows
 * have no such field and the filter is a no-op, reported as
 * `bankroll: { requested, applied: false }` so a client can tell. The route selects
 * `te.*`, so the column flows through without another server change.
 */

// Mirrors VENUE_CURRENCY in vite-app/src/utils/utils.js (every other venue is USD).
const VENUE_CURRENCY = { 'Irish Poker Open': 'EUR', 'Irish Poker Open 2027': 'EUR', 'Irish Open Marrakech 2026': 'EUR', 'WSOP Europe': 'EUR' };
// A row's declared currency first, as the client's nativeCurrency (App improvements 204: a euro series outside
// the curated venues was counted in dollars here while the MTT tab said euros).
function nativeCurrency(venue, currency) { return currency || VENUE_CURRENCY[venue] || 'USD'; }

// Same arithmetic as the client's convertAmount(): rates are units per 1 USD.
// `day` (YYYY-MM-DD, optional): the amount's own date. With rates that carry the ECB history (lib/fx-history.js attach,
// 2026-12-04) the conversion is at that day's rate; without a day, or before any history is held, at `rates` as given.
function convert(amount, from, to, rates, day) {
  if (!amount || !rates || from === to) return amount || 0;
  if (day && typeof rates.on === 'function') rates = rates.on(day) || rates;
  const inUSD = from === 'USD' ? amount : amount / (rates[from] || 1);
  return to === 'USD' ? inUSD : inUSD * (rates[to] || 1);
}

// Below this many entries a group's ROI is not estimated at all: a percentile
// bootstrap on fewer than ~30 resampling units has too few distinct resamples to
// describe a tail, and a single cash moves the figure by tens of points.
const MIN_ENTRIES = 30;
const BOOTSTRAP_RESAMPLES = 2000;

// ── Bands ───────────────────────────────────────────────────────────────────
// Buy-in (per bullet, USD). Cut where live and online schedules actually step:
// online micros and dailies (<$100), deepstacks/dailies ($100-299), mid series
// events ($300-799: the $400/$600 WSOP and WSOPC tier), the core $1k-$1.7k
// series tier ($800-1,999), the $2k-$5k tier, the $5k-$10k tier, high rollers.
const BUYIN_BANDS = [
  { key: 'b0', label: 'Under $100', min: 0, max: 100 },
  { key: 'b1', label: '$100–299', min: 100, max: 300 },
  { key: 'b2', label: '$300–799', min: 300, max: 800 },
  { key: 'b3', label: '$800–1,999', min: 800, max: 2000 },
  { key: 'b4', label: '$2,000–4,999', min: 2000, max: 5000 },
  { key: 'b5', label: '$5,000–9,999', min: 5000, max: 10000 },
  { key: 'b6', label: '$10,000+', min: 10000, max: Infinity },
];
// Field size (tournaments.total_entries), only where the event recorded one.
const FIELD_BANDS = [
  { key: 'f0', label: 'Under 100', min: 1, max: 100 },
  { key: 'f1', label: '100–299', min: 100, max: 300 },
  { key: 'f2', label: '300–999', min: 300, max: 1000 },
  { key: 'f3', label: '1,000–2,999', min: 1000, max: 3000 },
  { key: 'f4', label: '3,000+', min: 3000, max: Infinity },
];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function band(bands, v) {
  for (let i = 0; i < bands.length; i++) if (v >= bands[i].min && v < bands[i].max) return { ...bands[i], order: i };
  return null;
}

// ── Dates ───────────────────────────────────────────────────────────────────
// tournaments.date is usually YYYY-MM-DD but older imports carry free text
// ("Jun 3, 2026"); same rule as the client's normaliseDate().
function normaliseDate(d) {
  if (!d) return '';
  const s = String(d);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dt = new Date(s + ' 12:00:00');
  if (isNaN(dt.getTime())) return '';
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
}
// Monday-first index 0..6, from the calendar date alone (UTC, so no zone can shift the day).
function weekdayIndex(iso) {
  if (!iso) return -1;
  const [y, m, d] = iso.split('-').map(Number);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
  return (js + 6) % 7;
}
// "11:00 AM", "7:30 pm", "14:00" → minutes after midnight; unknown → 0. Only orders
// two events on the same day.
function timeMinutes(t) {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*([AaPp][Mm])?/.exec(String(t || ''));
  if (!m) return 0;
  let h = Number(m[1]) % 24;
  const min = Number(m[2] || 0);
  if (m[3]) { h = h % 12; if (/p/i.test(m[3])) h += 12; }
  return h * 60 + min;
}

// ── Normalisation ───────────────────────────────────────────────────────────
// One flat record per event, amounts in the display currency.
function normaliseRow(r, currency, rates) {
  const from = nativeCurrency(r.venue, r.currency);
  const bullets = Math.max(1, Number(r.num_entries) || 1);
  const buyinNative = Math.max(0, Number(r.buyin) || 0);
  const cashed = !!Number(r.cashed);
  const cashNative = cashed ? Math.max(0, Number(r.cash_amount) || 0) : 0;
  // As the ledger books it (2026-12-04, lib/fx-history.js): into USD (Main's currency) at the event's own day's rate,
  // then into the display currency at today's.
  const date = normaliseDate(r.date);
  const atDay = (v) => convert(convert(v, from, 'USD', rates, date), 'USD', currency, rates);
  const buyin = atDay(buyinNative);
  const cash = atDay(cashNative);
  const cost = buyin * bullets;
  const field = Number(r.total_entries) > 0 ? Number(r.total_entries) : null;
  const place = Number(r.finish_place) > 0 ? Number(r.finish_place) : null;
  const online = !!Number(r.is_online);
  const variant = String(r.game_variant || '').trim() || 'Unknown';
  // The poker ROOM, not the series title: `property` when the feed named one, the
  // operator for an online event, else the venue string as stored.
  const room = String((online ? (r.site || r.property) : r.property) || r.venue || '').trim() || 'Unknown';
  return {
    id: r.id, eventName: r.event_name || '', date, time: r.time || '',
    createdAt: r.created_at || '', bullets, buyin, buyinUSD: convert(buyinNative, from, 'USD', rates, date),
    cost, cash, profit: cash - cost, cashed, field, place, online, variant, room,
    // The series title as stored (a feed row's venue IS its series), for a window narrowed to one.
    venue: String(r.venue || '').trim(),
    // The run (lib/run-facts.js, when the route added it): the level and big blind came in at, the starting stack.
    bustLevel: r.bust_level != null ? Number(r.bust_level) : null,
    bustStackBb: r.bust_stack_bb != null ? Number(r.bust_stack_bb) : null,
    entryLevel: r.entry_level != null ? Number(r.entry_level) : null,
    entryBb: Number(r.entry_bb) > 0 ? Number(r.entry_bb) : null,
    startStack: Number(r.start_stack) > 0 ? Number(r.start_stack) : null,
  };
}

// ── Aggregation ─────────────────────────────────────────────────────────────
function summarise(rows) {
  let events = 0, entries = 0, cost = 0, cash = 0, cashes = 0;
  for (const r of rows) {
    events++; entries += r.bullets; cost += r.cost; cash += r.cash; if (r.cashed) cashes++;
  }
  const profit = cash - cost;
  return {
    events, entries, cashes, cost, cash, profit,
    roi: cost > 0 ? profit / cost : null,
    itm: entries > 0 ? cashes / entries : null,
  };
}

/** Group rows by a key function → [{ key, label, order, ...summarise }], best order first. */
function breakdown(rows, keyOf) {
  const groups = new Map();
  let missing = 0;
  for (const r of rows) {
    const k = keyOf(r);
    if (!k) { missing++; continue; }
    if (!groups.has(k.key)) groups.set(k.key, { key: k.key, label: k.label, order: k.order, rows: [] });
    groups.get(k.key).rows.push(r);
  }
  const out = [...groups.values()].map(g => {
    const s = summarise(g.rows);
    return { key: g.key, label: g.label, order: g.order, ...s, small: s.entries < MIN_ENTRIES, _rows: g.rows };
  });
  // Ordered dimensions (bands, weekdays) keep their order; categorical ones sort by
  // sample size, largest first, so the rows you can trust lead.
  out.sort((a, b) => (a.order != null && b.order != null) ? a.order - b.order : (b.entries - a.entries) || a.label.localeCompare(b.label));
  return { groups: out, missing };
}

const DIMENSIONS = [
  { key: 'buyin', label: 'Buy-in', keyOf: (r) => { if (!(r.buyinUSD > 0)) return null; const b = band(BUYIN_BANDS, r.buyinUSD); return b && { key: b.key, label: b.label, order: b.order }; } },
  { key: 'variant', label: 'Game', keyOf: (r) => ({ key: r.variant.toLowerCase(), label: r.variant }) },
  { key: 'room', label: 'Room', keyOf: (r) => ({ key: r.room.toLowerCase(), label: r.room }) },
  { key: 'format', label: 'Live / online', keyOf: (r) => (r.online ? { key: 'online', label: 'Online', order: 1 } : { key: 'live', label: 'Live', order: 0 }) },
  { key: 'weekday', label: 'Day of week', keyOf: (r) => { const i = weekdayIndex(r.date); return i < 0 ? null : { key: WEEKDAYS[i], label: WEEKDAYS[i], order: i }; } },
  { key: 'field', label: 'Field size', keyOf: (r) => { if (!r.field) return null; const b = band(FIELD_BANDS, r.field); return b && { key: b.key, label: b.label, order: b.order }; } },
  // By structure (docs/catalogues/bankroll-standard 12, 2026-12-04), from each result's run (lib/run-facts.js): the
  // level the player came in at (does late registration cost you?), the starting stack in big blinds, the flight, and
  // how many bullets it took. A result with nothing said about it is left out of that split, counted as missing.
  { key: 'entry', label: 'Registered at', keyOf: (r) => {
    const l = r.entryLevel;
    if (!(l >= 1)) return null;
    if (l <= 2) return { key: 'l1', label: 'Level 1 or 2', order: 0 };
    if (l <= 5) return { key: 'l3', label: 'Levels 3 to 5', order: 1 };
    if (l <= 9) return { key: 'l6', label: 'Levels 6 to 9', order: 2 };
    return { key: 'l10', label: 'Level 10 or later', order: 3 };
  } },
  { key: 'stack', label: 'Starting stack', keyOf: (r) => {
    if (!(r.startStack > 0) || !(r.entryBb > 0)) return null;
    const bb = r.startStack / r.entryBb;
    if (bb < 50) return { key: 's0', label: 'Under 50 BB', order: 0 };
    if (bb < 100) return { key: 's50', label: '50 to 99 BB', order: 1 };
    if (bb < 200) return { key: 's100', label: '100 to 199 BB', order: 2 };
    return { key: 's200', label: '200 BB or more', order: 3 };
  } },
  { key: 'flight', label: 'Flight', keyOf: (r) => {
    const m = /\b(?:Flight\s+|Day\s*1\s*)([A-H])\b/i.exec(r.eventName || '');
    return m ? { key: m[1].toUpperCase(), label: `Flight ${m[1].toUpperCase()}`, order: m[1].toUpperCase().charCodeAt(0) } : null;
  } },
  { key: 'bullets', label: 'Bullets', keyOf: (r) => (r.bullets >= 3 ? { key: 'b3', label: 'Three or more', order: 2 }
    : r.bullets === 2 ? { key: 'b2', label: 'Two', order: 1 } : { key: 'b1', label: 'One', order: 0 }) },
];

// ── The bust curve (docs/catalogues/bankroll-standard 13, 2026-12-04) ──
/**
 * Where the player's tournaments end: each result that busted without cashing, counted by the level it went out at
 * and by the stack in big blinds before the bust (lib/run-facts.js), beside the ones that cashed. `unknown`: busted
 * with no level or stack recorded (no live update with the clock running).
 */
const LEVEL_BANDS = [[1, 3], [4, 6], [7, 9], [10, 12], [13, 15], [16, 20], [21, Infinity]];
const BB_BANDS = [[0, 10], [10, 20], [20, 40], [40, 80], [80, Infinity]];
function bustCurve(rows) {
  const lv = LEVEL_BANDS.map(([a, b]) => ({ label: b === Infinity ? `Level ${a}+` : `Levels ${a}-${b}`, n: 0 }));
  const bb = BB_BANDS.map(([a, b]) => ({ label: b === Infinity ? `${a}+ BB` : a === 0 ? `Under ${b} BB` : `${a}-${b - 1} BB`, n: 0 }));
  let cashes = 0, unknown = 0, busts = 0;
  for (const r of rows) {
    if (r.cashed) { cashes++; continue; }
    busts++;
    if (r.bustLevel == null && r.bustStackBb == null) { unknown++; continue; }
    if (r.bustLevel != null) { const i = LEVEL_BANDS.findIndex(([a, b]) => r.bustLevel >= a && r.bustLevel <= b); if (i >= 0) lv[i].n++; }
    if (r.bustStackBb != null) { const i = BB_BANDS.findIndex(([a, b]) => r.bustStackBb >= a && r.bustStackBb < b); if (i >= 0) bb[i].n++; }
  }
  return { byLevel: lv, byBB: bb, cashes, busts, unknown };
}

// ── Variance ────────────────────────────────────────────────────────────────

/**
 * Per-ENTRY return, in buy-ins: each bullet is one sample. A row of k bullets and
 * one cash C contributes one bullet worth (C - B) / B and k - 1 bullets worth -1
 * (which bullet cashed is unknowable and irrelevant to the moments). Freerolls
 * (B = 0) cannot be expressed in buy-ins and are left out of this sample.
 * Also returns the same spread in money (per-entry profit, display currency).
 */
function perEntryReturns(rows) {
  const xs = [], money = [];
  for (const r of rows) {
    if (!(r.buyin > 0)) continue;
    for (let i = 0; i < r.bullets; i++) {
      const payout = i === 0 ? r.cash : 0;
      xs.push((payout - r.buyin) / r.buyin);
      money.push(payout - r.buyin);
    }
  }
  return { xs, money };
}
function meanSd(xs) {
  const n = xs.length;
  if (n === 0) return { n, mean: null, sd: null };
  const mean = xs.reduce((s, x) => s + x, 0) / n;
  if (n < 2) return { n, mean, sd: null };
  let ss = 0;
  for (const x of xs) ss += (x - mean) * (x - mean);
  return { n, mean, sd: Math.sqrt(ss / (n - 1)) }; // sample sd (n - 1)
}

// mulberry32: a small seeded PRNG, so the same results always give the same
// interval (a reload must not move the CI) and the tests are exact.
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 95% confidence interval on ROI — PERCENTILE BOOTSTRAP over events.
 *
 * Why the bootstrap and not the normal approximation (ROI ± 1.96·SE):
 *   1. Tournament returns are bounded below at -100% and have a long right tail —
 *      one deep run is worth 50-500 buy-ins while most events lose exactly one.
 *      At the sample sizes players have (tens to a few hundred events) the sampling
 *      distribution of ROI is still visibly skewed, so a symmetric ± interval is
 *      wrong in shape: it routinely dips below -100% (impossible) and misplaces
 *      the upper end. The percentile bootstrap inherits the skew from the data and
 *      cannot leave the possible range.
 *   2. ROI here is a RATIO of sums (profit / cost, with cost varying by event), so
 *      the normal route would also need a delta-method variance for the ratio. The
 *      bootstrap recomputes the exact same ratio on every resample instead.
 * The resampling unit is the EVENT (tracking row), not the bullet: a row records one
 * cash against all its bullets, so bullets within a row are not separable, while
 * separate events are the independent draws.
 * Known limit, stated rather than hidden: a bootstrap cannot see a tail the sample
 * never reached. A player with no big score yet gets an interval that is too narrow
 * on the upside. That is one more reason the edge section demands MIN_ENTRIES.
 * Deterministic: seeded from the row count, B = 2000 resamples.
 */
function roiBootstrapCI(rows, { resamples = BOOTSTRAP_RESAMPLES, level = 0.95, seed } = {}) {
  const n = rows.length;
  const cost = rows.reduce((s, r) => s + r.cost, 0);
  if (n < 2 || !(cost > 0)) return null;
  const rand = rng(seed != null ? seed : 0x9E3779B9 ^ n);
  const P = rows.map(r => r.profit), C = rows.map(r => r.cost);
  const stats = [];
  for (let b = 0; b < resamples; b++) {
    let p = 0, c = 0;
    for (let i = 0; i < n; i++) { const j = Math.floor(rand() * n); p += P[j]; c += C[j]; }
    if (c > 0) stats.push(p / c);
  }
  if (stats.length < resamples / 2) return null;
  stats.sort((a, b) => a - b);
  const q = (p) => {
    // Linear interpolation between order statistics (type 7, the R / NumPy default).
    const h = (stats.length - 1) * p;
    const lo = Math.floor(h), hi = Math.ceil(h);
    return stats[lo] + (stats[hi] - stats[lo]) * (h - lo);
  };
  const alpha = (1 - level) / 2;
  return { low: q(alpha), high: q(1 - alpha), level, method: 'percentile bootstrap over events', resamples, n };
}

/** Chronological order: date, then start time, then when it was logged, then id. */
function chronological(rows) {
  return [...rows].sort((a, b) =>
    (a.date || '').localeCompare(b.date || '') ||
    timeMinutes(a.time) - timeMinutes(b.time) ||
    String(a.createdAt).localeCompare(String(b.createdAt)) ||
    (Number(a.id) || 0) - (Number(b.id) || 0));
}

/**
 * Downswings on the cumulative P&L, in event order. The starting balance (0, before
 * the first event) counts as a peak, so a losing start is a downswing from zero.
 *   max:     the largest peak-to-trough fall anywhere in the history.
 *   current: the fall from the highest point so far to now (amount 0 at a new high).
 * Each carries the dates it spans and how many events it took.
 */
function drawdowns(ordered) {
  const cum = [];
  let run = 0, peak = 0, peakIdx = -1;
  let max = { amount: 0, peakIdx: -1, troughIdx: -1 };
  ordered.forEach((r, i) => {
    run += r.profit;
    cum.push(run);
    if (run > peak) { peak = run; peakIdx = i; }
    const dd = peak - run;
    if (dd > max.amount) max = { amount: dd, peakIdx, troughIdx: i };
  });
  const at = (i) => (i >= 0 && ordered[i] ? ordered[i].date || null : null);
  let maxOut = { amount: 0, from: null, to: null, events: 0, recovered: null };
  if (max.amount > 0) {
    const peakVal = max.peakIdx < 0 ? 0 : cum[max.peakIdx];
    maxOut = {
      amount: max.amount,
      from: at(max.peakIdx),               // null = from the very start
      to: at(max.troughIdx),
      events: max.troughIdx - max.peakIdx, // events after the peak, through the trough
      recovered: cum.slice(max.troughIdx + 1).some(v => v >= peakVal),
    };
  }
  const currentAmount = peak - run;
  const current = currentAmount > 0
    ? { amount: currentAmount, from: at(peakIdx), events: ordered.length - 1 - peakIdx }
    : { amount: 0, from: null, events: 0 };
  return { max: maxOut, current, final: run, peak };
}

function biggestScore(rows) {
  let best = null;
  for (const r of rows) {
    if (!r.cashed || !(r.cash > 0)) continue;
    if (!best || r.cash > best.cash) best = r;
  }
  if (!best) return null;
  return {
    amount: best.cash, eventName: best.eventName, date: best.date || null,
    place: best.place, field: best.field,
    multiple: best.buyin > 0 ? best.cash / best.buyin : null, // in buy-ins
  };
}

/**
 * Average finish percentile, over events with BOTH a finish place and a field size
 * (place <= field). Reported as "top X%": place / field, so 1st of 1,000 is 0.1%.
 * Players tend to record a place mostly when they cash, so this describes the
 * events with a recorded place, not every event — the count travels with it.
 */
function finishPercentile(rows) {
  const xs = [];
  for (const r of rows) if (r.place && r.field && r.place <= r.field) xs.push(r.place / r.field);
  if (!xs.length) return { n: 0, avgTop: null, medianTop: null };
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return {
    n: xs.length,
    avgTop: xs.reduce((s, x) => s + x, 0) / xs.length,
    medianTop: sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2,
  };
}

// ── Where the edge is ───────────────────────────────────────────────────────
/**
 * For the buy-in and game dimensions: each group's ROI with its own 95% bootstrap
 * interval, ranked by ROI, and a plain status —
 *   'clear'     ≥ MIN_ENTRIES and the interval lies wholly above 0
 *   'unclear'   ≥ MIN_ENTRIES but the interval includes 0
 *   'too-small' < MIN_ENTRIES: no ROI estimate is offered
 * Descriptive only: what the numbers are and how much they can be trusted.
 */
function edgeFor(dim, groups) {
  const ranked = groups.map((g) => {
    const big = g.entries >= MIN_ENTRIES;
    const ci = big ? roiBootstrapCI(g._rows, { seed: hashSeed(dim + ':' + g.key) }) : null;
    let status = 'too-small';
    if (big) status = ci && ci.low > 0 ? 'clear' : 'unclear';
    return { key: g.key, label: g.label, entries: g.entries, events: g.events, roi: g.roi, ci, status };
  });
  const sized = ranked.filter(g => g.status !== 'too-small' && g.roi != null).sort((a, b) => b.roi - a.roi);
  const small = ranked.filter(g => g.status === 'too-small');
  return { ranked: sized, tooSmall: small.map(g => ({ label: g.label, entries: g.entries })) };
}
function hashSeed(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function pct(x) { return (x >= 0 ? '+' : '−') + Math.abs(x * 100).toFixed(0) + '%'; }

// ── One stretch against the whole history (the home's signal-or-noise line) ────────────────
/**
 * The events dated w.from..w.to (inclusive, YYYY-MM-DD; narrowed to one series when w.venue is
 * set: the feed's venue is the series title), set against every event in `rows`.
 *
 * The question it answers is "is this stretch unusual for me?": at the player's long-run rate, how
 * often does a stretch of the same number of events end with an ROI this low (or this high)?
 * Answered by the same percentile bootstrap over events as roiBootstrapCI, so the home and the
 * Analytics sheet never disagree about method: B resamples of k events (k = the window's events),
 * drawn with replacement from the whole history, each resample's ROI the same ratio of sums.
 *   pct       share of resamples whose ROI is at or below the window's (small = an unusually
 *             bad stretch);
 *   pctAbove  share at or above it (small = an unusually good one). Ties count on both sides, so
 *             pct + pctAbove >= 1, and a history of identical results gives 1 and 1.
 * The history includes the window itself: "your long-run rate" is everything logged, the figure
 * the Analytics sheet shows.
 * Both stay null when nothing can be said: no event in the window, no buy-in to measure an ROI
 * against (freerolls only), or a history under MIN_ENTRIES (the progress note's case: the same
 * too-few rule as the edge verdicts).
 *
 * sumBuyins states the window in buy-ins: its profit over its own average buy-in (cost / bullets),
 * so its sign is always the money's ("-11 buy-ins over 38 bullets"). n is the window's bullets.
 * Deterministic: seeded from the window and the history's size.
 */
function windowStats(rows, w, { resamples = BOOTSTRAP_RESAMPLES } = {}) {
  const inW = rows.filter((r) => r.date && r.date >= w.from && r.date <= w.to && (!w.venue || r.venue === w.venue));
  const s = summarise(inW);
  const avgBuyin = s.entries > 0 && s.cost > 0 ? s.cost / s.entries : null;
  const out = {
    from: w.from, to: w.to, venue: w.venue || null,
    events: s.events, n: s.entries, cost: s.cost, cash: s.cash, profit: s.profit, roi: s.roi,
    sumBuyins: avgBuyin ? s.profit / avgBuyin : null,
    pct: null, pctAbove: null, resamples: 0, method: 'percentile bootstrap over events',
  };
  const historyEntries = rows.reduce((a, r) => a + r.bullets, 0);
  if (!inW.length || s.roi == null || historyEntries < MIN_ENTRIES) return out;
  const k = inW.length, N = rows.length;
  const rand = rng(hashSeed(`window:${w.from}:${w.to}:${w.venue || ''}:${k}:${N}`));
  const P = rows.map((r) => r.profit), C = rows.map((r) => r.cost);
  const eps = 1e-9;
  let below = 0, above = 0, valid = 0;
  for (let b = 0; b < resamples; b++) {
    let p = 0, c = 0;
    for (let i = 0; i < k; i++) { const j = Math.floor(rand() * N); p += P[j]; c += C[j]; }
    if (!(c > 0)) continue; // a resample of freerolls only has no ROI
    valid++;
    const roi = p / c;
    if (roi <= s.roi + eps) below++;
    if (roi >= s.roi - eps) above++;
  }
  if (valid < resamples / 2) return out;
  return { ...out, pct: below / valid, pctAbove: above / valid, resamples: valid };
}

/** One plain sentence per dimension. */
function edgeSentence(label, e) {
  const top = e.ranked[0];
  if (!top) {
    return `No ${label.toLowerCase()} group has ${MIN_ENTRIES} entries yet, so none has an ROI estimate.`;
  }
  const clear = e.ranked.filter(g => g.status === 'clear');
  if (clear.length) {
    const g = clear[0];
    return `${g.label} has the highest ROI whose 95% interval is above break-even: ${pct(g.roi)} over ${g.entries} entries (${pct(g.ci.low)} to ${pct(g.ci.high)}).`;
  }
  return `${top.label} has the highest ROI, ${pct(top.roi)} over ${top.entries} entries, but its 95% interval (${top.ci ? pct(top.ci.low) + ' to ' + pct(top.ci.high) : 'n/a'}) includes break-even — the sample cannot tell it apart from zero.`;
}

// ── Entry point ─────────────────────────────────────────────────────────────

/**
 * @param {object[]} rawRows  tracking_entries joined to tournaments (see server.js GET /api/analytics)
 * @param {object}   [opts]
 * @param {string}   [opts.currency='USD']  display currency (one of the exchange-rate keys)
 * @param {object}   [opts.rates]           units per 1 USD; without it, no conversion happens
 * @param {*}        [opts.bankroll]        optional bankroll id — see the header comment
 * @param {object}   [opts.window]          { from, to, venue? } (YYYY-MM-DD, inclusive): adds `window`,
 *                                          that stretch set against the whole history (windowStats)
 */
function computeAnalytics(rawRows, opts = {}) {
  const currency = opts.currency || 'USD';
  const rates = opts.rates || null;
  const requested = opts.bankroll == null || opts.bankroll === '' || opts.bankroll === 'all' ? null : String(opts.bankroll);
  let source = rawRows || [];
  const canFilter = requested != null && source.some(r => r && Object.prototype.hasOwnProperty.call(r, 'bankroll_id'));
  // 'main' is the default bankroll, stored as NULL (lib/bankrolls.js); anything else is an id.
  if (canFilter) source = source.filter(r => (requested === 'main' ? r.bankroll_id == null : String(r.bankroll_id) === requested));

  const rows = source.map(r => normaliseRow(r, currency, rates));
  const ordered = chronological(rows);
  const totals = summarise(rows);

  const breakdowns = {};
  const edgeDims = {};
  for (const d of DIMENSIONS) {
    const { groups, missing } = breakdown(rows, d.keyOf);
    breakdowns[d.key] = {
      label: d.label,
      missing,
      rows: groups.map(({ _rows, order, ...g }) => g),
    };
    if (d.key === 'buyin' || d.key === 'variant') edgeDims[d.key] = { label: d.label, groups };
  }

  const per = perEntryReturns(rows);
  const ms = meanSd(per.xs);
  const msMoney = meanSd(per.money);
  const dd = drawdowns(ordered);
  const avgBuyin = totals.entries > 0 ? totals.cost / totals.entries : 0;
  const inBuyins = (amt) => (avgBuyin > 0 ? amt / avgBuyin : null);

  const edge = {
    minEntries: MIN_ENTRIES,
    dimensions: Object.entries(edgeDims).map(([key, { label, groups }]) => {
      const e = edgeFor(key, groups);
      return { key, label, ...e, sentence: edgeSentence(label, e) };
    }),
  };

  return {
    beta: true,
    currency,
    bankroll: { requested, applied: canFilter },
    totals,
    breakdowns,
    variance: {
      perEntry: { n: ms.n, mean: ms.mean, sd: ms.sd, sdAmount: msMoney.sd },
      roiCI: roiBootstrapCI(rows),
      maxDrawdown: { ...dd.max, inBuyins: inBuyins(dd.max.amount) },
      currentDrawdown: { ...dd.current, inBuyins: inBuyins(dd.current.amount) },
      biggestScore: biggestScore(rows),
      finishPercentile: finishPercentile(rows),
      avgBuyin,
    },
    edge,
    bustCurve: bustCurve(rows),
    ...(opts.window ? { window: windowStats(rows, opts.window) } : {}),
  };
}

module.exports = {
  computeAnalytics,
  // exported for the unit tests
  normaliseRow, summarise, breakdown, perEntryReturns, meanSd, roiBootstrapCI, windowStats,
  drawdowns, chronological, biggestScore, finishPercentile, edgeFor, edgeSentence,
  weekdayIndex, timeMinutes, normaliseDate, convert, nativeCurrency, bustCurve,
  BUYIN_BANDS, FIELD_BANDS, MIN_ENTRIES, BOOTSTRAP_RESAMPLES,
};
