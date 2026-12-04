// ── The Overview's calendar (docs/catalogues/bankroll-standard 28) ────────────────────────────
// A month at a time, each day's result: what the tournaments and cash sessions of that day came to,
// on the ledger's display scale. Pure and dependency-free but for bankroll-ledger.js (node --test).
// Days run Sunday to Saturday; a month is the weeks that hold its days (4 to 6 rows).

import { GAME_SOURCES } from './bankroll-ledger.js';

const MINUS = '−';
const pad = (n) => String(n).padStart(2, '0');

/** 'YYYY-MM' of a 'YYYY-MM-DD'. */
export const monthOf = (day) => String(day || '').slice(0, 7);

/** The month `delta` months from `key` ('2026-12', -1 → '2026-11'). */
export function shiftMonth(key, delta) {
  const [y, m] = key.split('-').map(Number);
  const i = y * 12 + (m - 1) + delta;
  return `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`;
}

/** Every day with a game entry: date → { net, n, entries } (net rounded to the cent). */
export function dayNets(entries) {
  const out = new Map();
  for (const e of entries || []) {
    if (!GAME_SOURCES.has(e.source) || !e.date) continue;
    const day = String(e.date).slice(0, 10);
    const cur = out.get(day) || { net: 0, n: 0, entries: [] };
    cur.net += Number(e.amount_display) || 0;
    cur.n++;
    cur.entries.push(e);
    out.set(day, cur);
  }
  for (const v of out.values()) v.net = Math.round(v.net * 100) / 100;
  return out;
}

/**
 * The months the calendar can show: from the first played day's to the later of today's and the last
 * played day's. With nothing played, today's month alone.
 */
export function monthSpan(days, today) {
  const keys = [...days.keys()].sort();
  const now = monthOf(today);
  if (!keys.length) return { first: now, last: now };
  const first = monthOf(keys[0]), lastPlayed = monthOf(keys[keys.length - 1]);
  return { first: first < now ? first : now, last: lastPlayed > now ? lastPlayed : now };
}

/** The month it opens on: the latest played on or before today, else today's. */
export function openingMonth(days, today) {
  let best = null;
  for (const d of days.keys()) if (d <= today && (!best || d > best)) best = d;
  return monthOf(best || today);
}

/**
 * One month laid out: `weeks` (rows of 7 cells, Sunday first; a cell outside the month has inMonth
 * false and no figures), and the month's own sums. A played cell's `level` (1-4) is its share of the
 * month's largest swing, either way, so the colour reads within the month: a day at a quarter of the
 * biggest or less is 1, at the biggest 4. A break-even day is played with level 0.
 */
export function monthGrid(key, days, { max: scale = null } = {}) {
  const [y, m] = key.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = first.getUTCDay();
  let max = 0;
  for (let d = 1; d <= daysIn; d++) {
    const v = days.get(`${key}-${pad(d)}`);
    if (v) max = Math.max(max, Math.abs(v.net));
  }
  if (scale != null) max = scale; // the year view: every month on the year's own scale
  const sum = { total: 0, played: 0, up: 0, down: 0, even: 0, best: null, worst: null };
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push({ inMonth: false });
  for (let d = 1; d <= daysIn; d++) {
    const date = `${key}-${pad(d)}`;
    const v = days.get(date);
    const cell = { inMonth: true, date, day: d, played: !!v, net: v ? v.net : 0, n: v ? v.n : 0, level: 0 };
    if (v) {
      cell.level = v.net === 0 || max === 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((Math.abs(v.net) / max) * 4)));
      sum.total += v.net; sum.played++;
      if (v.net > 0) sum.up++; else if (v.net < 0) sum.down++; else sum.even++;
      if (v.net > 0 && (!sum.best || v.net > sum.best.net)) sum.best = cell;
      if (v.net < 0 && (!sum.worst || v.net < sum.worst.net)) sum.worst = cell;
    }
    cells.push(cell);
  }
  while (cells.length % 7) cells.push({ inMonth: false });
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  sum.total = Math.round(sum.total * 100) / 100;
  return { key, weeks, ...sum };
}

/**
 * A day's figure in a 5g cell: three significant figures at most, the sign always shown.
 * 40 → +$40; 1,234 → +$1.2K; 12,345 → +$12K; 1,500,000 → +$1.5M. Zero is "$0".
 */
export function cellMoney(v, { symbol = '$', pos = 'pre' } = {}) {
  const n = Math.round(Number(v) || 0), a = Math.abs(n);
  let num;
  if (a < 1000) num = String(a);
  else if (a < 10000) num = (Math.round(a / 100) / 10).toString().replace(/\.0$/, '') + 'K';
  else if (a < 999500) num = Math.round(a / 1000) + 'K';
  else num = (Math.round(a / 100000) / 10).toString().replace(/\.0$/, '') + 'M';
  if (num === '1000K') num = '1M';
  const sign = n > 0 ? '+' : n < 0 ? MINUS : '';
  return pos === 'suf' ? `${sign}${num} ${symbol}` : `${sign}${symbol}${num}`;
}

/**
 * A year at a glance: its twelve months laid out as monthGrid lays one, every day's level on the YEAR's
 * biggest swing (so a strong day in a quiet month is not as dark as the year's best), with the year's
 * sums. `years` is the span the year view walks: the first played year to today's (or the last played).
 */
export function yearGrid(year, days) {
  const y = String(year);
  let max = 0;
  for (const [d, v] of days) if (d.startsWith(y + '-')) max = Math.max(max, Math.abs(v.net));
  const months = [];
  const sum = { total: 0, played: 0, up: 0, down: 0, even: 0 };
  for (let m = 1; m <= 12; m++) {
    const g = monthGrid(`${y}-${pad(m)}`, days, { max });
    months.push(g);
    sum.total += g.total; sum.played += g.played; sum.up += g.up; sum.down += g.down; sum.even += g.even;
  }
  sum.total = Math.round(sum.total * 100) / 100;
  return { year: Number(y), months, ...sum };
}

/** "Nov 27" (the month's summary line, where the year is the calendar's). */
export function shortDay(day) {
  const [y, m, d] = String(day).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** "Dec" (a month of the year view). */
export function monthShort(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
}

/** "December 2026". */
export function monthTitle(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}
