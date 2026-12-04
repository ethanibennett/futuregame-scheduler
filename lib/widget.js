'use strict';
/**
 * Home-screen widgets (bankroll catalogue 32; docs/catalogues/bankroll-standard: "This month's net, the bankroll, a
 * running session; Hide money respected"). The iPhone's widgets (ios/App/FuturegameWidgets/BankrollWidget.swift) ask
 * GET /api/widget with the account's token, which the app hands the widget through a shared Keychain item
 * (WidgetsPlugin, utils/widget-sync.js). Hide money is the device's own setting and travels the same way: the server
 * always answers in figures and the widget masks them.
 *
 * Every figure is the bankroll ledger's, as the weekly review's (lib/weekly-review.js), in the Main bankroll's currency:
 * - month: this month's games (tournament results and cash sessions; expenses and moves aside, as the Overview's
 *   calendar counts a day), to today, with how many events and sessions and the hours.
 * - bankroll: the roll's balance now, every bankroll not archived that counts in the roll (the fund never does).
 * - cash: the running cash session, its clock's start, pauses, what is in, the last stack and where it stands.
 * `day` (YYYY-MM-DD) is the device's today; without it, New York's.
 */

const ledgerLib = require('./bankroll-ledger');
const bankrolls = require('./bankrolls');

const GAME = new Set(['tournaments', 'cash-sessions']);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const rowsOf = (db, sql, params) => {
  const st = db.prepare(sql);
  st.bind(params || []);
  const out = [];
  while (st.step()) out.push(st.getAsObject());
  st.free();
  return out;
};
const has = (db, t) => rowsOf(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [t]).length > 0;
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

function todayIn(tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
}

/** A YYYY-MM-DD that is a real day, else null. */
function dayOf(v) {
  const s = String(v || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T12:00:00Z');
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

/** Pure. The month so far from the ledger's entries (amount_display in the display currency). */
function monthOf(entries, today) {
  const from = today.slice(0, 8) + '01';
  let net = 0, events = 0, sessions = 0, hours = 0;
  for (const e of entries) {
    if (!GAME.has(e.source) || e.date < from || e.date > today) continue;
    net += Number(e.amount_display) || 0;
    if (e.source === 'tournaments') events++;
    else { sessions++; if (Number(e.hours) > 0) hours += Number(e.hours); }
  }
  return { from, to: today, label: MONTHS[Number(today.slice(5, 7)) - 1], net: round2(net), events, sessions, hours: Math.round(hours * 10) / 10 };
}

/** Pure. The roll's balance from the ledger's closing snapshot and the bankroll list. */
function rollOf(closing, list) {
  let total = 0, count = 0;
  for (const b of list) {
    if (b.archived || b.role === 'fund' || !Number(b.in_roll)) continue;
    const per = closing && closing.per && closing.per[b.id];
    if (!per) continue;
    total += Number(per.balance_display) || 0;
    count++;
  }
  return count ? { total: round2(total), bankrolls: count } : null;
}

/** The running cash session, or null: what the widget's clock and figures need. */
function runningCash(db, userId) {
  if (!has(db, 'cash_sessions')) return null;
  const cols = new Set(rowsOf(db, 'PRAGMA table_info(cash_sessions)', []).map((c) => c.name));
  const pick = ['id', 'room', 'game', 'stakes', 'started_at', 'buy_in', 'rebuys', 'currency']
    .concat(['paused_at', 'paused_secs', 'tz'].filter((c) => cols.has(c)));
  const s = rowsOf(db, `SELECT ${pick.join(', ')} FROM cash_sessions WHERE user_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1`, [userId])[0];
  if (!s) return null;
  const last = has(db, 'cash_session_stacks')
    ? rowsOf(db, 'SELECT amount, invested, at FROM cash_session_stacks WHERE session_id = ? AND user_id = ? ORDER BY at DESC, id DESC LIMIT 1', [s.id, userId])[0]
    : null;
  const inPlay = Number(s.buy_in) || 0;
  return {
    id: s.id, room: s.room || '', game: s.game || '', stakes: s.stakes || '', currency: s.currency || 'USD', tz: s.tz || null,
    startedAt: s.started_at, pausedAt: s.paused_at || null, pausedSecs: Number(s.paused_secs) || 0,
    inPlay, rebuys: Number(s.rebuys) || 0,
    stack: last ? Number(last.amount) : null, stackAt: last ? last.at : null,
    // Where it stands: the last stack against what was in when it was counted (a rebuy since moves the line).
    result: last ? Number(last.amount) - (Number(last.invested) || inPlay) : null,
  };
}

/** One player's widget: { currency, month, bankroll, cash, at }. rates: units per USD (fetchExchangeRates().rates). */
function widgetFor(db, userId, { today, rates } = {}) {
  const day = dayOf(today) || todayIn('America/New_York');
  const list = bankrolls.listBankrolls(db, userId);
  const main = list.find((b) => b.id === bankrolls.MAIN) || list[0];
  const currency = (main && main.currency) || 'USD';
  const { entries } = ledgerLib.collect(db, userId, { bankroll: 'all', from: null, to: day });
  const ledger = ledgerLib.runningBalances(entries, { bankrollList: list, scope: 'all', currency, rates, from: day.slice(0, 8) + '01', to: day });
  return {
    currency,
    month: monthOf(ledger.entries, day),
    bankroll: rollOf(ledger.closing, list),
    cash: runningCash(db, userId),
    at: new Date().toISOString(),
  };
}

function mountRoutes(app, { getDb, authenticateToken, requireRegistered, fetchExchangeRates }) {
  app.get('/api/widget', authenticateToken, requireRegistered, async (req, res) => {
    try {
      const rates = fetchExchangeRates ? (await fetchExchangeRates()).rates : null;
      res.set('Cache-Control', 'no-store');
      res.json(widgetFor(getDb(), req.user.id, { today: req.query.day, rates }));
    } catch (e) {
      console.error('[widget]', e.message);
      res.status(500).json({ error: 'widget failed' });
    }
  });
}

module.exports = { widgetFor, monthOf, rollOf, runningCash, dayOf, mountRoutes };
