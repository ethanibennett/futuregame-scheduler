'use strict';
/*
 * Exchange rates by date (docs/catalogues/bankroll-standard 20, 2026-12-04): a result in euros or pounds counts at
 * its own day's rate, not today's. The European Central Bank's daily reference rates (through the Frankfurter API,
 * api.frankfurter.dev: public, no key, nothing about anyone sent) are kept in `fx_daily`, one row a business day from
 * 2018, as units per 1 USD like the current table (server.js fetchExchangeRates). Fetched once in full, then topped up
 * every 12 hours from the last day held.
 *
 * attach(rates) gives a rates object a non-enumerable on(day): that day's rates (or the nearest business day before it;
 * before 2018, the first day held), or null with no history. lib/analytics.js convert(amount, from, to, rates, day)
 * uses it when it is given a day, so every server conversion of a dated amount is by its own day just by passing
 * the day; on() never reaches JSON, so the rates a route sends are unchanged.
 *
 * historyFor(db, userId): the days and currencies one player's own records need, for the app's conversions
 * (GET /api/exchange-rates/history).
 */

const START = '2018-01-01';
const SOURCE = 'https://api.frankfurter.dev/v1';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

let days = [];      // sorted business days held
let table = [];     // table[i] = rates object for days[i]

function migrate(db) {
  db.run('CREATE TABLE IF NOT EXISTS fx_daily (day TEXT PRIMARY KEY, rates TEXT NOT NULL)');
  load(db);
}

function load(db) {
  const r = db.exec('SELECT day, rates FROM fx_daily ORDER BY day');
  days = []; table = [];
  if (!r.length) return;
  for (const [day, json] of r[0].values) {
    try { const o = JSON.parse(json); days.push(day); table.push(Object.freeze({ USD: 1, ...o })); } catch { /* a bad row is skipped */ }
  }
}

/** The rates for `day` (YYYY-MM-DD): that business day's, else the nearest before it, else the first held; null with none. */
function ratesOn(day) {
  if (!days.length || typeof day !== 'string') return null;
  const d = day.slice(0, 10);
  if (!DAY.test(d)) return null;
  if (d < days[0]) return table[0];
  let lo = 0, hi = days.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (days[mid] <= d) lo = mid; else hi = mid - 1; }
  return table[lo];
}

/** The same rates object, with on(day) beside them (not enumerable: JSON and Object.keys never see it). */
function attach(rates) {
  if (!rates || typeof rates !== 'object') return rates;
  if (typeof rates.on === 'function') return rates;
  Object.defineProperty(rates, 'on', { value: ratesOn, enumerable: false });
  return rates;
}

/** Fetches what is missing (all of it the first time) and stores it. -> days added. */
async function backfill(db, { currencies, saveDatabase, fetchImpl = fetch } = {}) {
  const last = days.length ? days[days.length - 1] : null;
  const from = last ? nextDay(last) : START;
  const today = new Date().toISOString().slice(0, 10);
  if (from > today) return 0;
  const to = (currencies || []).filter((c) => c !== 'USD').join(',');
  const res = await fetchImpl(`${SOURCE}/${from}..?from=USD&to=${to}`, { headers: { 'User-Agent': 'futuregame-scheduler' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const rows = Object.entries((data && data.rates) || {}).filter(([d]) => DAY.test(d) && (!last || d > last));
  if (!rows.length) return 0;
  db.run('BEGIN');
  try {
    for (const [d, r] of rows) db.run('INSERT OR REPLACE INTO fx_daily (day, rates) VALUES (?, ?)', [d, JSON.stringify(r)]);
    db.run('COMMIT');
  } catch (e) { db.run('ROLLBACK'); throw e; }
  load(db);
  if (saveDatabase) await saveDatabase();
  return rows.length;
}
function nextDay(d) { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); }

/** Keeps the table current: now (non-blocking) and every 12 hours. Logs once per run. */
function schedule(getDb, opts) {
  const run = () => backfill(getDb(), opts)
    .then((n) => { if (n) console.log(`[fx] ${n} day${n === 1 ? '' : 's'} of ECB rates stored (through ${days[days.length - 1]})`); })
    .catch((e) => console.log('[fx] rate history not updated:', e.message));
  run();
  return setInterval(run, 12 * 3600e3);
}

/**
 * The rates one player's records need, for the app: each non-USD currency they have used, from its first date.
 * -> { days: [day...], rates: { CUR: [rate per day...] } }, empty when they have none. `native(venue, currency)` is
 * lib/analytics.js nativeCurrency (a tournament's currency from its row, else its venue).
 */
function historyFor(db, userId, native) {
  const first = new Map();   // currency -> earliest day
  const note = (cur, day) => {
    if (!cur || cur === 'USD' || !DAY.test(String(day || '').slice(0, 10))) return;
    const d = String(day).slice(0, 10);
    if (!first.has(cur) || d < first.get(cur)) first.set(cur, d);
  };
  const each = (sql, fn) => { try { const r = db.exec(sql, [userId]); if (r.length) for (const row of r[0].values) fn(row); } catch { /* a table not there */ } };
  each('SELECT t.venue, t.currency, t.date FROM tracking_entries te JOIN tournaments t ON t.id = te.tournament_id WHERE te.user_id = ?',
    ([venue, currency, date]) => note(native(venue, currency), normDay(date)));
  each('SELECT currency, session_date FROM cash_sessions WHERE user_id = ?', ([c, d]) => note(c, d));
  each('SELECT currency, occurred_on FROM bankroll_transactions WHERE user_id = ?', ([c, d]) => note(c, d));
  if (!first.size || !days.length) return { days: [], rates: {} };
  const from = [...first.values()].sort()[0];
  const start = Math.max(0, days.findIndex((d) => d >= from) - 1);   // the business day before too, for a weekend
  const outDays = days.slice(start);
  const rates = {};
  for (const cur of first.keys()) rates[cur] = table.slice(start).map((r) => (r[cur] == null ? null : r[cur]));
  return { days: outDays, rates };
}
/** A tournament's date as stored: YYYY-MM-DD, or "May 28, 2026" on old rows. */
function normDay(d) {
  const s = String(d || '');
  if (DAY.test(s.slice(0, 10))) return s.slice(0, 10);
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : '';
}

const daysHeld = () => days.length;

module.exports = { migrate, load, ratesOn, attach, backfill, schedule, historyFor, daysHeld, START };
