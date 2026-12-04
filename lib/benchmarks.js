'use strict';
/*
 * Benchmarks (docs/catalogues/bankroll-standard 35, 2026-12-04): a player's cash hourly at a stake, or tournament ROI at
 * a buy-in band, against other players at the same level. Opt-in both ways: only players who turn it on are counted,
 * and only they see it. A level is shown only where MIN_PLAYERS or more count, and then only as its quartiles and the
 * player's place among them: never another player's figure, a count of their sessions, a room or a name.
 *
 *   GET /api/benchmarks  -> { on, cash: [level], mtt: [level], growing: [{ kind, label, players }] }
 *     level: { kind, key, label, players, p25, p50, p75, you, rank }   you: the player's own figure; rank: the share of
 *     the level's players below it (0-1). Figures in US dollars an hour (cash) or a ratio (ROI).
 *   PUT /api/benchmarks { on }
 *
 * What counts: cash sessions that ended, grouped by game and stakes as typed ("NLH 2/5"); a player counts at a stake
 * with MIN_HOURS or more there. Tournament results grouped by the buy-in band of one bullet in US dollars
 * (lib/analytics.js BUYIN_BANDS); a player counts in a band with MIN_ENTRIES bullets or more. Amounts into US dollars at
 * each day's rate (lib/analytics.js convert, normaliseRow). Worked out on request, cached BENCH_TTL.
 */
const analytics = require('./analytics');

const MIN_PLAYERS = 20;
const MIN_HOURS = 10;
const MIN_ENTRIES = 10;
const BENCH_TTL = 10 * 60 * 1000;

const rowsOf = (db, sql, params) => {
  const st = db.prepare(sql);
  st.bind(params || []);
  const out = [];
  while (st.step()) out.push(st.getAsObject());
  st.free();
  return out;
};

function migrate(db) {
  db.run(`CREATE TABLE IF NOT EXISTS benchmark_optin (
    user_id INTEGER PRIMARY KEY,
    on_since TEXT NOT NULL
  )`);
}

const stakeKey = (game, stakes) => {
  const g = String(game || 'NLH').trim().toUpperCase().replace(/\s+/g, ' ');
  const s = String(stakes || '').trim().replace(/\s+/g, '');
  return s ? `${g} ${s}` : null;
};

/** Every opted-in player's figure per level: { cash: Map(key -> Map(uid -> { num, den })), mtt: same }. */
function perPlayer(db, rates) {
  const ids = rowsOf(db, 'SELECT user_id FROM benchmark_optin', []).map((r) => r.user_id);
  const cash = new Map(), mtt = new Map();
  if (!ids.length) return { cash, mtt, labels: new Map() };
  const labels = new Map();
  const add = (m, key, uid, num, den) => {
    if (!m.has(key)) m.set(key, new Map());
    const per = m.get(key);
    const cur = per.get(uid) || { num: 0, den: 0 };
    cur.num += num; cur.den += den;
    per.set(uid, cur);
  };
  const qs = ids.map(() => '?').join(',');
  const hasPause = require('./cash-sessions').hasPauseColumns(db);
  for (const r of rowsOf(db, `SELECT user_id, game, stakes, buy_in, cash_out, tips, expenses, currency, started_at, ended_at, session_date${hasPause ? ', paused_secs' : ''}
      FROM cash_sessions WHERE ended_at IS NOT NULL AND user_id IN (${qs})`, ids)) {
    const key = stakeKey(r.game, r.stakes);
    if (!key) continue;
    const hours = (Date.parse(r.ended_at) - Date.parse(r.started_at) - (Number(r.paused_secs) || 0) * 1000) / 36e5;
    if (!(hours > 0)) continue;
    const net = (Number(r.cash_out) || 0) - (Number(r.buy_in) || 0) - (Number(r.tips) || 0) - (Number(r.expenses) || 0);
    const usd = analytics.convert(net, r.currency || 'USD', 'USD', rates, r.session_date);
    add(cash, key, r.user_id, usd, hours);
    labels.set('c:' + key, key);
  }
  for (const r of rowsOf(db, `SELECT te.user_id, te.num_entries, te.cashed, te.cash_amount, t.date, t.buyin, t.venue${hasCol(db, 'tournaments', 'currency') ? ', t.currency' : ''}
      FROM tracking_entries te JOIN tournaments t ON t.id = te.tournament_id WHERE te.user_id IN (${qs})`, ids)) {
    const n = analytics.normaliseRow(r, 'USD', rates);
    if (!(n.buyinUSD > 0)) continue;
    const band = analytics.BUYIN_BANDS.find((b) => n.buyinUSD >= b.min && n.buyinUSD < b.max);
    if (!band) continue;
    add(mtt, band.key, r.user_id, n.profit, n.cost);
    // the entries, for the minimum: count bullets beside the money
    const per = mtt.get(band.key).get(r.user_id);
    per.entries = (per.entries || 0) + n.bullets;
    labels.set('m:' + band.key, band.label);
  }
  return { cash, mtt, labels };
}
function hasCol(db, table, col) {
  try { return rowsOf(db, `PRAGMA table_info(${table})`, []).some((c) => c.name === col); } catch (_) { return false; }
}

const quantile = (sorted, q) => {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};

/**
 * Pure. One player's view of the levels: for each level where they qualify, its quartiles and their place when
 * MIN_PLAYERS or more qualify, else a "growing" line with the count. per: Map(key -> Map(uid -> { num, den, entries })).
 */
function levelsFor(uid, per, { kind, label = (k) => k, qualifies, minPlayers = MIN_PLAYERS }) {
  const shown = [], growing = [];
  for (const [key, players] of per) {
    const mine = players.get(uid);
    if (!mine || !qualifies(mine)) continue;
    const figs = [...players.values()].filter(qualifies).map((p) => p.num / p.den).sort((a, b) => a - b);
    const you = mine.num / mine.den;
    if (figs.length < minPlayers) { growing.push({ kind, key, label: label(key), players: figs.length }); continue; }
    const below = figs.filter((v) => v < you).length;
    shown.push({ kind, key, label: label(key), players: figs.length, p25: quantile(figs, 0.25), p50: quantile(figs, 0.5), p75: quantile(figs, 0.75), you, rank: below / figs.length });
  }
  const byPlayers = (a, b) => b.players - a.players || String(a.label).localeCompare(String(b.label));
  return { shown: shown.sort(byPlayers), growing: growing.sort(byPlayers) };
}

function mountRoutes(app, { getDb, saveDatabase, authenticateToken, requireRegistered, fetchExchangeRates }) {
  let cache = null;
  const compute = async (db) => {
    if (cache && Date.now() - cache.at < BENCH_TTL) return cache.data;
    const rates = fetchExchangeRates ? (await fetchExchangeRates()).rates : null;
    const data = perPlayer(db, rates);
    cache = { at: Date.now(), data };
    return data;
  };
  const isOn = (db, uid) => rowsOf(db, 'SELECT 1 FROM benchmark_optin WHERE user_id = ?', [uid]).length > 0;

  app.get('/api/benchmarks', authenticateToken, requireRegistered, async (req, res) => {
    const db = getDb();
    res.set('Cache-Control', 'no-store');
    if (!isOn(db, req.user.id)) return res.json({ on: false, cash: [], mtt: [], growing: [] });
    const data = await compute(db);
    const c = levelsFor(req.user.id, data.cash, { kind: 'cash', label: (k) => data.labels.get('c:' + k) || k, qualifies: (p) => p.den >= MIN_HOURS });
    const m = levelsFor(req.user.id, data.mtt, { kind: 'mtt', label: (k) => data.labels.get('m:' + k) || k, qualifies: (p) => (p.entries || 0) >= MIN_ENTRIES && p.den > 0 });
    res.json({ on: true, cash: c.shown, mtt: m.shown, growing: [...c.growing, ...m.growing], minPlayers: MIN_PLAYERS, minHours: MIN_HOURS, minEntries: MIN_ENTRIES });
  });
  app.put('/api/benchmarks', authenticateToken, requireRegistered, async (req, res) => {
    const db = getDb();
    const on = !!(req.body && req.body.on);
    if (on) db.run("INSERT OR IGNORE INTO benchmark_optin (user_id, on_since) VALUES (?, datetime('now'))", [req.user.id]);
    else db.run('DELETE FROM benchmark_optin WHERE user_id = ?', [req.user.id]);
    cache = null;
    await saveDatabase();
    res.json({ on });
  });
}

module.exports = { migrate, mountRoutes, perPlayer, levelsFor, stakeKey, quantile, MIN_PLAYERS, MIN_HOURS, MIN_ENTRIES };
