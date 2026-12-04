/**
 * Exchange rates by date in the app (docs/catalogues/bankroll-standard 20, 2026-12-04). GET /api/exchange-rates is
 * today's rates; GET /api/exchange-rates/history is the ECB's for the days and currencies this player's records need
 * (empty for a player who has only played in USD). withHistory() gives the current rates a non-enumerable on(day), and
 * convertAmount / convertMoney (utils.js, home.js), given a day, count an amount into USD at that day's rate and then
 * into the display currency at today's: the server's rule (lib/analytics.js convert, lib/bankroll-ledger.js), so the
 * app's totals and the Overview agree.
 *
 *   const { rates, stale } = await loadRates(token);     // one request pair an hour, shared by every caller
 */
import { API_URL } from './api.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The same rates object, with on(day) from a history { days, rates: { CUR: [...] } } (or none). */
export function withHistory(rates, history) {
  if (!rates || typeof rates !== 'object') return rates;
  const days = history && Array.isArray(history.days) ? history.days : [];
  const cols = history && history.rates ? history.rates : {};
  if (!days.length) return rates;
  const cache = new Map();
  const on = (day) => {
    if (typeof day !== 'string') return null;
    const d = day.slice(0, 10);
    if (!DAY.test(d)) return null;
    let i;
    if (d < days[0]) i = 0;
    else {
      let lo = 0, hi = days.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (days[mid] <= d) lo = mid; else hi = mid - 1; }
      i = lo;
    }
    if (cache.has(i)) return cache.get(i);
    // That day's rate for each currency the history has, today's for the rest.
    const out = { ...rates, USD: 1 };
    for (const [cur, list] of Object.entries(cols)) { const v = Number(list[i]); if (v > 0) out[cur] = v; }
    cache.set(i, out);
    return out;
  };
  Object.defineProperty(rates, 'on', { value: on, enumerable: false, configurable: true });
  return rates;
}

/** The rates to count an amount of `day` into USD with: that day's when known, else the given ones. */
export function ratesOn(rates, day) {
  return day && rates && typeof rates.on === 'function' ? (rates.on(day) || rates) : rates;
}

let held = null; // { key, at, promise }
/** Today's rates with this player's history attached. -> { rates, stale } (rates null when nothing answered). */
export function loadRates(token) {
  const key = token || '';
  if (held && held.key === key && Date.now() - held.at < 3600e3) return held.promise;
  const promise = (async () => {
    let cur = null, stale = false;
    try {
      const r = await fetch(`${API_URL}/exchange-rates`);
      const j = await r.json();
      cur = j && j.rates ? { ...j.rates } : null;
      stale = !!(j && j.stale);
    } catch { /* offline: no rates */ }
    if (!cur) { held = null; return { rates: null, stale: true }; }
    if (token) {
      try {
        const r = await fetch(`${API_URL}/exchange-rates/history`, { headers: { Authorization: `Bearer ${token}` } });
        if (r.ok) withHistory(cur, await r.json());
      } catch { /* without history every amount is at today's rate */ }
    }
    return { rates: cur, stale };
  })();
  held = { key, at: Date.now(), promise };
  return promise;
}
