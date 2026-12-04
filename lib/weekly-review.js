'use strict';
/*
 * The weekly review (docs/catalogues/bankroll-standard 34, 2026-12-04): Monday at 09:00 New York, every player who
 * played last week (a tournament result or a cash session dated Monday to Sunday) gets one push and a bell line: the
 * week's result, what it was (events, cash sessions, hours), the best and the worst of it, and where their goals stand.
 *
 *   "Last week: +$1,240"
 *   "2 events, 3 cash sessions, 14.5 h. Best: NLH 2/5 · Parx Casino +$900. Worst: #12 PLO -$600.
 *    December profit goal: $1,600 of $2,000."
 *
 * Every figure is the bankroll ledger's (lib/bankroll-ledger.js collect + runningBalances, every bankroll), in the Main
 * bankroll's currency, so it is the Overview's figure for those days. Goals are the "all bankrolls" goals of Bankroll >
 * Goals (bankroll_prefs, key 'all'), measured as utils/bankroll-ledger.js goalProgress measures them, to the end of last
 * week. A player who played nothing last week hears nothing.
 *
 * Through the player push (lib/player-push.js, kind 'weekly', on by default, switchable in Settings > Notifications;
 * delivery gated as every player push is), once a week (ref `week:<monday>`). The tap opens the Bankroll's Overview
 * (/?view=bankroll).
 */

const ledgerLib = require('./bankroll-ledger');
const bankrolls = require('./bankrolls');

/** "$1,240", "€300", "1,500 MXN": whole units, the currency's sign where it has a short one. */
function formatMoney(n, cur) {
  const v = Math.round(Number(n) || 0);
  const c = String(cur || 'USD').toUpperCase();
  const sym = { USD: '$', EUR: '€', GBP: '£', CAD: 'C$', AUD: 'A$' }[c] || '';
  return sym ? `${sym}${v.toLocaleString('en-US')}` : `${v.toLocaleString('en-US')} ${c}`;
}

const GAME = new Set(['tournaments', 'cash-sessions']);
const MOVE = ledgerLib.MOVE_KINDS;

const rowsOf = (db, sql, params) => {
  const st = db.prepare(sql);
  st.bind(params || []);
  const out = [];
  while (st.step()) out.push(st.getAsObject());
  st.free();
  return out;
};
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (d) => Date.parse(d + 'T12:00:00Z');

/** Last week, Monday to Sunday, for a `today` in it or after: { from, to } (YYYY-MM-DD). */
function lastWeek(today) {
  const t = dayMs(today);
  const dow = new Date(t).getUTCDay();               // 0 Sunday
  const thisMonday = t - ((dow + 6) % 7) * 864e5;
  return { from: iso(thisMonday - 7 * 864e5), to: iso(thisMonday - 864e5) };
}

/** A goal's window ending `day`: this month's or this year's (as the app's periodWindow). */
function goalWindow(period, day) {
  return period === 'year' ? { from: day.slice(0, 4) + '-01-01', to: day } : { from: day.slice(0, 7) + '-01', to: day };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * Pure. The week's review from the ledger's entries (runningBalances' output, every bankroll, amount_display in
 * `currency`), the goals, and the week. Null when nothing was played.
 */
function reviewOf(entries, goals, week, currency) {
  const money = (v) => formatMoney(Math.round(v), currency);
  const signed = (v) => (v > 0 ? '+' : v < 0 ? '-' : '') + money(Math.abs(v));
  const games = entries.filter((e) => GAME.has(e.source) && e.date >= week.from && e.date <= week.to);
  if (!games.length) return null;
  let net = 0, events = 0, sessions = 0, hours = 0, best = null, worst = null;
  for (const e of games) {
    const a = Number(e.amount_display) || 0;
    net += a;
    if (e.source === 'tournaments') events++;
    else { sessions++; if (Number(e.hours) > 0) hours += Number(e.hours); }
    if (a > 0 && (!best || a > best.a)) best = { a, e };
    if (a < 0 && (!worst || a < worst.a)) worst = { a, e };
  }
  const name = (e) => String(e.label || '').replace(/^Cash /, '').trim() || (e.source === 'tournaments' ? 'a tournament' : 'a cash session');
  const parts = [];
  const what = [];
  if (events) what.push(`${events} ${events === 1 ? 'event' : 'events'}`);
  if (sessions) what.push(`${sessions} cash ${sessions === 1 ? 'session' : 'sessions'}`);
  if (hours > 0) what.push(`${Math.round(hours * 10) / 10} h`);
  parts.push(what.join(', ') + '.');
  if (best) parts.push(`Best: ${name(best.e)} ${signed(best.a)}.`);
  if (worst) parts.push(`Worst: ${name(worst.e)} ${signed(worst.a)}.`);
  const goalLines = [];
  for (const g of goals || []) {
    const w = goalWindow(g.period, week.to);
    let done = 0;
    for (const e of entries) {
      if (e.date < w.from || e.date > w.to) continue;
      if (g.metric === 'profit') { if (!MOVE.has(e.kind)) done += Number(e.amount_display) || 0; }
      else if (GAME.has(e.source)) done += Number(e.units) > 0 ? Number(e.units) : 1;
    }
    const period = g.period === 'year' ? week.to.slice(0, 4) : MONTHS[Number(week.to.slice(5, 7)) - 1];
    goalLines.push(g.metric === 'profit'
      ? `${period} profit goal: ${money(done)} of ${money(g.target)}.`
      : `${period} volume goal: ${Math.round(done)} of ${g.target}.`);
  }
  parts.push(...goalLines.slice(0, 2));
  net = Math.round(net * 100) / 100;
  return {
    net, events, sessions, hours: Math.round(hours * 10) / 10,
    best: best ? { label: name(best.e), amount: best.a, date: best.e.date } : null,
    worst: worst ? { label: name(worst.e), amount: worst.a, date: worst.e.date } : null,
    goals: goalLines,
    title: `Last week: ${signed(net)}`,
    body: parts.join(' '),
  };
}

/** The players who played last week: user ids with a tournament result or a cash session dated in it. */
function players(db, week) {
  const ids = new Set();
  const has = (t) => rowsOf(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [t]).length > 0;
  if (has('cash_sessions')) {
    for (const r of rowsOf(db, 'SELECT DISTINCT user_id FROM cash_sessions WHERE session_date >= ? AND session_date <= ? AND ended_at IS NOT NULL', [week.from, week.to])) ids.add(r.user_id);
  }
  // A result's day is its event's, whose date is text ("December 8, 2026"): read every result's and keep last week's.
  const { normaliseDate } = require('./analytics');
  for (const r of rowsOf(db, 'SELECT DISTINCT te.user_id, t.date FROM tracking_entries te JOIN tournaments t ON t.id = te.tournament_id', [])) {
    const d = normaliseDate(r.date);
    if (d && d >= week.from && d <= week.to) ids.add(r.user_id);
  }
  return [...ids].filter((id) => Number(id) > 0);
}

/** One player's review for the week (or null). rates: units per USD (fetchExchangeRates().rates). */
function reviewFor(db, userId, week, rates, loaded) {
  const list = bankrolls.listBankrolls(db, userId);
  const main = list.find((b) => b.id === bankrolls.MAIN) || list[0];
  const currency = (main && main.currency) || 'USD';
  const { entries } = ledgerLib.collect(db, userId, { bankroll: 'all', from: null, to: week.to }, loaded);
  const ledger = ledgerLib.runningBalances(entries, { bankrollList: list, scope: 'all', currency, rates, from: week.to.slice(0, 4) + '-01-01', to: week.to });
  let goals = [];
  const pref = rowsOf(db, "SELECT prefs FROM bankroll_prefs WHERE user_id = ? AND bankroll_key = 'all'", [userId])[0];
  if (pref) { try { const p = JSON.parse(pref.prefs); goals = Array.isArray(p.goals) ? p.goals : []; } catch (_) { /* defaults */ } }
  return reviewOf(ledger.entries, goals, week, currency);
}

/** Sends this Monday's reviews. push: lib/player-push.js's { send }; rates as above. -> how many went. */
async function run(db, push, { today, rates, loaded } = {}) {
  const t = today || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  const week = lastWeek(t);
  const L = loaded || ledgerLib.loadSources();
  let sent = 0;
  for (const uid of players(db, week)) {
    let r = null;
    try { r = reviewFor(db, uid, week, rates, L); } catch (e) { console.error('[weekly] review for', uid, e.message); }
    if (!r) continue;
    const out = await push.send(uid, 'weekly', { title: r.title, body: r.body, url: '/?view=bankroll', ref: `week:${week.from}` });
    if (out && out.sent) sent++;
  }
  return sent;
}

module.exports = { lastWeek, reviewOf, reviewFor, players, run };
