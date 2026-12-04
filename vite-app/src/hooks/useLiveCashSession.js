// Cash sessions (beta, app admins): the ONE live session, shared by the bar above the bottom nav
// (LiveCashBar, mounted in App) and the Results tab's Cash view, so starting, rebuying or ending
// in one updates the other at once. The session lives on the server (GET /api/cash-sessions/live),
// which is what makes the running clock survive a reload, a closed app, or a second device; this
// store only mirrors it, re-reading on mount, when the app comes back to the foreground, and every
// few minutes. It also holds the session's stack updates (`stacks`, oldest first), which /live,
// /rebuy and /stack all return, so the live screen's swing graph is the same on every device.
//
// Also here: which half of the Results tab is showing (Tournaments | Cash), so the bar can open
// the Cash half and hide itself while that half — which shows the full live card — is on screen.
import { useEffect, useSyncExternalStore } from 'react';
import { API_URL } from '../utils/api.js';
import { send, pending } from '../utils/write-queue.js';

let state = { session: null, stacks: [], skew: 0, loaded: false };
const subs = new Set();
const emit = () => { for (const f of subs) f(); };
const subscribe = (f) => { subs.add(f); return () => subs.delete(f); };

/**
 * Put a session the server just returned (or null) into the store. serverNow: the response's `now`.
 * stacks: its stack updates, when the response carried them; omitted, the ones already held for the
 * same session are kept (a different session starts with none).
 */
export function setLiveSession(session, serverNow, stacks) {
  const skew = serverNow ? Date.parse(serverNow) - Date.now() : state.skew;
  const next = session && session.live ? session : null;
  const keep = next && state.session && state.session.id === next.id ? state.stacks : [];
  state = { session: next, stacks: next ? (Array.isArray(stacks) ? stacks : keep) : [], skew: Number.isFinite(skew) ? skew : 0, loaded: true };
  emit();
}

// A cash session's writes still waiting for signal (utils/write-queue.js): until they go, the server's copy is behind
// this device's, so a read must not put the older one back (a session cashed out with no signal would come back live).
const cashWaiting = () => pending().some((e) => String(e.path || '').startsWith('/cash-sessions'));

export async function refreshLiveSession(token) {
  if (!token || cashWaiting()) return;
  try {
    const res = await fetch(`${API_URL}/cash-sessions/live`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return;
    const data = await res.json();
    setLiveSession(data.session, data.now, data.stacks);
  } catch { /* offline: keep what we had */ }
}

// ── The live session's writes (2026-12-04, docs/catalogues/bankroll-standard 19: logging with no signal) ──
// Each goes through the write queue: sent now, or, with no signal, kept on this device and sent in order when requests
// get through, each with the moment it was pressed. Either way the store shows its effect at once: the server's answer,
// or (queued) what that answer will be. Every one -> { ok, queued?, error? }.
const nowIso = () => new Date().toISOString();
const current = (session) => (state.session && session && state.session.id === session.id ? state.session : session);

/**
 * Pause or resume the live session (2026-11-29), from the live screen, Home's card or a tap on the Live Activity.
 * The server's answer goes into the store either way (a 409 says it was already so, and carries the session).
 */
export async function setPaused(token, session, paused) {
  if (!token || !session) return { ok: false, error: 'No session running' };
  const at = nowIso();
  const r = await send({ path: `/cash-sessions/${session.id}/${paused ? 'pause' : 'resume'}`, body: { at }, token, kind: 'cash', label: paused ? 'Pause' : 'Resume' });
  if (r.queued) {
    const s = current(session);
    const next = paused
      ? { ...s, paused_at: s.paused_at || at }
      : { ...s, paused_secs: (Number(s.paused_secs) || 0) + (s.paused_at ? Math.max(0, (Date.parse(at) - Date.parse(s.paused_at)) / 1000) : 0), paused_at: null };
    setLiveSession(next, null, state.stacks);
    return { ok: true, queued: true };
  }
  if (r.data && r.data.session) setLiveSession(r.data.session, null, r.data.stacks);
  if (r.error && r.status !== 409) return { ok: false, error: r.error || 'That did not save' };
  return { ok: true };
}

/** A stack update (chips in front of the player now). */
export async function liveStack(token, session, amount) {
  if (!token || !session) return { ok: false, error: 'No session running' };
  const at = nowIso();
  const r = await send({ path: `/cash-sessions/${session.id}/stack`, body: { amount, at }, token, kind: 'cash', label: 'Stack' });
  if (r.queued) {
    const s = current(session);
    const invested = Number(s.buy_in) || 0;
    setLiveSession(s, null, [...state.stacks, { id: 'q-' + r.ref, at, amount, invested, result: amount - invested, waiting: true }]);
    return { ok: true, queued: true };
  }
  if (r.error) return { ok: false, error: r.error };
  setLiveSession(r.data.session, null, r.data.stacks);
  return { ok: true };
}

/** A rebuy of `amount`. */
export async function liveRebuy(token, session, amount) {
  if (!token || !session) return { ok: false, error: 'No session running' };
  const r = await send({ path: `/cash-sessions/${session.id}/rebuy`, body: { amount }, token, kind: 'cash', label: 'Rebuy' });
  if (r.queued) {
    const s = current(session);
    setLiveSession({ ...s, buy_in: (Number(s.buy_in) || 0) + amount, rebuys: (Number(s.rebuys) || 0) + 1 }, null, state.stacks);
    return { ok: true, queued: true };
  }
  if (r.error) return { ok: false, error: r.error };
  setLiveSession(r.data.session, null, r.data.stacks);
  return { ok: true };
}

/** Cash out: { cashOut, tips?, expenses?, endedAt?, notes?, tags? }. The store drops the session either way. */
export async function liveEnd(token, session, body) {
  if (!token || !session) return { ok: false, error: 'No session running' };
  const r = await send({ path: `/cash-sessions/${session.id}/end`, body: { endedAt: nowIso(), ...body }, token, kind: 'cash', label: 'Cash out' });
  if (r.error) return { ok: false, error: r.error };
  setLiveSession(null);
  return { ok: true, queued: !!r.queued, session: r.data ? r.data.session : null };
}

let pollers = 0;
let stopPolling = null;
/** Read the live session; `enabled` (admins) also keeps it fresh while mounted. */
export default function useLiveCashSession({ enabled, token }) {
  const snap = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    if (!enabled || !token) return undefined;
    pollers += 1;
    if (pollers === 1) {
      refreshLiveSession(token);
      const onVis = () => { if (document.visibilityState === 'visible') refreshLiveSession(token); };
      document.addEventListener('visibilitychange', onVis);
      const id = setInterval(() => refreshLiveSession(token), 5 * 60 * 1000);
      stopPolling = () => { document.removeEventListener('visibilitychange', onVis); clearInterval(id); };
    }
    return () => { pollers -= 1; if (pollers === 0 && stopPolling) { stopPolling(); stopPolling = null; } };
  }, [enabled, token]);
  return enabled ? snap : { session: null, stacks: [], skew: 0, loaded: false };
}

/**
 * The running session (or null), read-only: no polling, no fetch. For a view that only needs to know
 * whether one runs and leaves keeping it fresh to the bar over the nav (LiveCashBar, mounted in App
 * for admins). Empty for everyone else, since nothing fills the store.
 */
export function useLiveSessionNow() {
  return useSyncExternalStore(subscribe, () => state).session;
}

// ── The Bankroll tab's section: 'tournaments' | 'cash', or one of the retired bankroll dashboard's
// tabs, drawn on the page itself (owner, 2026-10-16): 'balance' (Overview), 'locations', 'reports',
// 'backers', 'rules', 'goals', 'data' (Import). ──
export const RESULTS_SECTIONS = [
  ['tournaments', 'Tournaments'], ['cash', 'Cash'], ['all', 'All'], ['balance', 'Overview'], ['locations', 'Locations'],
  ['reports', 'Reports'], ['backers', 'Backers'], ['rules', 'Rules'], ['goals', 'Goals'], ['data', 'Import'],
];
const SECTION_KEYS = new Set(RESULTS_SECTIONS.map(([k]) => k));
const KIND_KEY = 'resultsKind';
const asSection = (k) => (k === 'sessions' ? 'tournaments' : SECTION_KEYS.has(k) ? k : 'tournaments');
let kind = (() => { try { return asSection(localStorage.getItem(KIND_KEY)); } catch { return 'tournaments'; } })();
const kindSubs = new Set();
export function setResultsKind(k) {
  kind = asSection(k);
  // Only the halves are remembered on this device: a launch opens on Tournaments or Cash, never on
  // Import or Rules from last time.
  if (kind === 'tournaments' || kind === 'cash' || kind === 'all') { try { localStorage.setItem(KIND_KEY, kind); } catch { /* private mode */ } }
  for (const f of kindSubs) f();
}
export function useResultsKind() {
  return useSyncExternalStore((f) => { kindSubs.add(f); return () => kindSubs.delete(f); }, () => kind);
}
